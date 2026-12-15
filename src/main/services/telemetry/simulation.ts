import { createHash, randomUUID } from 'node:crypto';
import { IPC } from '../../../shared/channels';
import { ApplicationError } from '../../../shared/errors';
import { pathSegments } from '../../../shared/mqtt-fields';
import { ModelGeneratorParametersSchema, PatrolRouteParametersSchema, SceneDocumentSchema } from '../../../shared/schema';
import {
  createDefaultSimulationScenario,
  SimulationScenarioSchema,
  type AgvPathRule,
  type ConveyorFlowRule,
  type RackOccupancyRule,
  type ScannerGateRule,
  type ServerRackLoadRule,
  type SimulationActiveFault,
  type SimulationEntityDelta,
  type SimulationFaultTrigger,
  type SimulationPlaybackState,
  type SimulationRule,
  type SimulationRuntimeStatus,
  type SimulationScenario,
  type SimulationStepResult,
  type TankLevelRule
} from '../../../shared/simulation';
import type { DeviceBinding, DeviceObservation, HistoryEvent, JsonValue, Quat, SceneDocument, SceneEntity, Vec3 } from '../../../shared/types';
import type { MainServicesContext } from '../../context';
import { parseJson, readProjectFile } from '../../util/files';
import { rejectEmbeddedMqttCredentials, requireExplicitBindingTtl } from '../../util/scene-validation';
import type { HistoryService } from '../history/service';

interface CargoItemState {
  id: string;
  progressMeters: number;
}

interface RuleRuntimeState {
  distanceM: number;
  batteryPct: number;
  lastPosition: Vec3;
  lastQuaternion: Quat;
  cargoItems: CargoItemState[];
  spawnTimerMs: number;
  totalSpawned: number;
  nextCargoSeq: number;
  scannedCount: number;
  scanAccumulator: number;
  levelPct: number;
  occupiedSlots: number;
  turnoverAccumulator: number;
  rackDirection: 1 | -1;
  lastAlarmCode: string | null;
  lastAlarmSeverity: 'warning' | 'error';
  lastFaultHalted: boolean;
}

interface SimulationSession {
  projectId: string;
  sceneId: string;
  sessionId: string;
  generation: number;
  scenario: SimulationScenario;
  sceneSnapshot: SceneDocument;
  playback: SimulationPlaybackState;
  speed: number;
  simTimeMs: number;
  startedAtUtcMs: number | null;
  tickCount: number;
  lastWallEmitMs: number;
  timer: ReturnType<typeof setInterval> | null;
  activeFaults: Map<string, SimulationActiveFault>;
  autoTriggeredFaultIds: Set<string>;
  ruleStates: Map<string, RuleRuntimeState>;
  statusMessage?: string;
}

export interface ScenarioSimulationDeps {
  context: MainServicesContext;
  history: HistoryService;
  generation: (projectId: string) => number;
  assertCurrent: (projectId: string, expected: number) => void;
  serialized: <T>(operationKey: string, action: () => Promise<T>) => Promise<T>;
  projectCheck: (projectId: string, sceneId: string, requireScene?: boolean, expected?: number) => Promise<void>;
  stopLegacySimulator: (projectId: string, sceneId: string) => Promise<void>;
  isDisposed: () => boolean;
  isClosingProject: (projectId: string) => boolean;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalizeQuat(q: Quat): Quat {
  const len = Math.hypot(q[0], q[1], q[2], q[3]);
  if (!Number.isFinite(len) || len < 1e-12) return [0, 0, 0, 1];
  return [q[0] / len, q[1] / len, q[2] / len, q[3] / len];
}

function rotateVec3ByQuat(v: Vec3, q: Quat): Vec3 {
  const [qx, qy, qz, qw] = normalizeQuat(q);
  const vx = v[0];
  const vy = v[1];
  const vz = v[2];
  const uvx = qy * vz - qz * vy;
  const uvy = qz * vx - qx * vz;
  const uvz = qx * vy - qy * vx;
  const uuvx = qy * uvz - qz * uvy;
  const uuvy = qz * uvx - qx * uvz;
  const uuvz = qx * uvy - qy * uvx;
  return [
    vx + 2 * (qw * uvx + uuvx),
    vy + 2 * (qw * uvy + uuvy),
    vz + 2 * (qw * uvz + uuvz)
  ];
}

function transformLocalPoint(local: Vec3, transform: SceneEntity['transform']): Vec3 {
  const scaled: Vec3 = [
    local[0] * transform.scale[0],
    local[1] * transform.scale[1],
    local[2] * transform.scale[2]
  ];
  const rotated = rotateVec3ByQuat(scaled, transform.rotationQuaternion);
  return [
    transform.position[0] + rotated[0],
    transform.position[1] + rotated[1],
    transform.position[2] + rotated[2]
  ];
}

function headingQuaternionFromDelta(dx: number, _dy: number, dz: number, fallback: Quat): Quat {
  const horiz = Math.hypot(dx, dz);
  if (horiz < 1e-6) {
    return fallback;
  }
  const yaw = Math.atan2(dx, dz);
  return [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];
}

function normalizeDirection(raw: Vec3): Vec3 {
  const len = Math.hypot(raw[0], raw[1], raw[2]);
  if (!Number.isFinite(len) || len < 1e-6) return [1, 0, 0];
  return [raw[0] / len, raw[1] / len, raw[2] / len];
}

function setGeneratorPath(target: Record<string, JsonValue>, expression: string, value: JsonValue): void {
  const parts = pathSegments(expression);
  let current: Record<string, JsonValue> = target;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const part = parts[i];
    const existing = current[part];
    if (existing === undefined) {
      current[part] = {};
    } else if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
      throw new ApplicationError('SIMULATION_GENERATOR_PATH_CONFLICT', '模型生成器字段路径冲突。', expression);
    }
    current = current[part] as Record<string, JsonValue>;
  }
  current[parts[parts.length - 1]] = value;
}

function resolveAgvWaypoints(rule: AgvPathRule, entitiesById: Map<string, SceneEntity>): Vec3[] {
  if (rule.routeEntityId) {
    const routeEntity = entitiesById.get(rule.routeEntityId.toLowerCase());
    if (routeEntity?.kind === 'patrol-route') {
      const parsed = PatrolRouteParametersSchema.safeParse(routeEntity.parameters);
      if (parsed.success && parsed.data.waypoints.length >= 2) {
        return parsed.data.waypoints.map((wp) => transformLocalPoint(wp.position, routeEntity.transform));
      }
    }
  }
  if (rule.waypoints && rule.waypoints.length >= 2) {
    return rule.waypoints.map((wp) => [...wp] as Vec3);
  }
  const entity = entitiesById.get(rule.entityId.toLowerCase());
  const [cx, cy, cz] = entity?.transform.position ?? [0, 0, 0];
  const radius = 3;
  return [
    [cx - radius, cy, cz - radius],
    [cx + radius, cy, cz - radius],
    [cx + radius, cy, cz + radius],
    [cx - radius, cy, cz + radius]
  ];
}

function samplePolyline(waypoints: Vec3[], loop: boolean, distanceM: number, fallbackQuat: Quat): {
  position: Vec3;
  rotationQuaternion: Quat;
  waypointIndex: number;
  clampedDistanceM: number;
  atEnd: boolean;
} {
  if (waypoints.length < 2) {
    const pos = waypoints[0] ?? [0, 0, 0];
    return { position: [...pos] as Vec3, rotationQuaternion: fallbackQuat, waypointIndex: 0, clampedDistanceM: 0, atEnd: true };
  }
  const points = loop ? [...waypoints, waypoints[0]] : waypoints;
  const segments: { start: Vec3; end: Vec3; length: number; index: number }[] = [];
  let totalLength = 0;
  for (let i = 0; i < points.length - 1; i += 1) {
    const start = points[i];
    const end = points[i + 1];
    const length = Math.hypot(end[0] - start[0], end[1] - start[1], end[2] - start[2]);
    if (length > 1e-6) {
      segments.push({ start, end, length, index: i % waypoints.length });
      totalLength += length;
    }
  }
  if (segments.length === 0 || totalLength <= 1e-6) {
    return { position: [...waypoints[0]] as Vec3, rotationQuaternion: fallbackQuat, waypointIndex: 0, clampedDistanceM: 0, atEnd: true };
  }
  let targetDist = Math.max(0, distanceM);
  let atEnd = false;
  if (loop) {
    targetDist = targetDist % totalLength;
  } else if (targetDist >= totalLength) {
    targetDist = totalLength;
    atEnd = true;
  }
  let remaining = targetDist;
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (remaining <= seg.length || i === segments.length - 1) {
      const ratio = clamp(remaining / seg.length, 0, 1);
      const dx = seg.end[0] - seg.start[0];
      const dy = seg.end[1] - seg.start[1];
      const dz = seg.end[2] - seg.start[2];
      return {
        position: [
          seg.start[0] + dx * ratio,
          seg.start[1] + dy * ratio,
          seg.start[2] + dz * ratio
        ],
        rotationQuaternion: headingQuaternionFromDelta(dx, dy, dz, fallbackQuat),
        waypointIndex: seg.index,
        clampedDistanceM: targetDist,
        atEnd
      };
    }
    remaining -= seg.length;
  }
  const last = segments[segments.length - 1];
  return {
    position: [...last.end] as Vec3,
    rotationQuaternion: headingQuaternionFromDelta(last.end[0] - last.start[0], last.end[1] - last.start[1], last.end[2] - last.start[2], fallbackQuat),
    waypointIndex: last.index,
    clampedDistanceM: targetDist,
    atEnd: true
  };
}

function matchingFaults(rule: SimulationRule, activeFaults: Map<string, SimulationActiveFault>): SimulationActiveFault[] {
  const matched: SimulationActiveFault[] = [];
  const ruleKey = rule.ruleId.toLowerCase();
  const entityKey = rule.entityId.toLowerCase();
  for (const fault of activeFaults.values()) {
    if (fault.targetRuleId) {
      if (fault.targetRuleId.toLowerCase() === ruleKey) matched.push(fault);
      continue;
    }
    if (fault.targetEntityId) {
      if (fault.targetEntityId.toLowerCase() === entityKey) matched.push(fault);
      continue;
    }
    matched.push(fault);
  }
  return matched;
}

function primaryFaultAlarm(faults: SimulationActiveFault[]): SimulationEntityDelta['alarm'] | undefined {
  if (!faults.length) return undefined;
  const chosen = faults.find((fault) => fault.severity === 'error') ?? faults[0];
  return {
    active: true,
    severity: chosen.severity,
    code: chosen.code,
    message: chosen.message
  };
}

function makeInitialRuleState(rule: SimulationRule, entitiesById: Map<string, SceneEntity>): RuleRuntimeState {
  const entity = entitiesById.get(rule.entityId.toLowerCase());
  const initialPos: Vec3 = entity ? [...entity.transform.position] as Vec3 : [0, 0, 0];
  const initialQuat: Quat = entity ? normalizeQuat(entity.transform.rotationQuaternion) : [0, 0, 0, 1];
  return {
    distanceM: 0,
    batteryPct: 100,
    lastPosition: initialPos,
    lastQuaternion: initialQuat,
    cargoItems: [],
    spawnTimerMs: 0,
    totalSpawned: 0,
    nextCargoSeq: 0,
    scannedCount: 0,
    scanAccumulator: 0,
    levelPct: rule.kind === 'tank-level' ? rule.initialLevelPct : 0,
    occupiedSlots: rule.kind === 'rack-occupancy' ? rule.initialOccupiedSlots : 0,
    turnoverAccumulator: 0,
    rackDirection: 1,
    lastAlarmCode: null,
    lastAlarmSeverity: 'warning',
    lastFaultHalted: false
  };
}

function buildSourceId(sessionId: string, ruleId: string, entityId: string): string {
  return `simulation:${createHash('sha256').update(`${sessionId}\0${ruleId}\0${entityId}`).digest('hex')}`;
}

export class ScenarioSimulationService {
  private readonly sessions = new Map<string, SimulationSession>();
  private readonly lastWallEmitByKey = new Map<string, number>();

  constructor(private readonly deps: ScenarioSimulationDeps) {}

  private key(projectId: string, sceneId: string): string {
    return `${projectId}:${sceneId}`;
  }

  private buildStatus(session: SimulationSession): SimulationRuntimeStatus {
    const activeFaults = [...session.activeFaults.values()].map((fault) => ({ ...fault }));
    return {
      projectId: session.projectId,
      sceneId: session.sceneId,
      sessionId: session.sessionId,
      playback: session.playback,
      speed: session.speed,
      simTimeMs: Math.round(session.simTimeMs),
      startedAtUtcMs: session.startedAtUtcMs,
      tickCount: session.tickCount,
      autoRecord: session.scenario.autoRecord,
      recordingActive: this.deps.history.isRecording(session.projectId, session.sceneId),
      activeFaultIds: activeFaults.map((fault) => fault.faultId),
      activeFaults,
      ...(session.statusMessage ? { message: session.statusMessage } : {})
    };
  }

  private buildIdleStatus(projectId: string, sceneId: string, scenario?: SimulationScenario): SimulationRuntimeStatus {
    return {
      projectId,
      sceneId,
      sessionId: null,
      playback: 'idle',
      speed: scenario?.speed ?? 1,
      simTimeMs: 0,
      startedAtUtcMs: null,
      tickCount: 0,
      autoRecord: scenario?.autoRecord ?? false,
      recordingActive: this.deps.history.isRecording(projectId, sceneId),
      activeFaultIds: [],
      activeFaults: []
    };
  }

  private emitStatus(status: SimulationRuntimeStatus): void {
    if (this.deps.isDisposed() || this.deps.isClosingProject(status.projectId)) return;
    this.deps.context.emit(IPC.simulationStatus, status);
  }

  private async loadSceneSnapshot(projectId: string, sceneId: string, expectedGeneration: number): Promise<SceneDocument> {
    const session = await this.deps.context.requireProject(projectId);
    this.deps.assertCurrent(projectId, expectedGeneration);
    const summary = session.project.scenes.find((scene) => scene.sceneId === sceneId);
    if (!summary) throw new ApplicationError('SCENE_NOT_FOUND', '场景不属于当前项目。');
    const bytes = await readProjectFile(session.rootPath, summary.path);
    const raw = parseJson(bytes, `场景 ${summary.name}`);
    rejectEmbeddedMqttCredentials(raw);
    requireExplicitBindingTtl(raw);
    const parsed = SceneDocumentSchema.safeParse(raw);
    if (!parsed.success || parsed.data.projectId !== projectId || parsed.data.sceneId !== sceneId) {
      throw new ApplicationError('INVALID_SCENE', `场景 ${summary.name} 格式无效或不属于当前项目。`, parsed.success ? undefined : parsed.error.message);
    }
    return parsed.data;
  }

  private async nextWallNow(session: SimulationSession): Promise<number> {
    while (Date.now() <= session.lastWallEmitMs) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    return Date.now();
  }

  private clearSessionTimer(session: SimulationSession): void {
    if (session.timer) {
      clearInterval(session.timer);
      session.timer = null;
    }
  }

  private startSessionTimer(session: SimulationSession): void {
    this.clearSessionTimer(session);
    const sessionKey = this.key(session.projectId, session.sceneId);
    session.timer = setInterval(() => {
      if (
        this.deps.isDisposed() ||
        this.deps.isClosingProject(session.projectId) ||
        this.deps.generation(session.projectId) !== session.generation ||
        this.sessions.get(sessionKey) !== session ||
        session.playback !== 'running'
      ) {
        return;
      }
      const wallNow = Date.now();
      if (wallNow <= session.lastWallEmitMs) return;
      try {
        const result = this.executeStep(session, session.scenario.tickIntervalMs, false, wallNow);
        if (result.faultStateChanged) {
          this.emitStatus(result.status);
        }
      } catch (error) {
        this.clearSessionTimer(session);
        session.playback = 'error';
        session.statusMessage = error instanceof ApplicationError ? error.message : '仿真运行发生错误，已暂停。';
        this.emitStatus(this.buildStatus(session));
      }
    }, session.scenario.tickIntervalMs);
  }

  private resolveFaultTimeline(session: SimulationSession): boolean {
    let changed = false;
    for (const fault of session.scenario.faults) {
      if (!fault.enabled) continue;
      const faultKey = fault.faultId.toLowerCase();
      if (
        fault.autoTriggerAtSec !== undefined &&
        !session.autoTriggeredFaultIds.has(faultKey) &&
        session.simTimeMs >= fault.autoTriggerAtSec * 1000
      ) {
        session.autoTriggeredFaultIds.add(faultKey);
        if (!session.activeFaults.has(faultKey)) {
          session.activeFaults.set(faultKey, {
            faultId: fault.faultId,
            targetRuleId: fault.targetRuleId ?? null,
            targetEntityId: fault.targetEntityId ?? null,
            faultType: fault.faultType,
            severity: fault.severity,
            code: fault.code,
            message: fault.message,
            activatedAtSimMs: Math.round(session.simTimeMs)
          });
          changed = true;
        }
      }
    }
    for (const [faultKey, active] of session.activeFaults.entries()) {
      const normalizedKey = faultKey.toLowerCase();
      const def = session.scenario.faults.find((item) => item.faultId.toLowerCase() === normalizedKey);
      if (!def || !def.enabled) {
        session.activeFaults.delete(faultKey);
        changed = true;
        continue;
      }
      if (def.durationSec !== undefined && session.simTimeMs - active.activatedAtSimMs >= def.durationSec * 1000) {
        session.activeFaults.delete(faultKey);
        changed = true;
      }
    }
    return changed;
  }

  private stepRule(
    session: SimulationSession,
    rule: SimulationRule,
    dtSimMs: number,
    entitiesById: Map<string, SceneEntity>
  ): SimulationEntityDelta[] {
    const ruleKey = rule.ruleId.toLowerCase();
    let state = session.ruleStates.get(ruleKey);
    if (!state) {
      state = makeInitialRuleState(rule, entitiesById);
      session.ruleStates.set(ruleKey, state);
    }
    const dtSec = dtSimMs / 1000;
    const faults = matchingFaults(rule, session.activeFaults);
    const faultAlarm = primaryFaultAlarm(faults);
    const isOffline = faults.some((fault) => fault.faultType === 'offline');
    const isJammed = faults.some((fault) => fault.faultType === 'jam');
    const isOverload = faults.some((fault) => fault.faultType === 'overload');
    const isOverheat = faults.some((fault) => fault.faultType === 'overheat');
    const isSensorDrift = faults.some((fault) => fault.faultType === 'sensor-drift');
    const resolveAlarm = (candidate: SimulationEntityDelta['alarm'] | undefined): SimulationEntityDelta['alarm'] | undefined => {
      if (candidate?.active) {
        state!.lastAlarmCode = candidate.code;
        state!.lastAlarmSeverity = candidate.severity;
        return candidate;
      }
      if (state!.lastAlarmCode) {
        const cleared: SimulationEntityDelta['alarm'] = {
          active: false,
          severity: state!.lastAlarmSeverity,
          code: state!.lastAlarmCode,
          message: '告警已恢复'
        };
        state!.lastAlarmCode = null;
        return cleared;
      }
      return undefined;
    };

    if (rule.kind === 'agv-path') {
      const halted = isOffline || isJammed || isOverload || isOverheat;
      state.lastFaultHalted = halted;
      const effectiveSpeed = halted ? 0 : rule.speedMps;
      state.distanceM += effectiveSpeed * dtSec;
      const waypoints = resolveAgvWaypoints(rule, entitiesById);
      const sampled = samplePolyline(waypoints, rule.loop, state.distanceM, state.lastQuaternion);
      state.distanceM = sampled.clampedDistanceM;
      state.lastPosition = sampled.position;
      state.lastQuaternion = sampled.rotationQuaternion;
      const drain = rule.batteryDrainPerMeter ?? 0.05;
      state.batteryPct = clamp(state.batteryPct - effectiveSpeed * dtSec * drain, 0, 100);
      const statusText = isOffline
        ? 'offline'
        : halted
          ? 'fault'
          : state.batteryPct <= 0
            ? 'depleted'
            : sampled.atEnd && !rule.loop
              ? 'idle'
              : 'moving';
      const batteryAlarm: SimulationEntityDelta['alarm'] | undefined = !faultAlarm && state.batteryPct <= 15
        ? { active: true, severity: 'warning', code: 'AGV_LOW_BATTERY', message: `AGV 电量过低 (${state.batteryPct.toFixed(1)}%)` }
        : undefined;
      const alarm = resolveAlarm(faultAlarm ?? batteryAlarm);
      return [{
        entityId: rule.entityId,
        deviceId: rule.deviceId,
        position: sampled.position,
        rotationQuaternion: sampled.rotationQuaternion,
        state: {
          status: statusText,
          speedMps: Number(effectiveSpeed.toFixed(2)),
          distanceM: Number(state.distanceM.toFixed(2)),
          batteryPct: Number(state.batteryPct.toFixed(1)),
          waypointIndex: sampled.waypointIndex
        },
        ...(alarm ? { alarm } : {})
      }];
    }

    if (rule.kind === 'conveyor-flow') {
      const halted = isOffline || isJammed;
      state.lastFaultHalted = halted;
      const effectiveSpeed = halted ? 0 : isOverload ? rule.speedMps * 0.5 : rule.speedMps;
      const lengthMeters = rule.lengthMeters ?? 6;
      const conveyorEntity = entitiesById.get(rule.entityId.toLowerCase());
      const generatorEntity = rule.generatorEntityId ? entitiesById.get(rule.generatorEntityId.toLowerCase()) : undefined;
      const parsedGen = generatorEntity?.kind === 'model-generator'
        ? ModelGeneratorParametersSchema.safeParse(generatorEntity.parameters)
        : null;
      const effectiveMaxItems = parsedGen?.success
        ? Math.min(rule.maxItems, parsedGen.data.maxInstances)
        : rule.maxItems;

      if (!halted && dtSimMs > 0) {
        const advanceMeters = effectiveSpeed * dtSec;
        state.cargoItems = state.cargoItems
          .map((item) => ({ ...item, progressMeters: item.progressMeters + advanceMeters }))
          .filter((item) => item.progressMeters < lengthMeters);
        state.spawnTimerMs += dtSimMs;
        let spawns = 0;
        while (state.spawnTimerMs >= rule.spawnIntervalMs && spawns < effectiveMaxItems + 2) {
          state.spawnTimerMs -= rule.spawnIntervalMs;
          spawns += 1;
          if (state.cargoItems.length < effectiveMaxItems) {
            state.nextCargoSeq += 1;
            state.totalSpawned += 1;
            state.cargoItems.push({ id: `cargo-${state.nextCargoSeq}`, progressMeters: 0 });
          }
        }
        if (state.spawnTimerMs >= rule.spawnIntervalMs) {
          state.spawnTimerMs = state.spawnTimerMs % rule.spawnIntervalMs;
        }
      } else if (!halted && state.cargoItems.length === 0 && effectiveMaxItems > 0 && session.tickCount === 1) {
        state.nextCargoSeq += 1;
        state.totalSpawned += 1;
        state.cargoItems.push({ id: `cargo-${state.nextCargoSeq}`, progressMeters: 0 });
      }

      const alarm = resolveAlarm(faultAlarm);
      const conveyorStatus = isOffline ? 'offline' : halted ? 'jammed' : isOverload ? 'overload' : 'running';
      const deltas: SimulationEntityDelta[] = [{
        entityId: rule.entityId,
        deviceId: rule.deviceId,
        state: {
          status: conveyorStatus,
          speedMps: Number(effectiveSpeed.toFixed(2)),
          activeItems: state.cargoItems.length,
          maxItems: effectiveMaxItems,
          loadPct: Number(((state.cargoItems.length / Math.max(1, effectiveMaxItems)) * 100).toFixed(1)),
          totalSpawned: state.totalSpawned,
          lengthMeters
        },
        ...(alarm ? { alarm } : {})
      }];

      if (generatorEntity && parsedGen?.success) {
        const genConfig = parsedGen.data;
        const origin = conveyorEntity?.transform.position ?? generatorEntity.transform.position;
        const dir = normalizeDirection(
          rule.direction ?? rotateVec3ByQuat([1, 0, 0], conveyorEntity?.transform.rotationQuaternion ?? [0, 0, 0, 1])
        );
        const itemQuat = headingQuaternionFromDelta(dir[0], dir[1], dir[2], conveyorEntity?.transform.rotationQuaternion ?? [0, 0, 0, 1]);
        const snapshot: JsonValue[] = state.cargoItems.slice(0, genConfig.maxInstances).map((item) => {
          const offset = item.progressMeters - lengthMeters * 0.5;
          const itemPos: Vec3 = [
            Number((origin[0] + dir[0] * offset).toFixed(4)),
            Number((origin[1] + dir[1] * offset + 0.15).toFixed(4)),
            Number((origin[2] + dir[2] * offset).toFixed(4))
          ];
          const entry: Record<string, JsonValue> = {};
          setGeneratorPath(entry, genConfig.idPath, item.id);
          setGeneratorPath(entry, genConfig.positionPath, itemPos);
          if (genConfig.rotationPath) setGeneratorPath(entry, genConfig.rotationPath, itemQuat);
          if (genConfig.scalePath) setGeneratorPath(entry, genConfig.scalePath, [1, 1, 1]);
          return entry;
        });
        const genBinding = session.sceneSnapshot.mqtt.bindings.find(
          (binding) => binding.entityId.toLowerCase() === generatorEntity.entityId.toLowerCase()
        );
        deltas.push({
          entityId: generatorEntity.entityId,
          deviceId: genBinding?.deviceId ?? `${rule.deviceId}:generator`,
          state: snapshot
        });
      }
      return deltas;
    }

    if (rule.kind === 'scanner-gate') {
      let conveyorHalted = false;
      if (rule.conveyorRuleId) {
        const conveyorRuleKey = rule.conveyorRuleId.toLowerCase();
        const linkedRule = session.scenario.rules.find((item) => item.ruleId.toLowerCase() === conveyorRuleKey);
        const linkedState = linkedRule && linkedRule.ruleId.toLowerCase() !== ruleKey
          ? session.ruleStates.get(linkedRule.ruleId.toLowerCase())
          : undefined;
        if (!linkedRule || !linkedRule.enabled || linkedState?.lastFaultHalted) {
          conveyorHalted = true;
        }
      }
      const halted = isOffline || isJammed || conveyorHalted;
      const effectiveRate = halted ? 0 : rule.throughputPerMin;
      state.scanAccumulator += (effectiveRate / 60) * dtSec;
      const whole = Math.floor(state.scanAccumulator);
      if (whole > 0) {
        state.scanAccumulator -= whole;
        state.scannedCount += whole;
      }
      const rejectCount = Math.round(state.scannedCount * rule.rejectRate);
      const passCount = Math.max(0, state.scannedCount - rejectCount);
      const alarm = resolveAlarm(faultAlarm);
      return [{
        entityId: rule.entityId,
        deviceId: rule.deviceId,
        state: {
          status: isOffline ? 'offline' : halted ? 'paused' : 'scanning',
          throughputPerMin: Number(effectiveRate.toFixed(1)),
          scannedCount: state.scannedCount,
          passCount,
          rejectCount,
          rejectRate: rule.rejectRate
        },
        ...(alarm ? { alarm } : {})
      }];
    }

    if (rule.kind === 'tank-level') {
      const inflow = isOffline ? 0 : rule.inflowPctPerSec;
      const outflow = isOffline || isJammed ? 0 : rule.outflowPctPerSec;
      state.levelPct = clamp(state.levelPct + (inflow - outflow) * dtSec, 0, 100);
      const driftOffset = isSensorDrift ? Math.sin(session.simTimeMs / 2500) * 4.5 : 0;
      const reportedLevel = clamp(state.levelPct + driftOffset, 0, 100);
      let thresholdAlarm: SimulationEntityDelta['alarm'] | undefined;
      if (!faultAlarm) {
        if (rule.highAlarmPct !== undefined && reportedLevel >= rule.highAlarmPct) {
          thresholdAlarm = { active: true, severity: 'error', code: 'TANK_HIGH_LEVEL', message: `储罐液位过高 (${reportedLevel.toFixed(1)}%)` };
        } else if (rule.lowAlarmPct !== undefined && reportedLevel <= rule.lowAlarmPct) {
          thresholdAlarm = { active: true, severity: 'warning', code: 'TANK_LOW_LEVEL', message: `储罐液位过低 (${reportedLevel.toFixed(1)}%)` };
        }
      }
      const alarm = resolveAlarm(faultAlarm ?? thresholdAlarm);
      return [{
        entityId: rule.entityId,
        deviceId: rule.deviceId,
        state: {
          status: isOffline ? 'offline' : alarm?.active ? 'alarm' : isJammed ? 'blocked' : 'normal',
          levelPct: Number(reportedLevel.toFixed(2)),
          inflowPctPerSec: Number(inflow.toFixed(2)),
          outflowPctPerSec: Number(outflow.toFixed(2))
        },
        ...(alarm ? { alarm } : {})
      }];
    }

    if (rule.kind === 'rack-occupancy') {
      const halted = isOffline || isJammed;
      if (!halted && rule.turnoverPerMin > 0 && dtSec > 0) {
        state.turnoverAccumulator += (rule.turnoverPerMin / 60) * dtSec;
        const steps = Math.floor(state.turnoverAccumulator);
        if (steps > 0) {
          state.turnoverAccumulator -= steps;
          const minSlots = rule.totalSlots <= 4 ? 0 : Math.floor(rule.totalSlots * 0.15);
          for (let i = 0; i < Math.min(steps, rule.totalSlots * 2 + 4); i += 1) {
            if (state.occupiedSlots >= rule.totalSlots) state.rackDirection = -1;
            else if (state.occupiedSlots <= minSlots) state.rackDirection = 1;
            state.occupiedSlots = clamp(state.occupiedSlots + state.rackDirection, 0, rule.totalSlots);
          }
        }
      }
      const occupancyPct = Number(((state.occupiedSlots / rule.totalSlots) * 100).toFixed(2));
      const thresholdAlarm: SimulationEntityDelta['alarm'] | undefined = !faultAlarm &&
        rule.highOccupancyAlarmPct !== undefined && occupancyPct >= rule.highOccupancyAlarmPct
        ? { active: true, severity: 'warning', code: 'RACK_HIGH_OCCUPANCY', message: `货架占用率过高 (${occupancyPct.toFixed(1)}%)` }
        : undefined;
      const alarm = resolveAlarm(faultAlarm ?? thresholdAlarm);
      return [{
        entityId: rule.entityId,
        deviceId: rule.deviceId,
        state: {
          status: isOffline ? 'offline' : faultAlarm ? 'fault' : state.occupiedSlots >= rule.totalSlots ? 'full' : 'active',
          totalSlots: rule.totalSlots,
          occupiedSlots: state.occupiedSlots,
          freeSlots: rule.totalSlots - state.occupiedSlots,
          occupancyPct
        },
        ...(alarm ? { alarm } : {})
      }];
    }

    // server-rack-load
    const loadWave = Math.sin(session.simTimeMs / 4000) * 8 + Math.cos(session.simTimeMs / 9000) * 4;
    const cpuPct = isOffline
      ? 0
      : isOverload
        ? clamp(Math.max(92, rule.baseCpuPct + 35), 0, 100)
        : clamp(rule.baseCpuPct + loadWave, 0, 100);
    const tempC = isOffline
      ? Math.max(20, rule.baseTempC - 5)
      : isOverheat
        ? Math.max(rule.baseTempC + 25, (rule.thermalAlarmC ?? 75) + 8)
        : rule.baseTempC + (cpuPct - rule.baseCpuPct) * 0.35;
    const powerKw = isOffline ? 0 : Number((rule.powerKw * (0.6 + 0.4 * (cpuPct / 100))).toFixed(2));
    const thermalAlarm: SimulationEntityDelta['alarm'] | undefined = !faultAlarm &&
      rule.thermalAlarmC !== undefined && tempC >= rule.thermalAlarmC
      ? { active: true, severity: 'error', code: 'SERVER_THERMAL_ALARM', message: `机柜温度过高 (${tempC.toFixed(1)}°C)` }
      : undefined;
    const alarm = resolveAlarm(faultAlarm ?? thermalAlarm);
    const doorOpenDeg = alarm?.active && rule.doorOpenOnAlarm ? 90 : 0;
    return [{
      entityId: rule.entityId,
      deviceId: rule.deviceId,
      state: {
        status: isOffline ? 'offline' : alarm?.active ? 'alarm' : 'normal',
        cpuPct: Number(cpuPct.toFixed(1)),
        temperatureC: Number(tempC.toFixed(1)),
        powerKw,
        doorOpenDeg
      },
      ...(alarm ? { alarm } : {})
    }];
  }

  private emitDeltas(
    session: SimulationSession,
    ruleKindByRuleId: Map<string, SimulationRule['kind']>,
    deltaEntries: { ruleId: string; delta: SimulationEntityDelta }[],
    wallNow: number
  ): void {
    const bindings = session.sceneSnapshot.mqtt.bindings;
    const historyEvents: HistoryEvent[] = [];
    const emittedEventKeys = new Set<string>();
    const matchBinding = (delta: SimulationEntityDelta): DeviceBinding | undefined => {
      const entityKey = delta.entityId.toLowerCase();
      return bindings.find((item) => item.entityId.toLowerCase() === entityKey && item.deviceId === delta.deviceId) ??
        bindings.find((item) => item.entityId.toLowerCase() === entityKey);
    };

    for (const { ruleId, delta } of deltaEntries) {
      const binding = matchBinding(delta);
      const sourceId = buildSourceId(session.sessionId, ruleId, delta.entityId);
      const ruleKind = ruleKindByRuleId.get(ruleId.toLowerCase()) ?? 'custom';
      const topic = binding?.topic ?? `simulation/scenario/${ruleKind}/${delta.deviceId}`;
      const observation: DeviceObservation = {
        projectId: session.projectId,
        sceneId: session.sceneId,
        sessionId: session.sessionId,
        bindingId: binding?.bindingId ?? ruleId,
        deviceId: delta.deviceId,
        entityId: delta.entityId,
        sourceId,
        sourceKind: 'simulation',
        topic,
        receivedTimeUtcMs: wallNow,
        eventTimeUtcMs: wallNow,
        coordinateSpace: 'scene-meters',
        ...(delta.state !== undefined ? { state: delta.state } : {}),
        ...(delta.position !== undefined ? { position: delta.position } : {}),
        ...(delta.rotationQuaternion !== undefined ? { rotationQuaternion: delta.rotationQuaternion } : {})
      };
      this.deps.context.emit(IPC.mqttObservation, observation);

      const pushHistory = (kind: 'state' | 'position' | 'rotation' | 'alarm', payload: JsonValue): void => {
        const dedupKey = `${delta.deviceId}\0${kind}`;
        if (emittedEventKeys.has(dedupKey)) return;
        emittedEventKeys.add(dedupKey);
        historyEvents.push({
          eventId: randomUUID(),
          projectId: session.projectId,
          sceneId: session.sceneId,
          sceneVersionId: null,
          sourceId,
          sourceKind: 'simulation',
          sourceEventId: `${session.sessionId}:${session.tickCount}:${ruleId}:${delta.entityId}:${kind}`,
          sourceSequence: String(session.tickCount),
          deviceId: delta.deviceId,
          entityId: delta.entityId,
          eventTimeUtcMs: wallNow,
          receivedTimeUtcMs: wallNow,
          timeBasis: 'source',
          kind,
          payload,
          quality: 'recorded'
        });
      };

      if (delta.state !== undefined) pushHistory('state', { value: delta.state });
      if (delta.position !== undefined) pushHistory('position', { value: delta.position, coordinateSpace: 'scene-meters' });
      if (delta.rotationQuaternion !== undefined) pushHistory('rotation', { value: delta.rotationQuaternion, coordinateSpace: 'scene-meters' });
      if (delta.alarm !== undefined) pushHistory('alarm', delta.alarm);
    }

    if (historyEvents.length) {
      this.deps.history.appendSimulation(session.projectId, session.sceneId, historyEvents);
    }
  }

  private executeStep(
    session: SimulationSession,
    rawDeltaMs: number,
    isManualStep: boolean,
    wallNow: number
  ): SimulationStepResult & { faultStateChanged: boolean } {
    const dtSimMs = isManualStep ? rawDeltaMs : rawDeltaMs * session.scenario.speed;
    session.simTimeMs += dtSimMs;
    session.tickCount += 1;
    session.lastWallEmitMs = wallNow;
    this.lastWallEmitByKey.set(this.key(session.projectId, session.sceneId), wallNow);
    const faultStateChanged = this.resolveFaultTimeline(session);
    const entitiesById = new Map(session.sceneSnapshot.entities.map((entity) => [entity.entityId.toLowerCase(), entity]));
    const ruleKindByRuleId = new Map<string, SimulationRule['kind']>();
    const deltaEntries: { ruleId: string; delta: SimulationEntityDelta }[] = [];
    const orderedRules = [
      ...session.scenario.rules.filter((rule) => rule.kind !== 'scanner-gate'),
      ...session.scenario.rules.filter((rule) => rule.kind === 'scanner-gate')
    ];
    for (const rule of orderedRules) {
      if (!rule.enabled) continue;
      ruleKindByRuleId.set(rule.ruleId.toLowerCase(), rule.kind);
      const deltas = this.stepRule(session, rule, dtSimMs, entitiesById);
      for (const delta of deltas) deltaEntries.push({ ruleId: rule.ruleId, delta });
    }
    this.emitDeltas(session, ruleKindByRuleId, deltaEntries, wallNow);
    const status = this.buildStatus(session);
    const simTimeUtcMs = (session.startedAtUtcMs ?? wallNow) + Math.round(session.simTimeMs);
    return {
      status,
      simTimeUtcMs,
      deltas: deltaEntries.map((entry) => entry.delta),
      faultStateChanged
    };
  }

  private async tryAutoRecord(projectId: string, scene: SceneDocument, scenario: SimulationScenario): Promise<string | undefined> {
    if (!scenario.autoRecord || this.deps.history.isRecording(projectId, scene.sceneId)) return undefined;
    try {
      await this.deps.history.ensureRecordingForSimulation(projectId, scene);
      return undefined;
    } catch (error) {
      return `自动录制未启动：${error instanceof Error ? error.message : String(error)}`;
    }
  }

  async start(projectId: string, sceneId: string, rawScenario: SimulationScenario): Promise<SimulationRuntimeStatus> {
    const reqGen = this.deps.generation(projectId);
    const scenario = SimulationScenarioSchema.parse(rawScenario);
    await this.deps.projectCheck(projectId, sceneId, true, reqGen);
    const sessionKey = this.key(projectId, sceneId);
    return this.deps.serialized(`sim-mode:${sessionKey}`, async () => {
      await this.deps.projectCheck(projectId, sceneId, true, reqGen);
      await this.deps.stopLegacySimulator(projectId, sceneId);
      const scene = await this.loadSceneSnapshot(projectId, sceneId, reqGen);
      const previous = this.sessions.get(sessionKey);
      if (previous) this.clearSessionTimer(previous);
      const warning = await this.tryAutoRecord(projectId, scene, scenario);
      this.deps.assertCurrent(projectId, reqGen);
      const startedAtUtcMs = Date.now();
      const session: SimulationSession = {
        projectId,
        sceneId,
        sessionId: randomUUID(),
        generation: reqGen,
        scenario: structuredClone(scenario),
        sceneSnapshot: scene,
        playback: 'running',
        speed: scenario.speed,
        simTimeMs: 0,
        startedAtUtcMs,
        tickCount: 0,
        lastWallEmitMs: Math.max(previous?.lastWallEmitMs ?? 0, this.lastWallEmitByKey.get(sessionKey) ?? 0),
        timer: null,
        activeFaults: new Map(),
        autoTriggeredFaultIds: new Set(),
        ruleStates: new Map(),
        ...(warning ? { statusMessage: warning } : {})
      };
      this.sessions.set(sessionKey, session);
      const wallNow = await this.nextWallNow(session);
      if (this.deps.isDisposed() || this.deps.isClosingProject(projectId) || this.deps.generation(projectId) !== reqGen) {
        if (this.sessions.get(sessionKey) === session) this.sessions.delete(sessionKey);
        this.deps.assertCurrent(projectId, reqGen);
      }
      this.executeStep(session, 0, false, wallNow);
      this.startSessionTimer(session);
      const current = this.buildStatus(session);
      this.emitStatus(current);
      return current;
    });
  }

  async pause(projectId: string, sceneId: string): Promise<SimulationRuntimeStatus> {
    const reqGen = this.deps.generation(projectId);
    await this.deps.projectCheck(projectId, sceneId, false, reqGen);
    const sessionKey = this.key(projectId, sceneId);
    return this.deps.serialized(`sim-mode:${sessionKey}`, async () => {
      this.deps.assertCurrent(projectId, reqGen);
      const session = this.sessions.get(sessionKey);
      if (!session || session.playback === 'idle') throw new ApplicationError('SIMULATION_NOT_ACTIVE', '当前场景没有运行中的仿真会话。');
      this.clearSessionTimer(session);
      if (session.playback === 'running') session.playback = 'paused';
      const current = this.buildStatus(session);
      this.emitStatus(current);
      return current;
    });
  }

  async resume(projectId: string, sceneId: string): Promise<SimulationRuntimeStatus> {
    const reqGen = this.deps.generation(projectId);
    await this.deps.projectCheck(projectId, sceneId, true, reqGen);
    const sessionKey = this.key(projectId, sceneId);
    return this.deps.serialized(`sim-mode:${sessionKey}`, async () => {
      await this.deps.projectCheck(projectId, sceneId, true, reqGen);
      await this.deps.stopLegacySimulator(projectId, sceneId);
      const session = this.sessions.get(sessionKey);
      if (!session || session.playback === 'idle') throw new ApplicationError('SIMULATION_NOT_ACTIVE', '当前场景没有可恢复的仿真会话。');
      if (session.playback !== 'running') {
        session.playback = 'running';
        this.startSessionTimer(session);
      }
      const current = this.buildStatus(session);
      this.emitStatus(current);
      return current;
    });
  }

  async step(projectId: string, sceneId: string, deltaSimMs?: number): Promise<SimulationStepResult> {
    const reqGen = this.deps.generation(projectId);
    await this.deps.projectCheck(projectId, sceneId, true, reqGen);
    const sessionKey = this.key(projectId, sceneId);
    return this.deps.serialized(`sim-mode:${sessionKey}`, async () => {
      await this.deps.projectCheck(projectId, sceneId, true, reqGen);
      await this.deps.stopLegacySimulator(projectId, sceneId);
      let session = this.sessions.get(sessionKey);
      let isNewSession = false;
      if (!session || session.playback === 'idle') {
        if (session) this.clearSessionTimer(session);
        const scene = await this.loadSceneSnapshot(projectId, sceneId, reqGen);
        const scenario = structuredClone(scene.simulation ?? createDefaultSimulationScenario());
        const warning = await this.tryAutoRecord(projectId, scene, scenario);
        this.deps.assertCurrent(projectId, reqGen);
        session = {
          projectId,
          sceneId,
          sessionId: randomUUID(),
          generation: reqGen,
          scenario,
          sceneSnapshot: scene,
          playback: 'paused',
          speed: scenario.speed,
          simTimeMs: 0,
          startedAtUtcMs: null,
          tickCount: 0,
          lastWallEmitMs: Math.max(session?.lastWallEmitMs ?? 0, this.lastWallEmitByKey.get(sessionKey) ?? 0),
          timer: null,
          activeFaults: new Map(),
          autoTriggeredFaultIds: new Set(),
          ruleStates: new Map(),
          ...(warning ? { statusMessage: warning } : {})
        };
        this.sessions.set(sessionKey, session);
        isNewSession = true;
      }
      const wallNow = await this.nextWallNow(session);
      if (this.deps.isDisposed() || this.deps.isClosingProject(projectId) || this.deps.generation(projectId) !== reqGen) {
        if (isNewSession && this.sessions.get(sessionKey) === session) this.sessions.delete(sessionKey);
        this.deps.assertCurrent(projectId, reqGen);
      }
      if (isNewSession || session.startedAtUtcMs === null) {
        session.startedAtUtcMs = wallNow;
      }
      const dt = deltaSimMs ?? session.scenario.tickIntervalMs;
      const result = this.executeStep(session, dt, true, wallNow);
      this.emitStatus(result.status);
      return {
        status: result.status,
        simTimeUtcMs: result.simTimeUtcMs,
        deltas: result.deltas
      };
    });
  }

  async reset(projectId: string, sceneId: string): Promise<SimulationRuntimeStatus> {
    const reqGen = this.deps.generation(projectId);
    await this.deps.projectCheck(projectId, sceneId, false, reqGen);
    const sessionKey = this.key(projectId, sceneId);
    return this.deps.serialized(`sim-mode:${sessionKey}`, async () => {
      this.deps.assertCurrent(projectId, reqGen);
      const session = this.sessions.get(sessionKey);
      if (!session) {
        const idle = this.buildIdleStatus(projectId, sceneId);
        this.emitStatus(idle);
        return idle;
      }
      this.clearSessionTimer(session);
      const entitiesById = new Map(session.sceneSnapshot.entities.map((entity) => [entity.entityId.toLowerCase(), entity]));
      const wallNow = await this.nextWallNow(session);
      this.deps.assertCurrent(projectId, reqGen);
      session.tickCount += 1;
      session.lastWallEmitMs = wallNow;
      this.lastWallEmitByKey.set(sessionKey, wallNow);
      const ruleKindByRuleId = new Map<string, SimulationRule['kind']>();
      const baselineDeltas: { ruleId: string; delta: SimulationEntityDelta }[] = [];
      for (const rule of session.scenario.rules) {
        if (!rule.enabled) continue;
        ruleKindByRuleId.set(rule.ruleId.toLowerCase(), rule.kind);
        const entity = entitiesById.get(rule.entityId.toLowerCase());
        const prevState = session.ruleStates.get(rule.ruleId.toLowerCase());
        const clearedAlarm: SimulationEntityDelta['alarm'] | undefined = prevState?.lastAlarmCode
          ? { active: false, severity: prevState.lastAlarmSeverity, code: prevState.lastAlarmCode, message: '仿真已重置，告警已清除' }
          : undefined;
        baselineDeltas.push({
          ruleId: rule.ruleId,
          delta: {
            entityId: rule.entityId,
            deviceId: rule.deviceId,
            ...(rule.kind === 'agv-path' && entity ? {
              position: [...entity.transform.position] as Vec3,
              rotationQuaternion: normalizeQuat(entity.transform.rotationQuaternion)
            } : {}),
            state: { status: 'idle' },
            ...(clearedAlarm ? { alarm: clearedAlarm } : {})
          }
        });
        if (rule.kind === 'conveyor-flow' && rule.generatorEntityId) {
          const genEntity = entitiesById.get(rule.generatorEntityId.toLowerCase());
          if (genEntity?.kind === 'model-generator') {
            const genBinding = session.sceneSnapshot.mqtt.bindings.find(
              (item) => item.entityId.toLowerCase() === genEntity.entityId.toLowerCase()
            );
            baselineDeltas.push({
              ruleId: rule.ruleId,
              delta: {
                entityId: genEntity.entityId,
                deviceId: genBinding?.deviceId ?? `${rule.deviceId}:generator`,
                state: []
              }
            });
          }
        }
      }
      if (baselineDeltas.length) {
        this.emitDeltas(session, ruleKindByRuleId, baselineDeltas, wallNow);
      }
      session.playback = 'idle';
      session.simTimeMs = 0;
      session.tickCount = 0;
      session.startedAtUtcMs = null;
      session.activeFaults.clear();
      session.autoTriggeredFaultIds.clear();
      session.ruleStates.clear();
      session.statusMessage = undefined;
      if (this.sessions.get(sessionKey) === session) {
        this.sessions.delete(sessionKey);
      }
      const status = this.buildStatus(session);
      this.emitStatus(status);
      return status;
    });
  }

  async setSpeed(projectId: string, sceneId: string, speed: number): Promise<SimulationRuntimeStatus> {
    const reqGen = this.deps.generation(projectId);
    if (!Number.isFinite(speed) || speed < 0.1 || speed > 100) {
      throw new ApplicationError('INVALID_ARGUMENT', '仿真倍速必须在 0.1 到 100 之间。');
    }
    await this.deps.projectCheck(projectId, sceneId, false, reqGen);
    const sessionKey = this.key(projectId, sceneId);
    return this.deps.serialized(`sim-mode:${sessionKey}`, async () => {
      this.deps.assertCurrent(projectId, reqGen);
      const session = this.sessions.get(sessionKey);
      if (!session || session.playback === 'idle') throw new ApplicationError('SIMULATION_NOT_ACTIVE', '当前场景尚未启动仿真会话。');
      session.scenario = { ...session.scenario, speed };
      session.speed = speed;
      const status = this.buildStatus(session);
      this.emitStatus(status);
      return status;
    });
  }

  async triggerFault(projectId: string, sceneId: string, faultId: string, active: boolean): Promise<SimulationRuntimeStatus> {
    const reqGen = this.deps.generation(projectId);
    await this.deps.projectCheck(projectId, sceneId, false, reqGen);
    const sessionKey = this.key(projectId, sceneId);
    return this.deps.serialized(`sim-mode:${sessionKey}`, async () => {
      this.deps.assertCurrent(projectId, reqGen);
      const session = this.sessions.get(sessionKey);
      if (!session || session.playback === 'idle') throw new ApplicationError('SIMULATION_NOT_ACTIVE', '当前场景尚未启动仿真会话。');
      const fault = session.scenario.faults.find((item) => item.faultId.toLowerCase() === faultId.toLowerCase());
      if (!fault) throw new ApplicationError('SIMULATION_FAULT_NOT_FOUND', '未找到指定的仿真故障触发器。', faultId);
      const faultKey = fault.faultId.toLowerCase();
      if (active && !fault.enabled) {
        throw new ApplicationError('SIMULATION_FAULT_DISABLED', '该故障触发器当前未启用，无法手动激活。', faultId);
      }
      const wallNow = await this.nextWallNow(session);
      this.deps.assertCurrent(projectId, reqGen);
      if (active) {
        session.activeFaults.set(faultKey, {
          faultId: fault.faultId,
          targetRuleId: fault.targetRuleId ?? null,
          targetEntityId: fault.targetEntityId ?? null,
          faultType: fault.faultType,
          severity: fault.severity,
          code: fault.code,
          message: fault.message,
          activatedAtSimMs: Math.round(session.simTimeMs)
        });
      } else {
        session.activeFaults.delete(faultKey);
      }
      const result = this.executeStep(session, 0, true, wallNow);
      this.emitStatus(result.status);
      return result.status;
    });
  }

  async updateScenario(projectId: string, sceneId: string, rawScenario: SimulationScenario): Promise<SimulationRuntimeStatus> {
    const reqGen = this.deps.generation(projectId);
    const scenario = SimulationScenarioSchema.parse(rawScenario);
    await this.deps.projectCheck(projectId, sceneId, true, reqGen);
    const sessionKey = this.key(projectId, sceneId);
    return this.deps.serialized(`sim-mode:${sessionKey}`, async () => {
      await this.deps.projectCheck(projectId, sceneId, true, reqGen);
      const session = this.sessions.get(sessionKey);
      if (!session) {
        return this.buildIdleStatus(projectId, sceneId, scenario);
      }
      const sceneSnapshot = await this.loadSceneSnapshot(projectId, sceneId, reqGen);
      this.deps.assertCurrent(projectId, reqGen);
      let warning: string | undefined;
      if (session.playback === 'running') {
        warning = await this.tryAutoRecord(projectId, sceneSnapshot, scenario);
        this.deps.assertCurrent(projectId, reqGen);
      }
      const prevTickInterval = session.scenario.tickIntervalMs;
      session.sceneSnapshot = sceneSnapshot;
      session.scenario = structuredClone(scenario);
      session.speed = scenario.speed;
      const validRuleIds = new Set(scenario.rules.filter((rule) => rule.enabled).map((rule) => rule.ruleId.toLowerCase()));
      for (const ruleKey of session.ruleStates.keys()) {
        if (!validRuleIds.has(ruleKey.toLowerCase())) session.ruleStates.delete(ruleKey);
      }
      const validFaults = new Map(scenario.faults.filter((fault) => fault.enabled).map((fault) => [fault.faultId.toLowerCase(), fault]));
      for (const [faultKey, active] of session.activeFaults.entries()) {
        const nextFault = validFaults.get(faultKey.toLowerCase());
        if (!nextFault) {
          session.activeFaults.delete(faultKey);
        } else {
          session.activeFaults.set(faultKey, {
            ...active,
            faultId: nextFault.faultId,
            targetRuleId: nextFault.targetRuleId ?? null,
            targetEntityId: nextFault.targetEntityId ?? null,
            faultType: nextFault.faultType,
            severity: nextFault.severity,
            code: nextFault.code,
            message: nextFault.message
          });
        }
      }
      if (session.playback === 'running') {
        session.statusMessage = warning;
        if (prevTickInterval !== scenario.tickIntervalMs) {
          this.startSessionTimer(session);
        }
      }
      const status = this.buildStatus(session);
      this.emitStatus(status);
      return status;
    });
  }

  async getState(projectId: string, sceneId: string): Promise<SimulationRuntimeStatus> {
    const reqGen = this.deps.generation(projectId);
    await this.deps.projectCheck(projectId, sceneId, false, reqGen);
    const session = this.sessions.get(this.key(projectId, sceneId));
    return session ? this.buildStatus(session) : this.buildIdleStatus(projectId, sceneId);
  }

  async stopForLegacySimulator(projectId: string, sceneId: string): Promise<void> {
    const sessionKey = this.key(projectId, sceneId);
    const session = this.sessions.get(sessionKey);
    if (!session) return;
    this.clearSessionTimer(session);
    this.sessions.delete(sessionKey);
    if (session.playback !== 'idle') {
      session.playback = 'idle';
      this.emitStatus(this.buildStatus(session));
    }
  }

  closeProject(projectId: string): void {
    for (const [sessionKey, session] of this.sessions.entries()) {
      if (session.projectId === projectId) {
        this.clearSessionTimer(session);
        this.sessions.delete(sessionKey);
      }
    }
    const prefix = `${projectId}:`;
    for (const sessionKey of this.lastWallEmitByKey.keys()) {
      if (sessionKey.startsWith(prefix)) this.lastWallEmitByKey.delete(sessionKey);
    }
  }

  dispose(): void {
    for (const session of this.sessions.values()) {
      this.clearSessionTimer(session);
    }
    this.sessions.clear();
    this.lastWallEmitByKey.clear();
  }
}
