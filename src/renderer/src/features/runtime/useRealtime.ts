import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  DeviceObservation,
  Id,
  JsonValue,
  MqttStatus,
  ProjectAsset,
  Result,
  SceneDocument,
  SimulationRuntimeStatus,
  SimulationScenario,
  SimulationStepResult
} from '@shared/types';
import { createDefaultSimulationScenario } from '@shared/simulation';
import { WarehouseProfileSchema } from '@shared/warehouse';
import { parseGeneratorSnapshot } from '@shared/mqtt-fields';
import { assetUrl } from '@shared/bridge';
import { ModelScriptSession, type ModelScriptStatus } from '@engine/ModelScript';
import { bridge, unwrap, useAppStore } from '../../store/app';
import { getRuntime } from '../editor/runtimeRef';
import { SimulationRingBuffer, type RingBufferStats } from './SimulationRingBuffer';

export interface SessionCredentials {
  username: string;
  password: string;
  useSavedCredential: boolean;
}

export interface LiveDevice {
  key: string;
  observation: DeviceObservation;
  expired: boolean;
  conflicting: boolean;
}

export interface SimulationControls {
  start(scenario?: SimulationScenario): Promise<SimulationRuntimeStatus>;
  pause(): Promise<SimulationRuntimeStatus>;
  resume(): Promise<SimulationRuntimeStatus>;
  step(deltaSimMs?: number): Promise<SimulationStepResult>;
  reset(): Promise<SimulationRuntimeStatus>;
  setSpeed(speed: number): Promise<SimulationRuntimeStatus>;
  triggerFault(faultId: Id, active: boolean): Promise<SimulationRuntimeStatus>;
  updateScenario(scenario: SimulationScenario): Promise<SimulationRuntimeStatus>;
}

export interface RealtimeState {
  status: MqttStatus | null;
  devices: LiveDevice[];
  error: string | null;
  recording: boolean;
  simulationActive: boolean;
  simulationSessionId: string | null;
  simulationStatus: SimulationRuntimeStatus | null;
  ringBuffer: SimulationRingBuffer;
  ringBufferStats: RingBufferStats;
  simulationControls: SimulationControls;
  scripts: ModelScriptStatus[];
  enableScript(entityId: string): Promise<void>;
  disableScript(entityId: string): void;
  refreshHistorySettings(): Promise<void>;
}

let transitions: Promise<void> = Promise.resolve();

function queue(action: () => Promise<void>): Promise<void> {
  const next = transitions.then(action);
  transitions = next.catch(() => undefined);
  return next;
}

function observationKey(item: DeviceObservation): string {
  return JSON.stringify([item.sourceKind, item.sourceId, item.bindingId, item.deviceId]);
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

export function useRealtime(
  active: boolean,
  scene: SceneDocument | null,
  assets: ProjectAsset[],
  credentials: SessionCredentials,
  sharedRingBuffer?: SimulationRingBuffer
): RealtimeState {
  const page = useAppStore((state) => state.page);
  const projectId = useAppStore((state) => state.session?.project.projectId);
  const readOnly = useAppStore((state) => state.session?.readOnly ?? true);
  const operationPending = useAppStore((state) => state.operationPending);
  const runtimeLoading = useAppStore((state) => state.runtimeLoading);
  const runtimeError = useAppStore((state) => state.runtimeError);
  const contextState = useAppStore((state) => state.contextState);
  const defaultRingBufferRef = useRef<SimulationRingBuffer | null>(null);
  if (!defaultRingBufferRef.current) {
    defaultRingBufferRef.current = new SimulationRingBuffer();
  }
  const ringBuffer = sharedRingBuffer ?? defaultRingBufferRef.current;

  const [status, setStatus] = useState<MqttStatus | null>(null);
  const [observations, setObservations] = useState<Map<string, DeviceObservation>>(() => new Map());
  const [conflictingObservations, setConflictingObservations] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const [generatorError, setGeneratorError] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [simulationActive, setSimulationActive] = useState(false);
  const [simulationSessionId, setSimulationSessionId] = useState<string | null>(null);
  const [simulationStatus, setSimulationStatus] = useState<SimulationRuntimeStatus | null>(null);
  const [ringBufferStats, setRingBufferStats] = useState<RingBufferStats>({ count: 0, startUtcMs: null, endUtcMsExclusive: null });
  const [scripts, setScripts] = useState<ModelScriptStatus[]>([]);
  const scriptSessionRef = useRef<ModelScriptSession | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const observationsRef = useRef(new Map<string, DeviceObservation>());
  const latestTimedRef = useRef(new Map<string, DeviceObservation>());
  const conflictsRef = useRef(new Set<string>());
  const baselineRef = useRef(new Map<string, SceneDocument['entities'][number]['transform']>());
  const currentSceneRef = useRef(scene);
  const currentAssetsRef = useRef(assets);
  const credentialsRef = useRef(credentials);
  const recordingRef = useRef(false);
  const activeRef = useRef(active);
  const pageRef = useRef(page);
  const simulationStatusRef = useRef<SimulationRuntimeStatus | null>(null);
  const scenarioSessionIdRef = useRef<string | null>(null);
  const legacySessionIdRef = useRef<string | null>(null);
  const pendingSimulationRef = useRef(new Map<string, DeviceObservation>());
  const acceptObservationRef = useRef<(item: DeviceObservation) => void>(() => undefined);
  const faultHighlightedRef = useRef(new Set<string>());
  const warehouseVisualTouchedRef = useRef(new Set<string>());

  currentSceneRef.current = scene;
  currentAssetsRef.current = assets;
  credentialsRef.current = credentials;
  activeRef.current = active;
  pageRef.current = page;
  simulationStatusRef.current = simulationStatus;
  const sceneId = scene?.sceneId;

  const syncRingStats = useCallback(() => {
    if (!projectId || !sceneId) {
      setRingBufferStats({ count: 0, startUtcMs: null, endUtcMsExclusive: null });
      return;
    }
    setRingBufferStats(ringBuffer.getStats(projectId, sceneId));
  }, [projectId, sceneId, ringBuffer]);

  useEffect(() => {
    if (!active || !projectId || !sceneId || !scene) {
      scenarioSessionIdRef.current = null;
      legacySessionIdRef.current = null;
      pendingSimulationRef.current.clear();
      setSimulationSessionId(null);
      setSimulationStatus(null);
      setSimulationActive(false);
      return;
    }
    let alive = true;
    let started = false;
    let brokerSessionId: string | null = null;
    const startScene = structuredClone(scene);
    const runtimeAssets = structuredClone(assets);
    observationsRef.current = new Map();
    latestTimedRef.current = new Map();
    conflictsRef.current = new Set();
    pendingSimulationRef.current.clear();
    scenarioSessionIdRef.current = null;
    legacySessionIdRef.current = null;
    baselineRef.current = new Map(startScene.entities.map((entity) => [entity.entityId, structuredClone(entity.transform)]));
    setObservations(new Map());
    setConflictingObservations(new Set());
    setStatus(null);
    setError(null);
    setGeneratorError(null);
    setRecording(false);
    setSimulationActive(false);
    setSimulationSessionId(null);
    setSimulationStatus(null);
    recordingRef.current = false;
    syncRingStats();

    function acceptObservation(item: DeviceObservation) {
      const key = observationKey(item);
      const previous = latestTimedRef.current.get(key);
      const time = item.eventTimeUtcMs;
      const previousTime = previous?.eventTimeUtcMs;
      if (time !== null && time <= item.receivedTimeUtcMs) {
        if (previous && previousTime !== null && previousTime !== undefined) {
          if (time < previousTime) return;
          if (
            time === previousTime &&
            JSON.stringify([item.state, item.position, item.rotationQuaternion, item.coordinateSpace]) !==
              JSON.stringify([previous.state, previous.position, previous.rotationQuaternion, previous.coordinateSpace])
          ) {
            conflictsRef.current = new Set(conflictsRef.current).add(key);
            setConflictingObservations(conflictsRef.current);
            return;
          }
          if (time > previousTime && conflictsRef.current.has(key)) {
            const conflicts = new Set(conflictsRef.current);
            conflicts.delete(key);
            conflictsRef.current = conflicts;
            setConflictingObservations(conflicts);
          }
        }
        latestTimedRef.current.set(key, item);
      }
      const next = new Map(observationsRef.current);
      next.set(key, item);
      observationsRef.current = next;
      setObservations(next);
      setNow(Date.now());
      if (item.sourceKind === 'simulation') {
        ringBuffer.recordObservation(item, currentSceneRef.current ?? startScene, currentAssetsRef.current, simulationStatusRef.current);
        syncRingStats();
      }
    }
    acceptObservationRef.current = acceptObservation;

    function flushPendingSimulation(targetSessionId: string) {
      if (!targetSessionId || pendingSimulationRef.current.size === 0) return;
      for (const [pendingKey, pendingItem] of [...pendingSimulationRef.current.entries()]) {
        if (pendingItem.sessionId === targetSessionId) {
          pendingSimulationRef.current.delete(pendingKey);
          acceptObservation(pendingItem);
        }
      }
    }

    function applySimulationStatus(nextSim: SimulationRuntimeStatus) {
      if (!alive || nextSim.projectId !== projectId || nextSim.sceneId !== sceneId) return;
      simulationStatusRef.current = nextSim;
      setSimulationStatus(nextSim);
      ringBuffer.recordStatusTransition(projectId, sceneId, nextSim, currentSceneRef.current ?? startScene, currentAssetsRef.current);
      syncRingStats();
      if (nextSim.playback === 'running' || nextSim.playback === 'paused') {
        if (nextSim.sessionId) {
          scenarioSessionIdRef.current = nextSim.sessionId;
          setSimulationSessionId(nextSim.sessionId);
          flushPendingSimulation(nextSim.sessionId);
        }
        setSimulationActive(nextSim.playback === 'running');
      } else {
        scenarioSessionIdRef.current = null;
        setSimulationSessionId(legacySessionIdRef.current);
        setSimulationActive(Boolean(legacySessionIdRef.current));
        if (nextSim.playback === 'error' && nextSim.message) {
          setError(`仿真运行异常：${nextSim.message}`);
        }
      }
    }

    const unsubscribeStatus = bridge().mqtt.onStatus((next) => {
      if (!alive || !started || next.projectId !== projectId || next.sceneId !== sceneId) return;
      if (legacySessionIdRef.current === next.sessionId) {
        if (next.state === 'error') setError(`模拟或历史服务提示：${next.message ?? '未知错误'}`);
        if (next.state === 'disconnected') {
          legacySessionIdRef.current = null;
          setSimulationSessionId(scenarioSessionIdRef.current);
          setSimulationActive(simulationStatusRef.current?.playback === 'running');
        }
        return;
      }
      if (startScene.mqtt.enabled && next.state === 'connecting') brokerSessionId = next.sessionId;
      if (!brokerSessionId || next.sessionId !== brokerSessionId) return;
      if (next.state !== 'connected') {
        const retained = new Map([...observationsRef.current].filter(([, item]) => item.sourceKind === 'simulation'));
        observationsRef.current = retained;
        setObservations(retained);
      }
      setStatus(next);
    });

    const unsubscribeSimStatus = bridge().simulation?.onStatus((nextSim) => {
      if (!alive || !started) return;
      applySimulationStatus(nextSim);
    }) ?? (() => undefined);

    const unsubscribeObservation = bridge().mqtt.onObservation((item) => {
      if (!alive || !started || item.projectId !== projectId || item.sceneId !== sceneId) return;
      if (item.sourceKind === 'simulation') {
        if (
          (legacySessionIdRef.current && legacySessionIdRef.current === item.sessionId) ||
          (scenarioSessionIdRef.current && scenarioSessionIdRef.current === item.sessionId)
        ) {
          acceptObservation(item);
        } else {
          if (pendingSimulationRef.current.size >= 1000) {
            const oldestKey = pendingSimulationRef.current.keys().next().value;
            if (oldestKey !== undefined) pendingSimulationRef.current.delete(oldestKey);
          }
          pendingSimulationRef.current.set(JSON.stringify([item.sessionId, observationKey(item)]), item);
        }
        return;
      }
      if (brokerSessionId && brokerSessionId === item.sessionId) acceptObservation(item);
    });

    const startedTask = queue(async () => {
      if (!alive) return;
      started = true;
      try {
        const settings = unwrap(await bridge().history.getSettings(projectId));
        if (!alive) return;
        if (settings.localEnabled && !readOnly) {
          try {
            unwrap(await bridge().history.startRecording(projectId, startScene, runtimeAssets));
            if (alive) {
              recordingRef.current = true;
              setRecording(true);
            }
          } catch (failure) {
            if (alive) setError(`历史记录未启动：${failure instanceof Error ? failure.message : '未知错误'}`);
          }
        }
        if (!alive) return;
        if (startScene.mqtt.enabled) {
          try {
            const config = {
              ...startScene.mqtt,
              username: credentialsRef.current.username,
              credentialRef: credentialsRef.current.useSavedCredential ? startScene.mqtt.credentialRef : null
            };
            const result = unwrap(await bridge().mqtt.connect(projectId, sceneId, config, credentialsRef.current.password || undefined));
            if (alive) {
              brokerSessionId = result.sessionId;
              setStatus(result);
            }
          } catch (failure) {
            if (alive) setError(`MQTT 连接未完成：${failure instanceof Error ? failure.message : '未知错误'}`);
          }
        }
        if (!alive) return;

        let existingSimState: SimulationRuntimeStatus | null = null;
        if (bridge().simulation) {
          try {
            existingSimState = unwrap(await bridge().simulation!.getState(projectId, sceneId));
            if (alive && existingSimState) {
              applySimulationStatus(existingSimState);
            }
          } catch {
            // Ignore getState errors during startup
          }
        }
        if (!alive) return;

        if (
          pageRef.current === 'preview' &&
          bridge().simulation &&
          startScene.simulation?.enabled &&
          startScene.simulation.autoStart === true &&
          startScene.simulation.rules.length > 0 &&
          !startScene.mqtt.simulator.enabled &&
          (!existingSimState || existingSimState.playback === 'idle')
        ) {
          try {
            const startedSim = unwrap(await bridge().simulation!.start(projectId, sceneId, startScene.simulation));
            if (alive) applySimulationStatus(startedSim);
          } catch (failure) {
            if (alive) setError(`场景仿真未启动：${failure instanceof Error ? failure.message : '未知错误'}`);
          }
        } else if (startScene.mqtt.simulator.enabled) {
          try {
            const result = unwrap(await bridge().mqtt.startSimulator(projectId, sceneId, startScene.mqtt));
            if (alive) {
              legacySessionIdRef.current = result.sessionId;
              setSimulationSessionId(scenarioSessionIdRef.current ?? result.sessionId);
              setSimulationActive(true);
              flushPendingSimulation(result.sessionId);
            }
          } catch (failure) {
            if (alive) setError(`本地模拟未启动：${failure instanceof Error ? failure.message : '未知错误'}`);
          }
        }
      } catch (failure) {
        if (alive) setError(failure instanceof Error ? failure.message : '运行服务启动失败');
      }
    });
    void startedTask.catch((failure: unknown) => {
      if (alive) setError(failure instanceof Error ? failure.message : '运行服务启动失败');
    });

    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => {
      alive = false;
      started = false;
      unsubscribeStatus();
      unsubscribeSimStatus();
      unsubscribeObservation();
      window.clearInterval(interval);
      pendingSimulationRef.current.clear();
      void queue(async () => {
        const failures: string[] = [];
        const actions: Array<() => Promise<unknown>> = [
          () => bridge().mqtt.stopSimulator(projectId, sceneId),
          () => bridge().mqtt.disconnect(projectId, sceneId),
          () => bridge().history.stopRecording(projectId, sceneId)
        ];
        if (useAppStore.getState().page !== 'history' && bridge().simulation) {
          actions.unshift(() => bridge().simulation!.reset(projectId, sceneId));
        }
        for (const action of actions) {
          try {
            unwrap((await action()) as Result<unknown>);
          } catch (failure) {
            failures.push(failure instanceof Error ? failure.message : '停止失败');
          }
        }
        if (failures.length && activeRef.current) {
          useAppStore.getState().setRuntimeError(`运行服务停止未完成：${failures.join('；')}`);
        }
      });
    };
  }, [active, projectId, sceneId, readOnly, ringBuffer, syncRingStats]);

  const devices = useMemo(() => {
    const sceneBindings = new Map((scene?.mqtt.bindings ?? []).map((binding) => [binding.bindingId, binding]));
    const fallbackSimTtl = Math.max((scene?.simulation?.tickIntervalMs ?? 250) * 4, 5000);
    const isPausedScenario = simulationStatus?.playback === 'paused';

    const rows = [...observations.entries()]
      .filter(([, item]) => item.projectId === projectId && item.sceneId === sceneId)
      .map(([key, observation]) => {
        const isScenarioObs =
          observation.sourceKind === 'simulation' &&
          (simulationStatus?.sessionId === observation.sessionId || scenarioSessionIdRef.current === observation.sessionId);
        const explicitTtl = sceneBindings.get(observation.bindingId)?.ttlMs ?? null;
        const ttl = explicitTtl ?? (isScenarioObs || simulationSessionId === observation.sessionId ? fallbackSimTtl : null);
        const time = observation.eventTimeUtcMs;
        const pausedHold = isScenarioObs && isPausedScenario;
        const expired =
          ttl === null ||
          time === null ||
          time > observation.receivedTimeUtcMs ||
          (!pausedHold && (time > now || now - time >= ttl)) ||
          (observation.sourceKind === 'simulation' ? !simulationActive && !pausedHold : status?.state !== 'connected');
        return { key, observation, expired, conflicting: conflictingObservations.has(key) };
      });

    const sourcesByEntity = new Map<string, Set<string>>();
    for (const row of rows) {
      if (row.expired) continue;
      const sources = sourcesByEntity.get(row.observation.entityId) ?? new Set<string>();
      sources.add(JSON.stringify([row.observation.sourceKind, row.observation.sourceId]));
      sourcesByEntity.set(row.observation.entityId, sources);
    }
    for (const row of rows) {
      row.conflicting ||= (sourcesByEntity.get(row.observation.entityId)?.size ?? 0) > 1;
    }
    return rows;
  }, [
    observations,
    conflictingObservations,
    now,
    projectId,
    sceneId,
    scene?.mqtt.bindings,
    scene?.simulation?.tickIntervalMs,
    status?.state,
    simulationActive,
    simulationSessionId,
    simulationStatus?.playback,
    simulationStatus?.sessionId
  ]);

  useEffect(() => {
    if (page !== 'preview' || !active || !projectId || !sceneId || !scene) {
      setScripts([]);
      return;
    }
    const runtime = getRuntime();
    if (!runtime) return;
    const session = new ModelScriptSession(
      structuredClone(scene),
      structuredClone(assets),
      runtime,
      (asset, file) => assetUrl(projectId, asset, file),
      () => {
        const current = useAppStore.getState();
        return (
          activeRef.current &&
          current.page === 'preview' &&
          current.scene?.sceneId === sceneId &&
          !current.operationPending &&
          !current.runtimeLoading &&
          !current.runtimeError &&
          current.contextState === 'ready' &&
          getRuntime() === runtime
        );
      },
      setScripts
    );
    scriptSessionRef.current = session;
    setScripts(session.statuses());
    return () => {
      if (scriptSessionRef.current === session) scriptSessionRef.current = null;
      session.dispose();
    };
  }, [active, page, projectId, sceneId]);

  useEffect(() => {
    if (!active || page !== 'preview' || !scene || scene.sceneId !== sceneId) return;
    const latest = useAppStore.getState();
    if (!activeRef.current || latest.page !== 'preview' || latest.scene?.sceneId !== sceneId) return;
    const runtime = getRuntime();
    if (
      operationPending ||
      runtimeLoading ||
      runtimeError ||
      contextState !== 'ready' ||
      latest.operationPending ||
      latest.runtimeLoading ||
      latest.runtimeError ||
      latest.contextState !== 'ready'
    ) {
      for (const entityId of baselineRef.current.keys()) scriptSessionRef.current?.update(entityId, null, null);
      return;
    }
    if (!runtime) return;
    const byEntity = new Map<string, LiveDevice[]>();
    for (const device of devices) {
      const values = byEntity.get(device.observation.entityId) ?? [];
      values.push(device);
      byEntity.set(device.observation.entityId, values);
    }
    const generators = new Map(scene.entities.filter((entity) => entity.kind === 'model-generator').map((entity) => [entity.entityId, entity]));
    const entitiesById = new Map(scene.entities.map((entity) => [entity.entityId, entity]));
    const fallbackSimTtl = Math.max((scene.simulation?.tickIntervalMs ?? 250) * 4, 5000);
    const failures: string[] = [];
    let current = true;

    for (const [entityId, baseline] of baselineRef.current) {
      const candidates = (byEntity.get(entityId) ?? []).filter((device) => !device.expired);
      const usable = candidates.length === 1 && !candidates[0].conflicting ? candidates[0].observation : null;
      const observation = usable?.coordinateSpace === 'scene-meters' ? usable : null;
      const binding = usable && scene.mqtt.bindings.find((item) => item.bindingId === usable.bindingId);
      const effectiveTtl = binding?.ttlMs ?? (usable?.sourceKind === 'simulation' ? fallbackSimTtl : null);
      const expiresAt = usable && usable.eventTimeUtcMs !== null && effectiveTtl ? usable.eventTimeUtcMs + effectiveTtl : null;
      scriptSessionRef.current?.update(
        entityId,
        usable
          ? {
              deviceId: usable.deviceId,
              sourceKind: usable.sourceKind,
              eventTimeUtcMs: usable.eventTimeUtcMs,
              state: usable.state ?? null,
              position: usable.position ?? null,
              rotationQuaternion: usable.rotationQuaternion ?? null,
              coordinateSpace: usable.coordinateSpace
            }
          : null,
        expiresAt
      );
      const generator = generators.get(entityId);
      if (generator) {
        let snapshot: ReturnType<typeof parseGeneratorSnapshot> = [];
        if (observation?.state !== undefined) {
          try {
            snapshot = parseGeneratorSnapshot(generator.parameters, observation.state);
          } catch (failure) {
            failures.push(`${generator.name}：${failure instanceof Error ? failure.message : '快照无效'}`);
          }
        }
        void runtime.setGeneratedModels(entityId, snapshot).catch((failure: unknown) => {
          if (current) setGeneratorError(`${generator.name}：${failure instanceof Error ? failure.message : '模型生成失败'}`);
        });
        continue;
      }
      runtime.setTransientTransform(
        entityId,
        observation
          ? {
              position: observation.position ?? baseline.position,
              rotationQuaternion: observation.rotationQuaternion ?? baseline.rotationQuaternion,
              scale: baseline.scale
            }
          : baseline
      );

      // Apply transient warehouse server-rack door/status visuals when simulation state provides them
      const entity = entitiesById.get(entityId);
      const parsedWarehouse = entity?.parameters.warehouse ? WarehouseProfileSchema.safeParse(entity.parameters.warehouse) : null;
      if (
        parsedWarehouse?.success &&
        parsedWarehouse.data.category === 'facility-infra' &&
        parsedWarehouse.data.subType === 'server-rack'
      ) {
        if (usable && isObjectRecord(usable.state)) {
          const doorOpenDeg =
            typeof usable.state.doorOpenDeg === 'number' && Number.isFinite(usable.state.doorOpenDeg)
              ? Math.max(0, Math.min(180, usable.state.doorOpenDeg))
              : undefined;
          const rawStatus = typeof usable.state.status === 'string' ? usable.state.status : undefined;
          const mappedStatus =
            rawStatus && ['normal', 'warning', 'alarm', 'maintenance', 'offline'].includes(rawStatus)
              ? (rawStatus as 'normal' | 'warning' | 'alarm' | 'maintenance' | 'offline')
              : undefined;
          if (doorOpenDeg !== undefined || mappedStatus !== undefined) {
            runtime.applyWarehouseVisuals(entityId, {
              ...parsedWarehouse.data,
              ...(doorOpenDeg !== undefined ? { doorOpenDeg } : {}),
              ...(mappedStatus !== undefined ? { status: mappedStatus } : {})
            });
            warehouseVisualTouchedRef.current.add(entityId);
          } else if (warehouseVisualTouchedRef.current.has(entityId)) {
            runtime.applyWarehouseVisuals(entityId, undefined);
            warehouseVisualTouchedRef.current.delete(entityId);
          }
        } else if (warehouseVisualTouchedRef.current.has(entityId)) {
          runtime.applyWarehouseVisuals(entityId, undefined);
          warehouseVisualTouchedRef.current.delete(entityId);
        }
      }
    }

    // Apply fault highlights from activeFaults
    const nextFaultMap = new Map<string, 'alarm' | 'warning'>();
    for (const fault of simulationStatus?.activeFaults ?? []) {
      if (!fault.targetEntityId) continue;
      const level = fault.severity === 'error' ? 'alarm' : 'warning';
      const existing = nextFaultMap.get(fault.targetEntityId);
      if (existing !== 'alarm') nextFaultMap.set(fault.targetEntityId, level);
    }
    for (const prevId of faultHighlightedRef.current) {
      if (!nextFaultMap.has(prevId)) {
        runtime.setEntityHighlight(prevId, 'none');
      }
    }
    for (const [targetId, level] of nextFaultMap) {
      runtime.setEntityHighlight(targetId, level, 'simulation-fault');
    }
    faultHighlightedRef.current = new Set(nextFaultMap.keys());

    setGeneratorError(failures[0] ?? null);
    return () => {
      current = false;
    };
  }, [active, operationPending, runtimeLoading, runtimeError, contextState, page, sceneId, devices, scene, scripts, simulationStatus]);

  useEffect(() => {
    if (active && page === 'preview') return;
    const runtime = getRuntime();
    if (runtime) {
      for (const entityId of faultHighlightedRef.current) {
        runtime.setEntityHighlight(entityId, 'none');
      }
      for (const entityId of warehouseVisualTouchedRef.current) {
        runtime.applyWarehouseVisuals(entityId, undefined);
      }
    }
    faultHighlightedRef.current.clear();
    warehouseVisualTouchedRef.current.clear();
  }, [active, page]);

  async function enableScript(entityId: string) {
    if (!scriptSessionRef.current) throw new Error('脚本运行会话尚未就绪');
    await scriptSessionRef.current.enable(entityId);
  }

  function disableScript(entityId: string) {
    scriptSessionRef.current?.disable(entityId);
  }

  async function refreshHistorySettings() {
    if (!projectId || !sceneId || !currentSceneRef.current || !activeRef.current) return;
    await queue(async () => {
      const settings = unwrap(await bridge().history.getSettings(projectId));
      if (settings.localEnabled && !readOnly && !recordingRef.current) {
        unwrap(await bridge().history.startRecording(projectId, currentSceneRef.current!, structuredClone(currentAssetsRef.current)));
        recordingRef.current = true;
        setRecording(true);
      } else if (!settings.localEnabled) {
        recordingRef.current = false;
        setRecording(false);
      }
    });
  }

  const simulationControls = useMemo<SimulationControls>(() => {
    const requireBridge = () => {
      const sim = bridge().simulation;
      if (!sim) throw new Error('当前版本未提供仿真控制接口。');
      if (!projectId || !sceneId) throw new Error('当前没有活动场景。');
      return { sim, projectId, sceneId };
    };
    const commitStatus = (nextSim: SimulationRuntimeStatus) => {
      simulationStatusRef.current = nextSim;
      setSimulationStatus(nextSim);
      if (currentSceneRef.current) {
        ringBuffer.recordStatusTransition(
          nextSim.projectId,
          nextSim.sceneId,
          nextSim,
          currentSceneRef.current,
          currentAssetsRef.current
        );
        syncRingStats();
      }
      if (nextSim.playback === 'running' || nextSim.playback === 'paused') {
        if (nextSim.sessionId) {
          scenarioSessionIdRef.current = nextSim.sessionId;
          setSimulationSessionId(nextSim.sessionId);
          for (const [pendingKey, pendingItem] of [...pendingSimulationRef.current.entries()]) {
            if (pendingItem.sessionId === nextSim.sessionId) {
              pendingSimulationRef.current.delete(pendingKey);
              acceptObservationRef.current(pendingItem);
            }
          }
        }
        setSimulationActive(nextSim.playback === 'running');
      } else {
        scenarioSessionIdRef.current = null;
        setSimulationSessionId(legacySessionIdRef.current);
        setSimulationActive(Boolean(legacySessionIdRef.current));
      }
      return nextSim;
    };

    return {
      async start(scenario) {
        const { sim, projectId: pid, sceneId: sid } = requireBridge();
        const payload = scenario ?? currentSceneRef.current?.simulation ?? createDefaultSimulationScenario();
        const nextSim = unwrap(await sim.start(pid, sid, payload));
        return commitStatus(nextSim);
      },
      async pause() {
        const { sim, projectId: pid, sceneId: sid } = requireBridge();
        const nextSim = unwrap(await sim.pause(pid, sid));
        return commitStatus(nextSim);
      },
      async resume() {
        const { sim, projectId: pid, sceneId: sid } = requireBridge();
        const nextSim = unwrap(await sim.resume(pid, sid));
        return commitStatus(nextSim);
      },
      async step(deltaSimMs) {
        const { sim, projectId: pid, sceneId: sid } = requireBridge();
        const result = unwrap(await sim.step(pid, sid, deltaSimMs));
        commitStatus(result.status);
        if (currentSceneRef.current) {
          ringBuffer.recordStepDeltas(pid, sid, result, currentSceneRef.current, currentAssetsRef.current);
          syncRingStats();
        }
        return result;
      },
      async reset() {
        const { sim, projectId: pid, sceneId: sid } = requireBridge();
        const nextSim = unwrap(await sim.reset(pid, sid));
        return commitStatus(nextSim);
      },
      async setSpeed(speed) {
        const { sim, projectId: pid, sceneId: sid } = requireBridge();
        const nextSim = unwrap(await sim.setSpeed(pid, sid, speed));
        return commitStatus(nextSim);
      },
      async triggerFault(faultId, nextActive) {
        const { sim, projectId: pid, sceneId: sid } = requireBridge();
        const nextSim = unwrap(await sim.triggerFault(pid, sid, faultId, nextActive));
        return commitStatus(nextSim);
      },
      async updateScenario(scenario) {
        const { sim, projectId: pid, sceneId: sid } = requireBridge();
        const nextSim = unwrap(await sim.updateScenario(pid, sid, scenario));
        return commitStatus(nextSim);
      }
    };
  }, [projectId, sceneId, ringBuffer, syncRingStats]);

  return {
    status,
    devices,
    error: error ?? generatorError,
    recording,
    simulationActive,
    simulationSessionId,
    simulationStatus,
    ringBuffer,
    ringBufferStats,
    simulationControls,
    scripts,
    enableScript,
    disableScript,
    refreshHistorySettings
  };
}
