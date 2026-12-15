import { randomUUID } from 'node:crypto';
import { connect as mqttConnect, type MqttClient } from 'mqtt';
import { z } from 'zod';
import { IPC } from '../../../shared/channels';
import { ApplicationError } from '../../../shared/errors';
import type { HistoryAuditCursor, HistoryExportOptions, HistoryQuery, HistorySettings, MqttMessage, MqttSettings, MqttStatus, ProjectAsset, ProjectSession, SceneDocument } from '../../../shared/types';
import type { SimulationScenario } from '../../../shared/simulation';
import type { MainServicesContext, TelemetryMainService } from '../../context';
import { HistoryService } from '../history/service';
import { MqttCredentialStore } from './credentials';
import { normalizeMessage, parsePayload, simulatorPayload, validateSettings } from './parse';
import { ScenarioSimulationService } from './simulation';

const Id = z.string().uuid();
const Password = z.string().max(10_000).optional();

interface Connection {
  projectId: string;
  sceneId: string;
  sessionId: string;
  generation: number;
  settings: MqttSettings;
  sourceScope: string;
  client: MqttClient;
  connected: boolean;
  awaitingSubscription: boolean;
  everConnected: boolean;
  closing: boolean;
  initialSettled: boolean;
  resolveInitial: (status: MqttStatus) => void;
  rejectInitial: (error: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
  closePromise: Promise<void> | null;
}
interface Simulator {
  projectId: string;
  sceneId: string;
  sessionId: string;
  generation: number;
  settings: MqttSettings;
  sequence: number;
  timer: ReturnType<typeof setInterval> | null;
}

export function registerTelemetryServices(context: MainServicesContext): TelemetryMainService {
  const credentials = new MqttCredentialStore(context);
  const connections = new Map<string, Connection>();
  const closingConnections = new Set<Connection>();
  const simulators = new Map<string, Simulator>();
  const operations = new Map<string, Promise<void>>();
  const closingProjects = new Set<string>();
  const generations = new Map<string, number>();
  let disposed = false;
  const generation = (projectId: string): number => generations.get(projectId) ?? 0;
  const assertCurrent = (projectId: string, expected: number): void => {
    if (disposed || closingProjects.has(projectId) || generation(projectId) !== expected) {
      throw new ApplicationError('PROJECT_CLOSING', '项目已关闭或会话已更换。');
    }
  };
  const key = (projectId: string, sceneId: string): string => `${projectId}:${sceneId}`;
  const active = (projectId: string, sceneId: string): Connection | undefined => connections.get(key(projectId, sceneId));

  const status = (projectId: string, sceneId: string, sessionId: string, state: MqttStatus['state'], message?: string): MqttStatus => {
    const item: MqttStatus = { projectId, sceneId, sessionId, state, ...(message ? { message } : {}) };
    if (!disposed && !closingProjects.has(projectId)) context.emit(IPC.mqttStatus, item);
    return item;
  };

  const history = new HistoryService(context,
    (projectId, sceneId) => {
      const item = active(projectId, sceneId);
      return item ? { connected: item.connected, settings: item.settings } : null;
    },
    (projectId, sceneId, message, recordingSessionId) => {
      const item = active(projectId, sceneId) ?? simulators.get(key(projectId, sceneId));
      // 没有实时连接时仍以采集会话报告故障，不伪造已连接状态。
      status(projectId, sceneId, item?.sessionId ?? recordingSessionId, 'error', message);
    }
  );

  async function project(projectId: string, sceneId: string, requireScene = true, expected = generation(projectId)): Promise<void> {
    Id.parse(projectId); Id.parse(sceneId);
    assertCurrent(projectId, expected);
    const session = await context.requireProject(projectId);
    assertCurrent(projectId, expected);
    if (session.project.projectId !== projectId) throw new ApplicationError('PROJECT_ID_MISMATCH', '项目 ID 与当前授权会话不一致。');
    if (requireScene && !session.project.scenes.some((scene) => scene.sceneId === sceneId)) throw new ApplicationError('SCENE_NOT_FOUND', '场景不属于当前项目。');
  }

  async function serialized<T>(operationKey: string, action: () => Promise<T>): Promise<T> {
    const previous = operations.get(operationKey) ?? Promise.resolve();
    const result = previous.then(action, action);
    const settled = result.then(() => undefined, () => undefined);
    operations.set(operationKey, settled);
    try { return await result; }
    finally { if (operations.get(operationKey) === settled) operations.delete(operationKey); }
  }

  function processMessage(item: Connection | Simulator, topic: string, payload: ReturnType<typeof parsePayload>, sourceKind: 'unverified' | 'simulation', sourceScope: string, received: number): void {
    const normalized = normalizeMessage(item.projectId, item.sceneId, item.sessionId, sourceKind, sourceScope, item.settings, topic, payload, received);
    const message: MqttMessage = {
      projectId: item.projectId, sceneId: item.sceneId, sessionId: item.sessionId, sourceKind, topic, payload,
      receivedTimeUtcMs: received, eventTimeUtcMs: normalized.eventTimeUtcMs
    };
    context.emit(IPC.mqttMessage, message);
    for (const observation of normalized.observations) context.emit(IPC.mqttObservation, observation);
    history.append(item.projectId, item.sceneId, item.settings, normalized.events);
    if (normalized.timeUnknown) status(item.projectId, item.sceneId, item.sessionId, 'error', '部分绑定缺少可解析的设备时间；启用采集时会按接收时刻留存并标记发生时间未知，不作为已确认的历史设备状态。');
    else if (normalized.mixedTimes) status(item.projectId, item.sceneId, item.sessionId, 'error', '同一消息的绑定事件时间不同；实时消息时间为未知，历史按各绑定时间记录。');
    else if (normalized.timeAhead) status(item.projectId, item.sceneId, item.sessionId, 'error', '设备事件时间晚于接收时间，来源时钟未验证，历史质量标记为未知。');
  }

  async function endConnection(item: Connection, reason = '已断开 MQTT 连接。'): Promise<void> {
    if (item.closePromise) return item.closePromise;
    item.closing = true;
    if (item.timer) clearTimeout(item.timer);
    item.timer = null;
    if (!item.initialSettled) {
      item.initialSettled = true;
      item.rejectInitial(new ApplicationError('MQTT_CONNECT_CANCELLED', 'MQTT 连接已取消。'));
    }
    if (item.connected) history.connectionChanged(item.projectId, item.sceneId, false, item.settings);
    item.connected = false;
    closingConnections.add(item);
    item.closePromise = new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (error?: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(new ApplicationError('MQTT_DISCONNECT_FAILED', '关闭 MQTT 连接失败。'));
        else resolve();
      };
      const timer = setTimeout(() => {
        // 只销毁当前客户端的连接，不触碰其他进程或用户连接。
        try { item.client.stream.destroy(); } catch { /* 即使销毁失败也要返回明确错误。 */ }
        finish(new Error('关闭连接超时'));
      }, 5000);
      try { item.client.end(true, finish); } catch { finish(new Error('关闭连接失败')); }
    }).then(() => {
      if (generation(item.projectId) === item.generation) status(item.projectId, item.sceneId, item.sessionId, 'disconnected', reason);
    }).finally(() => { closingConnections.delete(item); });
    return item.closePromise;
  }

  async function disconnectInternal(projectId: string, sceneId: string): Promise<void> {
    const id = key(projectId, sceneId);
    const item = connections.get(id);
    if (!item) return;
    connections.delete(id);
    await endConnection(item);
  }

  async function connect(projectId: string, sceneId: string, raw: MqttSettings, rawPassword?: string): Promise<MqttStatus> {
    const requestGeneration = generation(projectId);
    await project(projectId, sceneId, true, requestGeneration);
    const settings = validateSettings(raw, 'broker');
    const suppliedPassword = Password.parse(rawPassword);
    return serialized(`broker:${key(projectId, sceneId)}`, async () => {
      await project(projectId, sceneId, true, requestGeneration);
      let username = settings.username;
      let password = suppliedPassword;
      if (settings.credentialRef && password === undefined) {
        const stored = await credentials.resolve(projectId, sceneId, settings.credentialRef, settings.url);
        if (!username) username = stored.username;
        password = stored.password;
      }
      await project(projectId, sceneId, true, requestGeneration);
      await disconnectInternal(projectId, sceneId);
      await project(projectId, sceneId, true, requestGeneration);
      const sessionId = randomUUID();
      status(projectId, sceneId, sessionId, 'connecting', '正在连接并等待订阅确认。');
      const url = new URL(settings.url);
      // 仅散列非凭据的 broker 地址；不会把口令写进历史或日志。
      const sourceScope = `${url.protocol}//${url.host}${url.pathname}${url.search}`;
      let client: MqttClient;
      try {
        client = mqttConnect(settings.url, {
          username: username || undefined, password, reconnectPeriod: 2000, connectTimeout: 15000,
          resubscribe: false, clean: true, queueQoSZero: false, rejectUnauthorized: true
        });
      } catch {
        status(projectId, sceneId, sessionId, 'error', '无法初始化 MQTT 连接，请检查地址和配置。');
        throw new ApplicationError('MQTT_CONNECT_FAILED', '无法初始化 MQTT 连接，请检查地址和配置。');
      }
      let resolveInitial!: (value: MqttStatus) => void;
      let rejectInitial!: (error: Error) => void;
      const ready = new Promise<MqttStatus>((resolve, reject) => { resolveInitial = resolve; rejectInitial = reject; });
      const item: Connection = { projectId, sceneId, sessionId, generation: requestGeneration, settings, sourceScope, client, connected: false,
        awaitingSubscription: false, everConnected: false, closing: false, initialSettled: false, resolveInitial, rejectInitial, timer: null, closePromise: null };
      const id = key(projectId, sceneId);
      connections.set(id, item);
      const failInitial = (message: string): void => {
        if (!item.initialSettled) {
          item.initialSettled = true;
          if (item.timer) clearTimeout(item.timer);
          item.timer = null;
          item.rejectInitial(new ApplicationError('MQTT_CONNECT_FAILED', message, undefined, true));
        }
      };
      const offline = (): void => {
        if (item.closing || connections.get(id) !== item) return;
        item.awaitingSubscription = false;
        if (item.connected) {
          item.connected = false;
          history.connectionChanged(projectId, sceneId, false, settings);
        }
        if (item.everConnected) status(projectId, sceneId, sessionId, 'reconnecting', '连接中断，正在尝试重新连接；实时数据可能过期。');
      };
      client.on('connect', () => {
        if (item.closing || connections.get(id) !== item) return;
        item.connected = false;
        item.awaitingSubscription = true;
        client.subscribe([...new Set(settings.subscriptions)], { qos: 1 }, (error, granted) => {
          if (item.closing || connections.get(id) !== item) return;
          item.awaitingSubscription = false;
          if (error || !granted || granted.length !== new Set(settings.subscriptions).size || granted.some((entry) => entry.qos === 128)) {
            const message = 'MQTT 订阅失败或被 Broker 拒绝。';
            status(projectId, sceneId, sessionId, 'error', message);
            failInitial(message);
            if (item.everConnected) {
              connections.delete(id);
              void endConnection(item, '订阅失败，连接已关闭。').catch(() => {
                if (generation(projectId) === item.generation) status(projectId, sceneId, sessionId, 'error', '订阅失败且关闭 MQTT 连接时发生错误。');
              });
            }
            return;
          }
          item.connected = true;
          item.everConnected = true;
          history.connectionChanged(projectId, sceneId, true, settings);
          const current = status(projectId, sceneId, sessionId, 'connected', '已连接并订阅；消息发布设备身份未验证。');
          if (!item.initialSettled) {
            item.initialSettled = true;
            if (item.timer) clearTimeout(item.timer);
            item.timer = null;
            item.resolveInitial(current);
          }
        });
      });
      client.on('message', (topic, bytes) => {
        // Broker 允许在 SUBACK 之前推送匹配消息；实际收到的数据可以透传，但不能因此宣称已连接或覆盖完整。
        if (item.closing || (!item.connected && !item.awaitingSubscription) || connections.get(id) !== item) return;
        const received = Date.now();
        try { processMessage(item, topic, parsePayload(bytes), 'unverified', sourceScope, received); }
        catch (error) {
          const message = error instanceof ApplicationError ? error.message : 'MQTT 消息处理失败。';
          status(projectId, sceneId, sessionId, 'error', message);
        }
      });
      client.on('error', () => {
        if (item.closing || connections.get(id) !== item) return;
        status(projectId, sceneId, sessionId, 'error', item.everConnected ? 'MQTT 连接发生错误，状态可能已过期。' : 'MQTT 连接失败，请检查 Broker、网络与凭据。');
        if (!item.everConnected) failInitial('MQTT 连接失败，请检查 Broker、网络与凭据。');
      });
      client.on('offline', offline);
      client.on('close', () => {
        offline();
        if (!item.closing && !item.everConnected) failInitial('MQTT 连接在订阅完成前已关闭。');
      });
      client.on('reconnect', () => {
        if (!item.closing && connections.get(id) === item) status(projectId, sceneId, sessionId, 'reconnecting', '正在重新连接 MQTT，实时数据不可视为最新。');
      });
      item.timer = setTimeout(() => failInitial('等待 MQTT 连接或订阅确认超时。'), 16000);
      try { return await ready; }
      catch (error) {
        if (connections.get(id) === item) connections.delete(id);
        await endConnection(item, '连接未建立。');
        throw error;
      }
    });
  }

  async function disconnect(projectId: string, sceneId: string): Promise<void> {
    const requestGeneration = generation(projectId);
    await project(projectId, sceneId, false, requestGeneration);
    // 初次连接仍在等待网络时也允许立即取消，而不是等到超时。
    const pending = active(projectId, sceneId);
    if (pending && !pending.initialSettled) {
      connections.delete(key(projectId, sceneId));
      await endConnection(pending);
    }
    await serialized(`broker:${key(projectId, sceneId)}`, () => {
      assertCurrent(projectId, requestGeneration);
      return disconnectInternal(projectId, sceneId);
    });
  }

  const stopLegacySimulatorInternal = async (projectId: string, sceneId: string): Promise<void> => {
    const id = key(projectId, sceneId);
    const item = simulators.get(id);
    if (item?.timer) clearInterval(item.timer);
    simulators.delete(id);
  };

  const simulation = new ScenarioSimulationService({
    context,
    history,
    generation,
    assertCurrent,
    serialized,
    projectCheck: project,
    stopLegacySimulator: stopLegacySimulatorInternal,
    isDisposed: () => disposed,
    isClosingProject: (projectId) => closingProjects.has(projectId)
  });

  async function startSimulator(projectId: string, sceneId: string, raw: MqttSettings): Promise<{ sessionId: string }> {
    const requestGeneration = generation(projectId);
    await project(projectId, sceneId, true, requestGeneration);
    const settings = validateSettings(raw, 'simulator');
    return serialized(`sim-mode:${key(projectId, sceneId)}`, async () => {
      await project(projectId, sceneId, true, requestGeneration);
      await simulation.stopForLegacySimulator(projectId, sceneId);
      const id = key(projectId, sceneId);
      const previous = simulators.get(id);
      const item: Simulator = { projectId, sceneId, sessionId: randomUUID(), generation: requestGeneration, settings, sequence: 0, timer: null };
      const sample = simulatorPayload(settings, 0, Date.now());
      // 启动前验证绑定路径；模拟永远不会接触 MQTT publish。
      normalizeMessage(projectId, sceneId, item.sessionId, 'simulation', item.sessionId, settings, settings.simulator.topic, sample, Date.now());
      if (previous?.timer) clearInterval(previous.timer);
      simulators.set(id, item);
      const tick = (): void => {
        if (disposed || generation(projectId) !== item.generation || simulators.get(id) !== item) return;
        try {
          item.sequence += 1;
          const now = Date.now();
          const payload = simulatorPayload(settings, item.sequence, now);
          processMessage(item, settings.simulator.topic, payload, 'simulation', item.sessionId, now);
        } catch (error) {
          if (item.timer) clearInterval(item.timer);
          simulators.delete(id);
          status(projectId, sceneId, item.sessionId, 'error', error instanceof ApplicationError ? error.message : '本地模拟器发生错误，已停止。');
          status(projectId, sceneId, item.sessionId, 'disconnected', '本地模拟器已停止。');
        }
      };
      item.timer = setInterval(tick, settings.simulator.intervalMs);
      tick();
      if (simulators.get(id) !== item) throw new ApplicationError('MQTT_SIMULATOR_FAILED', '本地模拟器启动失败。');
      return { sessionId: item.sessionId };
    });
  }

  async function stopSimulator(projectId: string, sceneId: string): Promise<void> {
    const requestGeneration = generation(projectId);
    await project(projectId, sceneId, false, requestGeneration);
    await serialized(`sim-mode:${key(projectId, sceneId)}`, async () => {
      assertCurrent(projectId, requestGeneration);
      await stopLegacySimulatorInternal(projectId, sceneId);
    });
  }

  async function closeProject(projectId: string, closingSession: ProjectSession): Promise<void> {
    Id.parse(projectId);
    generations.set(projectId, generation(projectId) + 1);
    closingProjects.add(projectId);
    history.beginClose(projectId, closingSession);
    try {
      simulation.closeProject(projectId);
      for (const [id, item] of simulators) if (item.projectId === projectId) {
        if (item.timer) clearInterval(item.timer);
        simulators.delete(id);
      }
      const closing = [...connections.entries()].filter(([, item]) => item.projectId === projectId);
      for (const [id] of closing) connections.delete(id);
      const allConnections = new Set([...closing.map(([, item]) => item), ...[...closingConnections].filter((item) => item.projectId === projectId)]);
      const results = await Promise.allSettled([...allConnections].map((item) => endConnection(item)));
      await history.closeProject(projectId, closingSession);
      const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
      if (failed) throw failed.reason;
    } finally {
      closingProjects.delete(projectId);
    }
  }

  context.handle(IPC.mqttConnect, connect);
  context.handle(IPC.mqttCredentialsList, (projectId: string, sceneId: string) => credentials.list(projectId, sceneId));
  context.handle(IPC.mqttCredentialsListProject, (projectId: string) => credentials.listProject(projectId));
  context.handle(IPC.mqttCredentialsSave, (projectId: string, sceneId: string, url: string, username: string, password: string) => credentials.save(projectId, sceneId, url, username, password));
  context.handle(IPC.mqttCredentialsRemove, (projectId: string, sceneId: string, credentialRef: string) => credentials.remove(projectId, sceneId, credentialRef));
  context.handle(IPC.mqttDisconnect, disconnect);
  context.handle(IPC.mqttStartSimulator, startSimulator);
  context.handle(IPC.mqttStopSimulator, stopSimulator);
  context.handle(IPC.simulationStart, (projectId: string, sceneId: string, scenario: SimulationScenario) => simulation.start(projectId, sceneId, scenario));
  context.handle(IPC.simulationPause, (projectId: string, sceneId: string) => simulation.pause(projectId, sceneId));
  context.handle(IPC.simulationResume, (projectId: string, sceneId: string) => simulation.resume(projectId, sceneId));
  context.handle(IPC.simulationStep, (projectId: string, sceneId: string, deltaSimMs?: number) => simulation.step(projectId, sceneId, deltaSimMs));
  context.handle(IPC.simulationReset, (projectId: string, sceneId: string) => simulation.reset(projectId, sceneId));
  context.handle(IPC.simulationSetSpeed, (projectId: string, sceneId: string, speed: number) => simulation.setSpeed(projectId, sceneId, speed));
  context.handle(IPC.simulationTriggerFault, (projectId: string, sceneId: string, faultId: string, active: boolean) => simulation.triggerFault(projectId, sceneId, faultId, active));
  context.handle(IPC.simulationUpdateScenario, (projectId: string, sceneId: string, scenario: SimulationScenario) => simulation.updateScenario(projectId, sceneId, scenario));
  context.handle(IPC.simulationGetState, (projectId: string, sceneId: string) => simulation.getState(projectId, sceneId));
  context.handle(IPC.historyGetSettings, (projectId: string) => history.getSettings(projectId));
  context.handle(IPC.historyGetCapabilities, (projectId: string, sceneId: string) => history.getCapabilities(projectId, sceneId));
  context.handle(IPC.historyGetStorageStatus, (projectId: string) => history.getStorageStatus(projectId));
  context.handle(IPC.historySetSettings, (projectId: string, settings: HistorySettings) => history.setSettings(projectId, settings));
  context.handle(IPC.historyStartRecording, (projectId: string, scene: SceneDocument, runtimeAssets: ProjectAsset[]) => history.startRecording(projectId, scene, runtimeAssets));
  context.handle(IPC.historyStopRecording, (projectId: string, sceneId: string) => history.stopRecording(projectId, sceneId));
  context.handle(IPC.historyStartQuery, (query: HistoryQuery) => history.startQuery(query));
  context.handle(IPC.historyReadPage, (queryId: string, cursor?: string) => history.readPage(queryId, cursor));
  context.handle(IPC.historyDataVersion, (projectId: string) => history.dataVersion(projectId));
  context.handle(IPC.historyCancel, (queryId: string) => history.cancel(queryId));
  context.handle(IPC.historyListArchives, (projectId: string) => history.listArchives(projectId));
  context.handle(IPC.historyListAudit, (projectId: string, sceneId: string, cursor?: HistoryAuditCursor) => history.listAudit(projectId, sceneId, cursor));
  context.handle(IPC.historyRemoveRange, (query: HistoryQuery) => history.removeRange(query));
  context.handle(IPC.historyPurgeScene, (projectId: string, sceneId: string) => history.purgeScene(projectId, sceneId));
  context.handle(IPC.historyExportOffline, (options: HistoryExportOptions, operationId: string) => history.exportOffline(options, operationId));
  context.handle(IPC.historyCancelExport, (projectId: string, operationId: string) => history.cancelExport(projectId, operationId));
  context.handle(IPC.historyAcknowledgeExport, (projectId: string, operationId: string) => history.acknowledgeExport(projectId, operationId));

  return {
    closeProject,
    hasActiveHistoryExports: () => history.hasActiveExports(),
    hasPendingHistoryExportReports: () => history.hasActiveExports(),
    settleHistoryExportsAfterRendererFailure: () => history.settleExportsAfterRendererFailure(),
    hasHistoricalAssetReferences: (projectId, assetId) => history.hasHistoricalAssetReferences(projectId, assetId),
    resolveHistoricalAsset: (projectId, sceneVersionId, assetId, relativePath) => history.resolveHistoricalAsset(projectId, sceneVersionId, assetId, relativePath),
    async dispose() {
      if (disposed) return;
      disposed = true;
      simulation.dispose();
      for (const item of simulators.values()) if (item.timer) clearInterval(item.timer);
      simulators.clear();
      const allConnections = new Set([...connections.values(), ...closingConnections]);
      connections.clear();
      const results = await Promise.allSettled([...allConnections].map((item) => endConnection(item)));
      await history.dispose();
      const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
      if (failed) throw failed.reason;
    }
  };
}
