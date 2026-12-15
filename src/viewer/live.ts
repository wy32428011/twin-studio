import mqtt, { type MqttClient } from 'mqtt';
import { mapBinding, matchesTopic, parseGeneratorSnapshot, parsePayload, pathSegments, scalar, validTopicFilter, valueAt } from '../shared/mqtt-fields';
import type { AssetResolver, SceneRuntimeApi } from '../shared/engine';
import { ModelScriptSession, type ModelScriptStatus } from '../engine/ModelScript';
import type { DeviceBinding, JsonValue, ProjectAsset, Quat, SceneDocument, SceneEntity, TransformData, Vec3 } from '../shared/types';

interface Observation {
  bindingId: string;
  deviceId: string;
  entityId: string;
  receivedTimeUtcMs: number;
  eventTimeUtcMs: number | null;
  coordinateSpace: DeviceBinding['coordinateSpace'];
  state?: JsonValue;
  position?: Vec3;
  rotationQuaternion?: Quat;
}

export interface ViewerLiveDevice {
  observation: Observation;
  current: boolean;
  conflicting: boolean;
}

export interface ViewerLiveState {
  state: 'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'error';
  message: string;
  devices: ViewerLiveDevice[];
  scripts: ModelScriptStatus[];
}

function validateBindings(bindings: DeviceBinding[]): void {
  if (!bindings.length) throw new Error('当前场景没有设备绑定；请在编辑器导出时明确选择包含设备映射。');
  if (bindings.length > 1000 || new Set(bindings.map((binding) => binding.bindingId)).size !== bindings.length) {
    throw new Error('设备绑定数量过多或绑定 ID 重复。');
  }
  for (const binding of bindings) {
    if (!binding.deviceId || !validTopicFilter(binding.topic)) throw new Error('设备绑定缺少设备编号或包含无效主题。');
    if (!binding.statePath && !binding.positionPath && !binding.rotationPath) throw new Error('设备绑定至少需要一个状态、位置或旋转字段。');
    for (const field of [binding.deviceIdPath, binding.statePath, binding.positionPath, binding.rotationPath, binding.timestampPath, binding.eventIdPath, binding.sequencePath]) {
      if (field) pathSegments(field);
    }
  }
}

export class ViewerLive {
  private client: MqttClient | null = null;
  private generation = 0;
  private subscriptionGeneration = 0;
  private connected = false;
  private disposed = false;
  private state: ViewerLiveState['state'] = 'disconnected';
  private message = '未连接实时设备。';
  private readonly observations = new Map<string, Observation>();
  private readonly latestTimed = new Map<string, Observation>();
  private readonly conflicts = new Set<string>();
  private readonly timer: number;
  private readonly base = new Map<string, TransformData>();
  private readonly generators = new Map<string, SceneEntity>();
  private readonly bindings: DeviceBinding[];
  private readonly scripts: ModelScriptSession;

  constructor(
    scene: SceneDocument,
    private readonly runtime: SceneRuntimeApi,
    private readonly canApply: () => boolean,
    private readonly onChange: (state: ViewerLiveState) => void,
    assets: ProjectAsset[], resolve: AssetResolver
  ) {
    this.bindings = structuredClone(scene.mqtt.bindings);
    for (const binding of this.bindings) {
      const entity = scene.entities.find((item) => item.entityId === binding.entityId);
      if (entity) {
        this.base.set(entity.entityId, structuredClone(entity.transform));
        if (entity.kind === 'model-generator') this.generators.set(entity.entityId, structuredClone(entity));
      }
    }
    this.scripts = new ModelScriptSession(scene, assets, runtime, resolve, canApply, () => { if (!this.disposed) this.refresh(); });
    this.timer = window.setInterval(() => this.refresh(), 1000);
  }

  connect(address: string, username: string, password: string): void {
    validateBindings(this.bindings);
    let url: URL;
    try { url = new URL(address); } catch { throw new Error('请输入有效的 ws 或 wss 地址。'); }
    if (!['ws:', 'wss:'].includes(url.protocol) || !url.hostname || url.username || url.password || url.search || url.hash || address.length > 2000) {
      throw new Error('地址只支持不含账号、密码、查询参数或片段的 ws / wss URL。');
    }
    if (username.length > 500 || password.length > 10000) throw new Error('用户名或密码超过长度限制。');
    if (url.protocol !== 'wss:' && (username || password)) throw new Error('使用用户名或密码时必须使用 wss 加密连接。');
    this.disconnect();
    const generation = ++this.generation;
    this.state = 'connecting';
    this.message = '正在连接 MQTT，等待订阅确认。';
    this.emit();
    let client: MqttClient;
    try {
      client = mqtt.connect(url.href, {
        username: username || undefined, password: password || undefined,
        reconnectPeriod: 2000, connectTimeout: 15000, resubscribe: false, clean: true, queueQoSZero: false
      });
    } catch {
      this.state = 'error';
      this.message = '无法初始化连接，请检查地址。';
      this.emit();
      throw new Error(this.message);
    }
    this.client = client;
    const active = () => this.client === client && this.generation === generation;
    client.on('connect', () => {
      if (!active()) return;
      const subscription = ++this.subscriptionGeneration;
      this.connected = false;
      this.state = 'connecting';
      this.message = '已连接，正在确认主题订阅。';
      this.refresh();
      const topics = [...new Set(this.bindings.map((binding) => binding.topic))];
      client.subscribe(topics, { qos: 0 }, (failure, granted) => {
        if (!active() || subscription !== this.subscriptionGeneration) return;
        if (failure || !granted || granted.length !== topics.length || granted.some((item) => item.qos === 128)) {
          this.connected = false;
          this.state = 'error';
          this.message = '主题订阅未全部获准，未启用实时驱动。';
          this.refresh();
          client.end(true);
          return;
        }
        this.connected = true;
        this.state = 'connected';
        this.message = 'MQTT 已连接；设备来源尚未验证。';
        this.refresh();
      });
    });
    client.on('message', (topic, payload) => {
      if (!active()) return;
      try { this.receive(topic, payload); }
      catch (failure) {
        for (const binding of this.bindings) if (matchesTopic(binding.topic, topic)) this.observations.delete(binding.bindingId);
        this.message = failure instanceof Error ? `消息未应用：${failure.message}` : '消息未通过校验。';
        this.refresh();
      }
    });
    client.on('reconnect', () => {
      if (!active()) return;
      this.subscriptionGeneration += 1;
      this.connected = false;
      this.invalidate();
      this.state = 'reconnecting';
      this.message = '连接中断，正在重连；设备状态暂不可确认。';
      this.refresh();
    });
    client.on('offline', () => {
      if (!active()) return;
      this.subscriptionGeneration += 1;
      this.connected = false;
      this.invalidate();
      this.state = 'reconnecting';
      this.message = '连接离线，设备状态暂不可确认。';
      this.refresh();
    });
    client.on('close', () => {
      if (!active()) return;
      this.subscriptionGeneration += 1;
      this.connected = false;
      this.invalidate();
      if (this.state !== 'error') {
        this.state = 'disconnected';
        this.message = '连接已断开，设备状态暂不可确认。';
      }
      this.refresh();
    });
    client.on('error', () => {
      if (!active()) return;
      this.connected = false;
      this.invalidate();
      this.state = 'error';
      this.message = 'MQTT 连接发生错误，请检查地址、证书和授权。';
      this.refresh();
    });
  }

  private invalidate(): void {
    this.observations.clear();
    this.latestTimed.clear();
    this.conflicts.clear();
  }

  private receive(topic: string, bytes: Uint8Array): void {
    const payload = parsePayload(bytes);
    const matched = this.bindings.filter((binding) => matchesTopic(binding.topic, topic) &&
      (!binding.deviceIdPath || scalar(valueAt(payload, binding.deviceIdPath)) === binding.deviceId));
    if (!matched.length) return;
    const received = Date.now();
    const pending: Observation[] = [];
    let mappedBytes = 0;
    let fields = 0;
    for (const binding of matched) {
      const mapped = mapBinding(binding, payload);
      for (const value of [mapped.state, mapped.position, mapped.rotationQuaternion]) {
        if (value === undefined) continue;
        mappedBytes += new TextEncoder().encode(JSON.stringify(value)).byteLength;
        if (++fields > 1000 || mappedBytes > 4 * 1024 * 1024) throw new Error('单条消息映射出的设备观测过多或过大。');
      }
      pending.push({
        bindingId: binding.bindingId, deviceId: binding.deviceId, entityId: binding.entityId,
        receivedTimeUtcMs: received, eventTimeUtcMs: mapped.eventTimeUtcMs, coordinateSpace: binding.coordinateSpace,
        ...(mapped.state !== undefined ? { state: mapped.state } : {}),
        ...(mapped.position ? { position: mapped.position } : {}),
        ...(mapped.rotationQuaternion ? { rotationQuaternion: mapped.rotationQuaternion } : {})
      });
    }
    for (const item of pending) this.accept(item);
    if (this.connected) this.message = 'MQTT 已连接；设备来源尚未验证。';
    this.refresh();
  }

  private accept(item: Observation): void {
    const key = item.bindingId;
    const previous = this.latestTimed.get(key);
    const time = item.eventTimeUtcMs;
    const previousTime = previous?.eventTimeUtcMs;
    if (time !== null && time <= item.receivedTimeUtcMs) {
      if (previous && previousTime !== null && previousTime !== undefined) {
        if (time < previousTime) return;
        if (time === previousTime && JSON.stringify([item.state, item.position, item.rotationQuaternion, item.coordinateSpace]) !==
            JSON.stringify([previous.state, previous.position, previous.rotationQuaternion, previous.coordinateSpace])) {
          this.conflicts.add(key);
          return;
        }
        if (time > previousTime) this.conflicts.delete(key);
      }
      this.latestTimed.set(key, item);
    }
    this.observations.set(key, item);
  }

  refresh(): void {
    const now = Date.now();
    const bindings = new Map(this.bindings.map((binding) => [binding.bindingId, binding]));
    const devices: ViewerLiveDevice[] = [...this.observations.values()].map((observation) => {
      const ttl = bindings.get(observation.bindingId)?.ttlMs ?? null;
      const time = observation.eventTimeUtcMs;
      const current = this.connected && ttl !== null && time !== null && time <= observation.receivedTimeUtcMs && time <= now && now - time < ttl;
      return { observation, current, conflicting: this.conflicts.has(observation.bindingId) };
    });
    const byEntity = new Map<string, ViewerLiveDevice[]>();
    for (const device of devices) {
      if (!device.current) continue;
      const list = byEntity.get(device.observation.entityId) ?? [];
      list.push(device);
      byEntity.set(device.observation.entityId, list);
    }
    for (const device of devices) device.conflicting ||= (byEntity.get(device.observation.entityId)?.length ?? 0) > 1;
    let generatorError: string | null = null;
    if (this.canApply()) {
      for (const [entityId, baseline] of this.base) {
        const candidates = byEntity.get(entityId) ?? [];
        const observation = candidates.length === 1 && !candidates[0].conflicting ? candidates[0].observation : null;
        const ttl = observation ? bindings.get(observation.bindingId)?.ttlMs : null;
        const expiresAt = observation?.eventTimeUtcMs !== null && observation?.eventTimeUtcMs !== undefined && ttl
          ? observation.eventTimeUtcMs + ttl : null;
        this.scripts.update(entityId, observation ? {
          deviceId: observation.deviceId, sourceKind: 'unverified', eventTimeUtcMs: observation.eventTimeUtcMs,
          state: observation.state ?? null, position: observation.position ?? null,
          rotationQuaternion: observation.rotationQuaternion ?? null, coordinateSpace: observation.coordinateSpace
        } : null, expiresAt);
        const generator = this.generators.get(entityId);
        if (generator) {
          let snapshot: ReturnType<typeof parseGeneratorSnapshot> = [];
          if (observation?.coordinateSpace === 'scene-meters' && observation.state !== undefined) {
            try { snapshot = parseGeneratorSnapshot(generator.parameters, observation.state); }
            catch (failure) { generatorError = `${generator.name}：${failure instanceof Error ? failure.message : '快照无效'}`; }
          }
          const generation = this.generation;
          void this.runtime.setGeneratedModels(entityId, snapshot).catch((failure: unknown) => {
            if (this.generation === generation && this.canApply()) {
              this.onChange({ state: this.state, message: `${generator.name}：${failure instanceof Error ? failure.message : '模型生成失败'}`, devices, scripts: this.scripts.statuses() });
            }
          });
          continue;
        }
        this.runtime.setTransientTransform(entityId, observation?.coordinateSpace === 'scene-meters' ? {
          position: observation.position ?? baseline.position,
          rotationQuaternion: observation.rotationQuaternion ?? baseline.rotationQuaternion,
          scale: baseline.scale
        } : baseline);
      }
    }
    this.onChange({ state: this.state, message: generatorError ?? this.message, devices, scripts: this.scripts.statuses() });
  }

  async enableScript(entityId: string): Promise<void> {
    await this.scripts.enable(entityId);
    this.refresh();
  }

  disableScript(entityId: string): void { this.scripts.disable(entityId); }

  suspendScripts(): void {
    for (const script of this.scripts.statuses()) if (script.authorized || script.state === 'loading') this.scripts.disable(script.entityId);
  }

  private emit(): void { this.onChange({ state: this.state, message: this.message, devices: [], scripts: this.scripts.statuses() }); }

  disconnect(restore = true): void {
    this.generation += 1;
    this.subscriptionGeneration += 1;
    const client = this.client;
    this.client = null;
    this.connected = false;
    this.state = 'disconnected';
    this.message = '未连接实时设备。';
    this.invalidate();
    for (const script of this.scripts.statuses()) this.scripts.update(script.entityId, null, null);
    client?.end(true);
    if (restore && this.canApply()) for (const [entityId, transform] of this.base) {
      if (this.generators.has(entityId)) {
        void this.runtime.setGeneratedModels(entityId, []).catch((failure: unknown) => {
          this.onChange({ state: this.state, message: failure instanceof Error ? failure.message : '无法清除生成模型', devices: [], scripts: this.scripts.statuses() });
        });
      } else this.runtime.setTransientTransform(entityId, transform);
    }
    this.emit();
  }

  dispose(restore = true): void {
    this.disposed = true;
    window.clearInterval(this.timer);
    this.disconnect(restore);
    this.scripts.dispose();
  }
}
