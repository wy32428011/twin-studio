import type { ReplayDataset } from '@shared/replay';
import type {
  DeviceBinding,
  DeviceObservation,
  HistoryEvent,
  HistoryPage,
  Id,
  JsonValue,
  ProjectAsset,
  SceneDocument,
  SceneVersionRecord,
  SimulationRuntimeStatus,
  SimulationStepResult
} from '@shared/types';

export const DEFAULT_RING_BUFFER_MAX_EVENTS = 10_000;

export interface RingBufferStats {
  count: number;
  startUtcMs: number | null;
  endUtcMsExclusive: number | null;
}

const ringBufferDatasetRegistry = new WeakSet<ReplayDataset>();

export function isRingBufferDataset(dataset: ReplayDataset | null | undefined): boolean {
  return Boolean(dataset && ringBufferDatasetRegistry.has(dataset));
}

function sanitizeSceneForSimulationVersion(
  scene: SceneDocument
): SceneDocument {
  const cloned = structuredClone(scene);
  cloned.mqtt.enabled = false;
  cloned.mqtt.username = '';
  cloned.mqtt.credentialRef = null;
  cloned.mqtt.simulator = {
    ...cloned.mqtt.simulator,
    enabled: false
  };
  if (cloned.simulation) {
    cloned.simulation = {
      ...cloned.simulation,
      enabled: false
    };
  }

  const fallbackTtlMs = Math.max((scene.simulation?.tickIntervalMs ?? 250) * 4, 5000);
  const ensureBinding = (entityId: Id, deviceId: string, topic: string) => {
    const entityKey = entityId.toLowerCase();
    const matches = cloned.mqtt.bindings.filter(
      (item) => item.entityId.toLowerCase() === entityKey && item.deviceId === deviceId
    );
    if (matches.length === 1) {
      const existing = matches[0];
      if (existing.ttlMs === null || existing.ttlMs <= 0) {
        existing.ttlMs = fallbackTtlMs;
      }
      if (existing.coordinateSpace !== 'scene-meters') {
        existing.coordinateSpace = 'scene-meters';
      }
      return;
    }
    if (matches.length === 0) {
      const synthetic: DeviceBinding = {
        bindingId: crypto.randomUUID(),
        deviceId,
        entityId,
        topic,
        deviceIdPath: 'deviceId',
        statePath: 'state',
        positionPath: 'position',
        rotationPath: 'rotationQuaternion',
        coordinateSpace: 'scene-meters',
        ttlMs: fallbackTtlMs,
        timestampPath: 'eventTimeUtcMs',
        timestampFormat: 'unix-ms',
        eventIdPath: 'eventId',
        sequencePath: 'sequence'
      };
      cloned.mqtt.bindings.push(synthetic);
    }
  };

  for (const rule of scene.simulation?.rules ?? []) {
    if (!rule.enabled) continue;
    ensureBinding(rule.entityId, rule.deviceId, `simulation/scenario/${rule.kind}/${rule.deviceId}`);
    if (rule.kind === 'conveyor-flow' && rule.generatorEntityId) {
      const genBinding = cloned.mqtt.bindings.find(
        (item) => item.entityId.toLowerCase() === rule.generatorEntityId!.toLowerCase()
      );
      ensureBinding(
        rule.generatorEntityId,
        genBinding?.deviceId ?? `${rule.deviceId}:generator`,
        genBinding?.topic ?? `simulation/scenario/conveyor-generator/${rule.deviceId}`
      );
    }
  }

  if (scene.mqtt.simulator.enabled && scene.mqtt.simulator.deviceId) {
    for (const binding of cloned.mqtt.bindings) {
      if (binding.deviceId === scene.mqtt.simulator.deviceId && (binding.ttlMs === null || binding.ttlMs <= 0)) {
        binding.ttlMs = Math.max(scene.mqtt.simulator.intervalMs * 4, 5000);
      }
    }
  }

  return cloned;
}

function isAlarmStateObject(state: JsonValue | undefined): { severity: 'warning' | 'error'; code: string; message: string } | null {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return null;
  const status = typeof state.status === 'string' ? state.status.trim().toLowerCase() : '';
  if (status === 'alarm' || status === 'fault' || status === 'jammed' || status === 'overload') {
    return {
      severity: 'error',
      code: `SIM_${status.toUpperCase()}`,
      message: `仿真状态进入${status}`
    };
  }
  if (status === 'warning' || status === 'warn') {
    return {
      severity: 'warning',
      code: 'SIM_WARNING',
      message: '仿真状态预警'
    };
  }
  return null;
}

export class SimulationRingBuffer {
  private readonly maxEvents: number;
  private projectId: Id | null = null;
  private sceneId: Id | null = null;
  private version: SceneVersionRecord | null = null;
  private events: HistoryEvent[] = [];
  private coverage: HistoryPage['coverage'] = [];
  private gaps: HistoryPage['gaps'] = [];
  private gapStartUtcMs: number | null = null;
  private lastEventUtcMs: number | null = null;
  private lastPausedEventUtcMs: number | null = null;
  private lastPlayback: SimulationRuntimeStatus['playback'] | null = null;
  private currentSessionId: string | null = null;
  private canonicalSourceIdByTarget = new Map<string, string>();
  private activeFaultsById = new Map<string, SimulationRuntimeStatus['activeFaults'][number]>();
  private thresholdAlarmActiveByDevice = new Set<string>();
  private revisionHash: string | null = null;

  constructor(maxEvents = DEFAULT_RING_BUFFER_MAX_EVENTS) {
    this.maxEvents = Math.max(100, maxEvents);
  }

  clear(projectId?: Id, sceneId?: Id): void {
    if (projectId !== undefined && this.projectId !== projectId) {
      this.resetAll();
      return;
    }
    if (sceneId !== undefined && this.sceneId !== sceneId) {
      this.resetAll();
      return;
    }
    this.resetAll();
  }

  private resetAll(): void {
    this.projectId = null;
    this.sceneId = null;
    this.version = null;
    this.events = [];
    this.coverage = [];
    this.gaps = [];
    this.gapStartUtcMs = null;
    this.lastEventUtcMs = null;
    this.lastPausedEventUtcMs = null;
    this.lastPlayback = null;
    this.currentSessionId = null;
    this.canonicalSourceIdByTarget.clear();
    this.activeFaultsById.clear();
    this.thresholdAlarmActiveByDevice.clear();
    this.revisionHash = null;
  }

  private ensureScope(projectId: Id, sceneId: Id): void {
    if (this.projectId !== projectId || this.sceneId !== sceneId) {
      this.resetAll();
      this.projectId = projectId;
      this.sceneId = sceneId;
    }
  }

  private startFreshSessionIfNeeded(projectId: Id, sceneId: Id, sessionId: string | null | undefined): void {
    if (!sessionId) return;
    if (this.currentSessionId !== null && this.currentSessionId !== sessionId && this.events.length > 0) {
      this.resetAll();
      this.projectId = projectId;
      this.sceneId = sceneId;
    }
    this.currentSessionId = sessionId;
  }

  private resolveCanonicalSourceId(
    entityId: Id | null | undefined,
    deviceId: string,
    preferredSourceId: string
  ): string {
    const key = entityId
      ? `entity:${entityId.toLowerCase()}\0device:${deviceId}`
      : `device:${deviceId}`;
    const existing = this.canonicalSourceIdByTarget.get(key);
    if (existing) return existing;
    this.canonicalSourceIdByTarget.set(key, preferredSourceId);
    return preferredSourceId;
  }

  beginOrUpdateSession(
    projectId: Id,
    sceneId: Id,
    scene: SceneDocument,
    assets: ProjectAsset[],
    atUtcMs = Date.now()
  ): void {
    this.ensureScope(projectId, sceneId);
    const nextHash = JSON.stringify([scene.revision, scene.entities.length, scene.mqtt.bindings, scene.simulation]);
    if (!this.version || this.revisionHash !== nextHash) {
      this.revisionHash = nextHash;
      const sanitizedScene = sanitizeSceneForSimulationVersion(scene);
      this.version = {
        sceneVersionId: this.version?.sceneVersionId ?? crypto.randomUUID(),
        projectId,
        sceneId,
        effectiveFromUtcMs: this.events[0]?.eventTimeUtcMs ?? atUtcMs,
        effectiveToUtcMs: null,
        scene: sanitizedScene,
        assets: structuredClone(assets)
      };
    }
  }

  private pushEvent(event: HistoryEvent): void {
    if (event.kind === 'alarm') {
      for (let i = this.events.length - 1; i >= 0; i -= 1) {
        const existing = this.events[i];
        if (
          existing.eventTimeUtcMs === event.eventTimeUtcMs &&
          existing.kind === 'alarm' &&
          existing.sourceId === event.sourceId &&
          existing.deviceId === event.deviceId
        ) {
          existing.payload = event.payload;
          return;
        }
      }
    }

    this.events.push(event);
    if (this.lastEventUtcMs === null || event.eventTimeUtcMs > this.lastEventUtcMs) {
      this.lastEventUtcMs = event.eventTimeUtcMs;
    }

    // Extend coverage segment while continuously active; split only on open/closed gaps
    let hadGap = false;
    if (this.gapStartUtcMs !== null) {
      if (event.eventTimeUtcMs > this.gapStartUtcMs) {
        this.gaps.push({ startUtcMs: this.gapStartUtcMs, endUtcMsExclusive: event.eventTimeUtcMs });
        this.gapStartUtcMs = null;
        hadGap = true;
      } else if (event.eventTimeUtcMs === this.gapStartUtcMs) {
        this.gapStartUtcMs = null;
      }
    }

    const lastCoverage = this.coverage[this.coverage.length - 1];
    const nextEnd = event.eventTimeUtcMs + 1;
    if (!lastCoverage || hadGap) {
      this.coverage.push({ startUtcMs: event.eventTimeUtcMs, endUtcMsExclusive: nextEnd });
    } else {
      lastCoverage.startUtcMs = Math.min(lastCoverage.startUtcMs, event.eventTimeUtcMs);
      lastCoverage.endUtcMsExclusive = Math.max(lastCoverage.endUtcMsExclusive, nextEnd);
    }

    if (this.events.length > this.maxEvents) {
      let dropCount = this.events.length - this.maxEvents;
      const boundaryTs = this.events[dropCount - 1]?.eventTimeUtcMs;
      if (boundaryTs !== undefined) {
        while (dropCount < this.events.length && this.events[dropCount].eventTimeUtcMs <= boundaryTs) {
          dropCount += 1;
        }
      }
      this.events.splice(0, dropCount);
      if (this.events.length === 0) {
        this.coverage = [];
        this.gaps = [];
        this.gapStartUtcMs = null;
      } else {
        let minUtcMs = this.events[0].eventTimeUtcMs;
        for (const ev of this.events) {
          if (ev.eventTimeUtcMs < minUtcMs) minUtcMs = ev.eventTimeUtcMs;
        }
        this.coverage = this.coverage
          .map((range) => ({
            startUtcMs: Math.max(minUtcMs, range.startUtcMs),
            endUtcMsExclusive: range.endUtcMsExclusive
          }))
          .filter((range) => range.startUtcMs < range.endUtcMsExclusive);
        this.gaps = this.gaps
          .map((range) => ({
            startUtcMs: Math.max(minUtcMs, range.startUtcMs),
            endUtcMsExclusive: range.endUtcMsExclusive
          }))
          .filter((range) => range.startUtcMs < range.endUtcMsExclusive);
        if (this.version) {
          this.version.effectiveFromUtcMs = minUtcMs;
        }
      }
    }
  }

  recordStatusTransition(
    projectId: Id,
    sceneId: Id,
    status: SimulationRuntimeStatus,
    scene: SceneDocument,
    assets: ProjectAsset[]
  ): void {
    this.ensureScope(projectId, sceneId);
    if (status.playback === 'running' || status.playback === 'paused') {
      this.startFreshSessionIfNeeded(projectId, sceneId, status.sessionId);
      this.beginOrUpdateSession(projectId, sceneId, scene, assets, status.startedAtUtcMs ?? Date.now());
    }
    const prevPlayback = this.lastPlayback;
    this.lastPlayback = status.playback;

    const rawNow = Date.now();
    const nowUtcMs =
      prevPlayback !== null &&
      prevPlayback !== 'running' &&
      this.lastEventUtcMs !== null &&
      rawNow >= this.lastEventUtcMs &&
      rawNow - this.lastEventUtcMs <= 200
        ? this.lastEventUtcMs
        : Math.max(rawNow, this.lastEventUtcMs !== null ? this.lastEventUtcMs + 1 : 0);
    const nextFaultMap = new Map(status.activeFaults.map((fault) => [fault.faultId, fault]));

    const resolveFaultTarget = (fault: SimulationRuntimeStatus['activeFaults'][number]) => {
      const rule = fault.targetRuleId
        ? scene.simulation?.rules.find((r) => r.ruleId.toLowerCase() === fault.targetRuleId!.toLowerCase())
        : fault.targetEntityId
          ? scene.simulation?.rules.find((r) => r.entityId.toLowerCase() === fault.targetEntityId!.toLowerCase())
          : undefined;
      const entityId = fault.targetEntityId ?? rule?.entityId ?? undefined;
      const resolvedDeviceId =
        rule?.deviceId ??
        (entityId ? scene.mqtt.bindings.find((b) => b.entityId.toLowerCase() === entityId.toLowerCase())?.deviceId : undefined) ??
        entityId ??
        fault.code;
      const fallbackSourceId = entityId
        ? `sim-entity:${status.sessionId ?? this.currentSessionId ?? 'session'}:${entityId}:${resolvedDeviceId}`
        : `sim-fault:${status.sessionId ?? this.currentSessionId ?? 'session'}:${fault.faultId}`;
      const sourceId = this.resolveCanonicalSourceId(entityId, resolvedDeviceId, fallbackSourceId);
      return { entityId, resolvedDeviceId, sourceId };
    };

    for (const [faultId, prevFault] of this.activeFaultsById) {
      if (!nextFaultMap.has(faultId)) {
        const { entityId, resolvedDeviceId, sourceId } = resolveFaultTarget(prevFault);
        this.pushEvent({
          eventId: crypto.randomUUID(),
          projectId,
          sceneId,
          sceneVersionId: this.version?.sceneVersionId ?? null,
          sourceId,
          sourceKind: 'simulation',
          deviceId: resolvedDeviceId,
          ...(entityId ? { entityId } : {}),
          eventTimeUtcMs: nowUtcMs,
          receivedTimeUtcMs: nowUtcMs,
          timeBasis: 'source',
          kind: 'alarm',
          payload: {
            active: false,
            severity: prevFault.severity,
            code: prevFault.code,
            message: `${prevFault.message}（已解除）`
          },
          quality: 'recorded'
        });
      }
    }

    for (const [faultId, fault] of nextFaultMap) {
      if (!this.activeFaultsById.has(faultId)) {
        const { entityId, resolvedDeviceId, sourceId } = resolveFaultTarget(fault);
        this.pushEvent({
          eventId: crypto.randomUUID(),
          projectId,
          sceneId,
          sceneVersionId: this.version?.sceneVersionId ?? null,
          sourceId,
          sourceKind: 'simulation',
          deviceId: resolvedDeviceId,
          ...(entityId ? { entityId } : {}),
          eventTimeUtcMs: nowUtcMs,
          receivedTimeUtcMs: nowUtcMs,
          timeBasis: 'source',
          kind: 'alarm',
          payload: {
            active: true,
            severity: fault.severity,
            code: fault.code,
            message: fault.message
          },
          quality: 'recorded'
        });
      }
    }

    this.activeFaultsById = nextFaultMap;
    if (this.lastEventUtcMs !== null) {
      if (status.playback !== 'running') {
        this.lastPausedEventUtcMs = this.lastEventUtcMs;
        if (this.gapStartUtcMs === null) {
          this.gapStartUtcMs = this.lastEventUtcMs + 1;
        }
      } else if (
        prevPlayback !== null &&
        prevPlayback !== 'running' &&
        this.lastEventUtcMs === this.lastPausedEventUtcMs &&
        this.gapStartUtcMs === null
      ) {
        this.gapStartUtcMs = this.lastEventUtcMs + 1;
      }
    }
    if (status.playback === 'idle') {
      this.thresholdAlarmActiveByDevice.clear();
    }
  }

  recordObservation(
    observation: DeviceObservation,
    scene: SceneDocument | null,
    assets: ProjectAsset[],
    activeStatus: SimulationRuntimeStatus | null
  ): void {
    if (observation.sourceKind !== 'simulation' || observation.eventTimeUtcMs === null) return;
    if (!Number.isSafeInteger(observation.eventTimeUtcMs)) return;
    this.ensureScope(observation.projectId, observation.sceneId);
    this.startFreshSessionIfNeeded(observation.projectId, observation.sceneId, observation.sessionId);
    if (!this.version && scene) {
      this.beginOrUpdateSession(observation.projectId, observation.sceneId, scene, assets, observation.eventTimeUtcMs);
    }

    const versionId = this.version?.sceneVersionId ?? null;
    const t = observation.eventTimeUtcMs;
    const effectivePlayback = this.lastPlayback ?? activeStatus?.playback ?? null;
    const isPausedSampling = effectivePlayback !== null && effectivePlayback !== 'running';
    if (
      isPausedSampling &&
      this.lastEventUtcMs !== null &&
      t > this.lastEventUtcMs &&
      this.gapStartUtcMs === null
    ) {
      this.gapStartUtcMs = this.lastEventUtcMs + 1;
    }
    const canonicalSourceId = this.resolveCanonicalSourceId(
      observation.entityId,
      observation.deviceId,
      observation.sourceId
    );
    const base: Omit<HistoryEvent, 'eventId' | 'kind' | 'payload'> = {
      projectId: observation.projectId,
      sceneId: observation.sceneId,
      sceneVersionId: versionId,
      sourceId: canonicalSourceId,
      sourceKind: 'simulation',
      deviceId: observation.deviceId,
      entityId: observation.entityId,
      eventTimeUtcMs: t,
      receivedTimeUtcMs: observation.receivedTimeUtcMs,
      timeBasis: 'source',
      quality: 'recorded'
    };

    if (observation.state !== undefined) {
      this.pushEvent({
        ...base,
        eventId: crypto.randomUUID(),
        kind: 'state',
        payload: { value: structuredClone(observation.state) }
      });
    }
    if (observation.position !== undefined) {
      this.pushEvent({
        ...base,
        eventId: crypto.randomUUID(),
        kind: 'position',
        payload: {
          value: [...observation.position],
          coordinateSpace: observation.coordinateSpace === 'scene-meters' ? 'scene-meters' : 'unknown'
        }
      });
    }
    if (observation.rotationQuaternion !== undefined) {
      this.pushEvent({
        ...base,
        eventId: crypto.randomUUID(),
        kind: 'rotation',
        payload: {
          value: [...observation.rotationQuaternion],
          coordinateSpace: observation.coordinateSpace === 'scene-meters' ? 'scene-meters' : 'unknown'
        }
      });
    }

    // Derive threshold alarm changes when not covered by explicit activeFaults
    const hasExplicitFault = Boolean(
      activeStatus?.activeFaults.some((f) => {
        const targetEntityId =
          f.targetEntityId ??
          (f.targetRuleId
            ? scene?.simulation?.rules.find((r) => r.ruleId.toLowerCase() === f.targetRuleId!.toLowerCase())?.entityId
            : undefined);
        return targetEntityId?.toLowerCase() === observation.entityId.toLowerCase();
      })
    );
    const derivedAlarm = isAlarmStateObject(observation.state);
    const alarmKey = `${canonicalSourceId}\0${observation.deviceId}`;
    if (!hasExplicitFault && derivedAlarm && !this.thresholdAlarmActiveByDevice.has(alarmKey)) {
      this.thresholdAlarmActiveByDevice.add(alarmKey);
      this.pushEvent({
        ...base,
        eventId: crypto.randomUUID(),
        kind: 'alarm',
        payload: {
          active: true,
          severity: derivedAlarm.severity,
          code: derivedAlarm.code,
          message: derivedAlarm.message
        }
      });
    } else if (!hasExplicitFault && !derivedAlarm && this.thresholdAlarmActiveByDevice.has(alarmKey)) {
      this.thresholdAlarmActiveByDevice.delete(alarmKey);
      this.pushEvent({
        ...base,
        eventId: crypto.randomUUID(),
        kind: 'alarm',
        payload: {
          active: false,
          severity: 'warning',
          code: 'SIM_NORMAL',
          message: '仿真状态恢复正常'
        }
      });
    }
    if (isPausedSampling && this.lastEventUtcMs !== null) {
      this.lastPausedEventUtcMs = this.lastEventUtcMs;
      if (this.gapStartUtcMs === null) {
        this.gapStartUtcMs = this.lastEventUtcMs + 1;
      }
    }
  }

  recordStepDeltas(
    projectId: Id,
    sceneId: Id,
    result: SimulationStepResult,
    scene: SceneDocument,
    assets: ProjectAsset[]
  ): void {
    this.ensureScope(projectId, sceneId);
    this.startFreshSessionIfNeeded(projectId, sceneId, result.status.sessionId);
    this.beginOrUpdateSession(projectId, sceneId, scene, assets, result.simTimeUtcMs);
    const effectivePlayback = result.status.playback ?? this.lastPlayback;
    const isPausedSampling = effectivePlayback !== 'running';
    const rawNow = Date.now();
    const eventTime =
      isPausedSampling &&
      this.lastEventUtcMs !== null &&
      rawNow >= this.lastEventUtcMs &&
      rawNow - this.lastEventUtcMs <= 200
        ? this.lastEventUtcMs
        : Math.max(rawNow, this.lastEventUtcMs !== null ? this.lastEventUtcMs : 0);
    for (const delta of result.deltas) {
      if (!delta.alarm) continue;
      const sourceId = this.resolveCanonicalSourceId(
        delta.entityId,
        delta.deviceId,
        `sim-entity:${result.status.sessionId ?? this.currentSessionId ?? 'session'}:${delta.entityId}:${delta.deviceId}`
      );
      this.pushEvent({
        eventId: crypto.randomUUID(),
        projectId,
        sceneId,
        sceneVersionId: this.version?.sceneVersionId ?? null,
        sourceId,
        sourceKind: 'simulation',
        deviceId: delta.deviceId,
        entityId: delta.entityId,
        eventTimeUtcMs: eventTime,
        receivedTimeUtcMs: eventTime,
        timeBasis: 'source',
        kind: 'alarm',
        payload: structuredClone(delta.alarm) as JsonValue,
        quality: 'recorded'
      });
    }
    if (isPausedSampling && this.lastEventUtcMs !== null) {
      this.lastPausedEventUtcMs = this.lastEventUtcMs;
      if (this.gapStartUtcMs === null) {
        this.gapStartUtcMs = this.lastEventUtcMs + 1;
      }
    }
  }

  getStats(projectId: Id, sceneId: Id): RingBufferStats {
    if (this.projectId !== projectId || this.sceneId !== sceneId || this.events.length === 0) {
      return { count: 0, startUtcMs: null, endUtcMsExclusive: null };
    }
    let startUtcMs = this.events[0].eventTimeUtcMs;
    let lastUtcMs = startUtcMs;
    for (const event of this.events) {
      if (event.eventTimeUtcMs < startUtcMs) startUtcMs = event.eventTimeUtcMs;
      if (event.eventTimeUtcMs > lastUtcMs) lastUtcMs = event.eventTimeUtcMs;
    }
    return {
      count: this.events.length,
      startUtcMs,
      endUtcMsExclusive: Math.max(lastUtcMs + 1, startUtcMs + 1)
    };
  }

  toReplayDataset(projectId: Id, sceneId: Id): ReplayDataset | null {
    if (this.projectId !== projectId || this.sceneId !== sceneId || this.events.length === 0 || !this.version) {
      return null;
    }
    const sorted = [...this.events].sort((a, b) => a.eventTimeUtcMs - b.eventTimeUtcMs);
    const startUtcMs = sorted[0].eventTimeUtcMs;
    const endUtcMsExclusive = Math.max(sorted[sorted.length - 1].eventTimeUtcMs + 1, startUtcMs + 1);
    const versionCopy: SceneVersionRecord = {
      ...structuredClone(this.version),
      effectiveFromUtcMs: startUtcMs,
      effectiveToUtcMs: null
    };
    const coverage = this.coverage
      .map((r) => ({
        startUtcMs: Math.max(startUtcMs, r.startUtcMs),
        endUtcMsExclusive: Math.min(endUtcMsExclusive, r.endUtcMsExclusive)
      }))
      .filter((r) => r.startUtcMs < r.endUtcMsExclusive);
    const gaps = this.gaps
      .map((r) => ({
        startUtcMs: Math.max(startUtcMs, r.startUtcMs),
        endUtcMsExclusive: Math.min(endUtcMsExclusive, r.endUtcMsExclusive)
      }))
      .filter((r) => r.startUtcMs < r.endUtcMsExclusive);
    if (this.gapStartUtcMs !== null && this.gapStartUtcMs < endUtcMsExclusive) {
      gaps.push({
        startUtcMs: Math.max(startUtcMs, this.gapStartUtcMs),
        endUtcMsExclusive
      });
    }

    const dataset: ReplayDataset = {
      query: {
        projectId,
        sceneId,
        startUtcMs,
        endUtcMsExclusive
      },
      events: sorted,
      versions: [versionCopy],
      checkpoints: [],
      coverageStatus: 'verified',
      coverage,
      gaps
    };
    ringBufferDatasetRegistry.add(dataset);
    return dataset;
  }
}
