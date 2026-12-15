import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { createDefaultSimulationScenario } from '@shared/simulation';
import type {
  Id,
  JsonValue,
  SceneDocument,
  SimulationRuntimeStatus,
  TwinHighlightLevel,
  TwinPatrolCommand,
  TwinProjectedMarker,
  TwinSimulationControlCommand
} from '@shared/types';
import { readJsonPath } from '../../../../ui/dashboard/data/mapping';
import type { DashboardTwinSceneHostAdapter, TwinHostSeriesPoint } from '../../../../ui/dashboard/linkage';
import { appendHonestSeriesSample, inferPrimaryTelemetryFieldPath } from '../../../../ui/dashboard/twinSceneBridge';
import { bridge, unwrap, useAppStore, type Page } from '../../store/app';
import { getRuntime, getRuntimeViewportRect } from '../editor/runtimeRef';
import type { SimulationRingBuffer } from '../runtime/SimulationRingBuffer';
import type { LiveDevice, SimulationControls } from '../runtime/useRealtime';
import { errorText } from '../workspace';
import type { DashboardLiveSnapshotStore } from './data-adapters';

const PRIMARY_TELEMETRY_KEYS = [
  'value',
  'occupancyPct',
  'levelPct',
  'speedMps',
  'temperatureC',
  'temperature',
  'powerKw',
  'batteryPct',
  'itemsPerMin',
  'loadPct',
  'quantity',
  'pressure',
  'flow',
  'rpm'
] as const;

const IGNORED_NUMERIC_KEYS = new Set([
  '__proto__',
  'prototype',
  'constructor',
  'id',
  'entityId',
  'deviceId',
  'bindingId',
  'timestamp',
  'ts',
  'eventTimeUtcMs',
  'receivedTimeUtcMs',
  'code',
  'status'
]);

const MAX_HOST_SERIES_POINTS = 40;

function extractHonestObservationValue(state: JsonValue | undefined, primaryFieldPath: string | null): number | null {
  if (state === undefined || state === null) return null;
  if (primaryFieldPath) {
    try {
      const candidate = readJsonPath(state, primaryFieldPath);
      if (typeof candidate === 'number' && Number.isFinite(candidate)) return candidate;
    } catch {
      // 路径不存在或格式不匹配时继续诚实提取，绝不伪造 0。
    }
  }
  if (typeof state === 'number' && Number.isFinite(state)) return state;
  if (typeof state === 'object' && !Array.isArray(state)) {
    const record = state as Record<string, JsonValue>;
    for (const key of PRIMARY_TELEMETRY_KEYS) {
      if (Object.prototype.hasOwnProperty.call(record, key)) {
        const val = record[key];
        if (typeof val === 'number' && Number.isFinite(val)) return val;
      }
    }
    for (const [key, val] of Object.entries(record)) {
      if (IGNORED_NUMERIC_KEYS.has(key)) continue;
      if (typeof val === 'number' && Number.isFinite(val)) return val;
    }
  }
  return null;
}

function honestTimestampOf(device: LiveDevice): number | null {
  const { eventTimeUtcMs, receivedTimeUtcMs } = device.observation;
  const ts =
    typeof eventTimeUtcMs === 'number' && Number.isFinite(eventTimeUtcMs) && eventTimeUtcMs <= receivedTimeUtcMs
      ? eventTimeUtcMs
      : receivedTimeUtcMs;
  return typeof ts === 'number' && Number.isFinite(ts) ? ts : null;
}

export interface UseTwinHostAdapterOptions {
  active: boolean;
  page: Page;
  projectId: Id | null;
  scene: SceneDocument | null;
  selectedIds: Id[];
  activeRegionId: Id | null;
  onActiveRegionChange(regionId: Id | null): void;
  layerOverrides: Record<Id, boolean>;
  onLayerOverride(folderId: Id, visible: boolean): void;
  currentTimeUtcMs: number | null;
  onSeekTime?(utcMs: number, play?: boolean): void;
  simulationStatus: SimulationRuntimeStatus | null;
  simulationControlsRef?: MutableRefObject<SimulationControls | null>;
  simulationRingBuffer?: SimulationRingBuffer;
  liveStore?: DashboardLiveSnapshotStore;
  /** 仅当大屏直接叠加在真实 3D 视口之上（如 HUD / 透明直编）时返回视口矩形；分屏或独立抽屉设为 false，回退相对百分比坐标。 */
  provideViewportRect?: boolean;
  onSimulationNotice?(message: string): void;
}

function markerSignature(markers: readonly TwinProjectedMarker[]): string {
  return markers
    .map((m) =>
      [
        m.entityId,
        m.deviceId ?? '',
        m.label,
        m.visible ? '1' : '0',
        Math.round(m.screenX * 10),
        Math.round(m.screenY * 10),
        m.status ?? '',
        m.alarmLevel ?? ''
      ].join('\0')
    )
    .join('\n');
}

export function useTwinHostAdapter({
  active,
  page,
  projectId,
  scene,
  selectedIds,
  activeRegionId,
  onActiveRegionChange,
  layerOverrides,
  onLayerOverride,
  currentTimeUtcMs,
  onSeekTime,
  simulationStatus,
  simulationControlsRef,
  simulationRingBuffer,
  liveStore,
  provideViewportRect = true,
  onSimulationNotice
}: UseTwinHostAdapterOptions): DashboardTwinSceneHostAdapter {
  const [projectedMarkers, setProjectedMarkers] = useState<TwinProjectedMarker[]>([]);
  const [seriesVersion, setSeriesVersion] = useState(0);
  const prevMarkerSigRef = useRef('');
  const lastSelectedHighlightRef = useRef<Id | null>(null);
  const focusTimerRef = useRef<number | null>(null);
  const simStatusRef = useRef<SimulationRuntimeStatus | null>(simulationStatus);
  const simTailRef = useRef<Promise<void>>(Promise.resolve());
  const seriesByEntityRef = useRef<Map<Id, { points: TwinHostSeriesPoint[]; lastKey: string }>>(new Map());
  const selectedEntityIdRef = useRef<Id | null>(selectedIds[0] ?? null);
  selectedEntityIdRef.current = selectedIds[0] ?? null;

  useEffect(() => {
    simStatusRef.current = simulationStatus;
  }, [simulationStatus]);

  const latestRef = useRef({
    active,
    page,
    projectId,
    scene,
    simulationStatus,
    simulationControlsRef,
    simulationRingBuffer,
    onActiveRegionChange,
    onLayerOverride,
    onSeekTime,
    onSimulationNotice
  });
  latestRef.current = {
    active,
    page,
    projectId,
    scene,
    simulationStatus,
    simulationControlsRef,
    simulationRingBuffer,
    onActiveRegionChange,
    onLayerOverride,
    onSeekTime,
    onSimulationNotice
  };

  const resolveEntityTarget = useCallback((id: Id | null): Id | null => {
    const doc = latestRef.current.scene;
    if (!id || !doc) return null;
    if (doc.entities.some((entity) => entity.entityId === id)) return id;
    const byMqtt = doc.mqtt.bindings.find((binding) => binding.deviceId === id)?.entityId;
    if (byMqtt) return byMqtt;
    return doc.simulation?.rules.find((rule) => rule.deviceId === id)?.entityId ?? null;
  }, []);

  useEffect(() => {
    seriesByEntityRef.current.clear();
    setSeriesVersion((version) => version + 1);
  }, [projectId, scene?.sceneId, active]);

  useEffect(() => {
    if (!active || !liveStore || !projectId || !scene?.sceneId) return;
    const ingestSnapshot = () => {
      const doc = latestRef.current.scene;
      if (!doc || doc.sceneId !== scene.sceneId) return;
      const snapshot = liveStore.getSnapshot();
      if (!snapshot || snapshot.projectId !== projectId || snapshot.sceneId !== doc.sceneId) return;

      const entityById = new Map(doc.entities.map((entity) => [entity.entityId, entity]));
      const grouped = new Map<Id, LiveDevice[]>();
      for (const device of snapshot.devices) {
        const entityId =
          device.observation.entityId ||
          doc.mqtt.bindings.find((binding) => binding.bindingId === device.observation.bindingId || binding.deviceId === device.observation.deviceId)?.entityId ||
          doc.simulation?.rules.find((rule) => rule.deviceId === device.observation.deviceId)?.entityId;
        if (!entityId) continue;
        const bucket = grouped.get(entityId);
        if (bucket) bucket.push(device);
        else grouped.set(entityId, [device]);
      }

      let selectedUpdated = false;
      const currentSelected = selectedEntityIdRef.current;

      for (const [entityId, group] of grouped) {
        const prevEntry = seriesByEntityRef.current.get(entityId);
        const conflicting = group.length > 1 || group.some((item) => item.conflicting);
        let ts: number | null = null;
        let value: number | null = null;
        let dedupKey = '';

        if (conflicting) {
          for (const item of group) {
            const candidateTs = honestTimestampOf(item);
            if (candidateTs !== null && (ts === null || candidateTs > ts)) ts = candidateTs;
          }
          if (ts === null) continue;
          dedupKey = `conflict|${ts}|${group.length}`;
          value = null;
        } else {
          const device = group[0];
          ts = honestTimestampOf(device);
          if (ts === null) continue;
          dedupKey = `${ts}|${device.expired ? 1 : 0}|${JSON.stringify(device.observation.state ?? null)}`;
          if (device.expired) {
            value = null;
          } else {
            const entity = entityById.get(entityId) ?? null;
            value = extractHonestObservationValue(device.observation.state, inferPrimaryTelemetryFieldPath(entity));
          }
        }

        if (prevEntry?.lastKey === dedupKey) continue;
        const label = new Date(ts).toLocaleTimeString('zh-CN', { hour12: false });
        const nextPoints = appendHonestSeriesSample(prevEntry?.points, { label, value }, MAX_HOST_SERIES_POINTS);
        seriesByEntityRef.current.set(entityId, { points: nextPoints, lastKey: dedupKey });
        if (currentSelected && currentSelected === entityId) {
          selectedUpdated = true;
        }
      }

      if (selectedUpdated) {
        setSeriesVersion((version) => version + 1);
      }
    };

    ingestSnapshot();
    return liveStore.subscribe(ingestSnapshot);
  }, [active, liveStore, projectId, scene?.sceneId]);

  const refreshMarkers = useCallback(() => {
    const { active: isActive, scene: doc } = latestRef.current;
    const runtime = getRuntime();
    if (!isActive || !doc || !runtime || useAppStore.getState().runtimeLoading) {
      if (prevMarkerSigRef.current !== '') {
        prevMarkerSigRef.current = '';
        setProjectedMarkers([]);
      }
      return;
    }
    const next = runtime.projectEntitiesToViewport();
    const sig = markerSignature(next);
    if (sig !== prevMarkerSigRef.current) {
      prevMarkerSigRef.current = sig;
      setProjectedMarkers(next);
    }
  }, []);

  useEffect(() => {
    lastSelectedHighlightRef.current = null;
    if (focusTimerRef.current !== null) {
      window.clearTimeout(focusTimerRef.current);
      focusTimerRef.current = null;
    }
  }, [scene?.sceneId]);

  useEffect(() => {
    if (!active) {
      if (prevMarkerSigRef.current !== '') {
        prevMarkerSigRef.current = '';
        setProjectedMarkers([]);
      }
      if (focusTimerRef.current !== null) {
        window.clearTimeout(focusTimerRef.current);
        focusTimerRef.current = null;
      }
      return;
    }
    refreshMarkers();
    const interval = window.setInterval(refreshMarkers, 120);
    return () => {
      window.clearInterval(interval);
      if (focusTimerRef.current !== null) {
        window.clearTimeout(focusTimerRef.current);
        focusTimerRef.current = null;
      }
    };
  }, [active, scene?.sceneId, refreshMarkers]);

  useEffect(() => {
    if (active) refreshMarkers();
  }, [active, selectedIds, activeRegionId, layerOverrides, currentTimeUtcMs, simulationStatus?.tickCount, refreshMarkers]);

  const selectEntity = useCallback(
    (entityId: Id | null) => {
      const runtime = getRuntime();
      if (entityId === null) {
        useAppStore.getState().setSelectedIds([]);
        runtime?.setSelection([]);
        refreshMarkers();
        return;
      }
      const resolved = resolveEntityTarget(entityId);
      const next = resolved ? [resolved] : [];
      useAppStore.getState().setSelectedIds(next);
      runtime?.setSelection(next);
      refreshMarkers();
    },
    [resolveEntityTarget, refreshMarkers]
  );

  const focusEntity = useCallback(
    (entityId: Id, durationMs = 500) => {
      const runtime = getRuntime();
      const resolved = resolveEntityTarget(entityId) ?? entityId;
      if (!runtime) return;
      runtime.focusEntity(resolved, durationMs);
      if (focusTimerRef.current !== null) {
        window.clearTimeout(focusTimerRef.current);
        focusTimerRef.current = null;
      }
      if (durationMs <= 0) {
        refreshMarkers();
      } else {
        focusTimerRef.current = window.setTimeout(() => {
          focusTimerRef.current = null;
          refreshMarkers();
        }, durationMs + 50);
      }
    },
    [resolveEntityTarget, refreshMarkers]
  );

  const highlightEntity = useCallback(
    (entityId: Id | null, level: TwinHighlightLevel = 'selected') => {
      const runtime = getRuntime();
      if (!runtime) return;
      if (entityId === null) {
        lastSelectedHighlightRef.current = null;
        runtime.highlightEntity(null);
        refreshMarkers();
        return;
      }
      const resolved = resolveEntityTarget(entityId) ?? entityId;
      if (level === 'selected' && lastSelectedHighlightRef.current && lastSelectedHighlightRef.current !== resolved) {
        runtime.highlightEntity(lastSelectedHighlightRef.current, 'none');
      }
      runtime.highlightEntity(resolved, level);
      if (level === 'selected') {
        lastSelectedHighlightRef.current = resolved;
      } else if (lastSelectedHighlightRef.current === resolved) {
        lastSelectedHighlightRef.current = null;
      }
      refreshMarkers();
    },
    [resolveEntityTarget, refreshMarkers]
  );

  const switchRegionView = useCallback(
    (regionId: Id) => {
      const { scene: doc, onActiveRegionChange: setRegion, onSimulationNotice: notify } = latestRef.current;
      const runtime = getRuntime();
      const region = doc?.regionViews.find((item) => item.id === regionId);
      if (!runtime || !region) return;
      try {
        runtime.restoreRegionCamera(region.camera);
        setRegion(regionId);
        refreshMarkers();
      } catch (error) {
        notify?.(errorText(error));
      }
    },
    [refreshMarkers]
  );

  const setLayerVisibility = useCallback(
    (folderId: Id, visible: boolean) => {
      const runtime = getRuntime();
      if (!runtime) return;
      if (runtime.setFolderVisibility(folderId, visible)) {
        latestRef.current.onLayerOverride(folderId, visible);
        refreshMarkers();
      }
    },
    [refreshMarkers]
  );

  const controlPatrol = useCallback(
    (command: TwinPatrolCommand, options?: { routeId?: Id; progress?: number }) => {
      const runtime = getRuntime();
      if (!runtime) return;
      runtime.controlPatrol(command, options);
    },
    []
  );

  const seekTime = useCallback((utcMs: number, play?: boolean) => {
    latestRef.current.onSeekTime?.(utcMs, play);
  }, []);

  const controlSimulation = useCallback(
    (command: TwinSimulationControlCommand, options?: { speed?: number; faultId?: string }) => {
      const {
        page: currentPage,
        projectId: pid,
        scene: doc,
        simulationControlsRef: controlsRef,
        simulationRingBuffer: ringBuffer,
        onSimulationNotice: notify
      } = latestRef.current;
      if (currentPage !== 'preview') {
        notify?.('仅在运行预览模式下支持控制仿真。');
        return;
      }
      if (!pid || !doc) return;
      const controls = controlsRef?.current;
      const simBridge = bridge().simulation;
      if (!controls && !simBridge) {
        notify?.('当前桌面端未启用仿真控制接口。');
        return;
      }
      const next = simTailRef.current
        .catch(() => undefined)
        .then(async () => {
          try {
            const latestDoc = useAppStore.getState().scene ?? doc;
            if (command === 'start') {
              const scenario = latestDoc.simulation ?? createDefaultSimulationScenario();
              if (!scenario.rules.length) {
                notify?.('当前场景尚未配置仿真规则，请先在仿真编排中添加规则。');
                return;
              }
              simStatusRef.current = controls
                ? await controls.start(scenario)
                : unwrap(await simBridge!.start(pid, latestDoc.sceneId, scenario));
            } else if (command === 'pause') {
              simStatusRef.current = controls
                ? await controls.pause()
                : unwrap(await simBridge!.pause(pid, latestDoc.sceneId));
            } else if (command === 'resume') {
              simStatusRef.current = controls
                ? await controls.resume()
                : unwrap(await simBridge!.resume(pid, latestDoc.sceneId));
            } else if (command === 'step') {
              if (controls) {
                const res = await controls.step();
                simStatusRef.current = res.status;
              } else {
                const res = unwrap(await simBridge!.step(pid, latestDoc.sceneId));
                simStatusRef.current = res.status;
                if (ringBuffer) {
                  const assets = useAppStore.getState().assets;
                  ringBuffer.recordStatusTransition(pid, latestDoc.sceneId, res.status, latestDoc, assets);
                  ringBuffer.recordStepDeltas(pid, latestDoc.sceneId, res, latestDoc, assets);
                }
              }
            } else if (command === 'reset') {
              simStatusRef.current = controls
                ? await controls.reset()
                : unwrap(await simBridge!.reset(pid, latestDoc.sceneId));
            } else if (command === 'setSpeed') {
              const speed = options?.speed ?? latestDoc.simulation?.speed ?? 1;
              simStatusRef.current = controls
                ? await controls.setSpeed(speed)
                : unwrap(await simBridge!.setSpeed(pid, latestDoc.sceneId, speed));
            } else if (command === 'triggerFault') {
              const faultId = options?.faultId ?? latestDoc.simulation?.faults[0]?.faultId;
              if (!faultId) {
                notify?.('当前场景未配置仿真故障触发器。');
                return;
              }
              const nextActive = !(simStatusRef.current?.activeFaultIds.includes(faultId) ?? false);
              simStatusRef.current = controls
                ? await controls.triggerFault(faultId, nextActive)
                : unwrap(await simBridge!.triggerFault(pid, latestDoc.sceneId, faultId, nextActive));
            }
          } catch (error) {
            notify?.(errorText(error));
          }
        });
      simTailRef.current = next;
    },
    []
  );

  const layers = useMemo(
    () =>
      (scene?.folders ?? []).map((folder) => ({
        id: folder.folderId,
        label: folder.name,
        visible: layerOverrides[folder.folderId] ?? folder.visible
      })),
    [scene?.folders, layerOverrides]
  );

  const getViewportRect = useCallback((): DOMRect | null => {
    if (!provideViewportRect) return null;
    return getRuntimeViewportRect();
  }, [provideViewportRect]);

  const getEntitySeries = useCallback(
    (entityId: Id): readonly TwinHostSeriesPoint[] | null => {
      if (!entityId) return null;
      const resolved = resolveEntityTarget(entityId) ?? entityId;
      const entry = seriesByEntityRef.current.get(resolved);
      if (!entry || entry.points.length === 0) return null;
      return entry.points;
    },
    [resolveEntityTarget, seriesVersion]
  );

  const selectedEntityId = selectedIds[0] ?? null;

  return useMemo<DashboardTwinSceneHostAdapter>(
    () => ({
      selectedEntityId,
      activeRegionId,
      currentTimeUtcMs,
      projectedMarkers,
      layers,
      selectEntity,
      focusEntity,
      highlightEntity,
      switchRegionView,
      setLayerVisibility,
      controlPatrol,
      seekTime,
      controlSimulation,
      getViewportRect,
      getEntitySeries
    }),
    [
      selectedEntityId,
      activeRegionId,
      currentTimeUtcMs,
      projectedMarkers,
      layers,
      selectEntity,
      focusEntity,
      highlightEntity,
      switchRegionView,
      setLayerVisibility,
      controlPatrol,
      seekTime,
      controlSimulation,
      getViewportRect,
      getEntitySeries
    ]
  );
}
