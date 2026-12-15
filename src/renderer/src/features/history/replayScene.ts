import { historyAssetUrl } from '@shared/bridge';
import { fieldIsCurrent, historicalGeneratorModels, historyBaselineWarning, reconstructHistory } from '@shared/history-reconstruct';
import type { HistoricalDevice, HistoricalField, HistoryReplayInput } from '@shared/history-reconstruct';
import type { SceneRuntimeApi } from '@shared/engine';
import { resolveReplayVisualState, type ReplayDataset, type ReplayDevice, type ReplayField, type ReplayFrame, type ReplayVisualStatus } from '@shared/replay';
import type { ProjectAsset, SceneCameraSettings, SceneDocument, TransformData } from '@shared/types';
import { WarehouseProfileSchema } from '@shared/warehouse';
import { isRingBufferDataset } from '../runtime/SimulationRingBuffer';

export interface ReplayDisplay {
  key: string | null;
  unavailable: Set<string>;
}

function replayField<T>(input: HistoryReplayInput, field: HistoricalField<T> | undefined, device: HistoricalDevice, time: number): ReplayField<T> {
  const quality =
    field?.quality === 'conflict' || field?.quality === 'invalid'
      ? field.quality
      : field &&
          fieldIsCurrent(input, field, time, device.deviceId) &&
          (!device.dataQuality ||
            (device.dataQuality.value === 'recorded' && fieldIsCurrent(input, device.dataQuality, time, device.deviceId)))
        ? 'recorded'
        : 'unknown';
  return {
    value: field?.value ?? null,
    quality,
    eventTimeUtcMs: field?.eventTimeUtcMs ?? null,
    timeBasis: field ? field.timeBasis ?? 'source' : null,
    sourceKind: field?.sourceKind ?? null,
    ...(field?.interpolated ? { interpolated: true } : {})
  };
}

function currentDeviceForVisual(input: HistoryReplayInput, device: HistoricalDevice, time: number) {
  return {
    sourceKind: device.sourceKind,
    dataQuality:
      device.dataQuality && fieldIsCurrent(input, device.dataQuality, time, device.deviceId)
        ? device.dataQuality
        : device.dataQuality
          ? { ...device.dataQuality, quality: 'unknown' as const }
          : undefined,
    alarm:
      device.alarm && fieldIsCurrent(input, device.alarm, time, device.deviceId)
        ? device.alarm
        : device.alarm
          ? { ...device.alarm, quality: 'unknown' as const }
          : undefined,
    state:
      device.state && fieldIsCurrent(input, device.state, time, device.deviceId)
        ? device.state
        : device.state
          ? { ...device.state, quality: 'unknown' as const }
          : undefined
  };
}

export async function renderHistoryFrame(
  runtime: SceneRuntimeApi,
  dataset: ReplayDataset,
  time: number,
  allowCurrentScene: boolean,
  currentScene: SceneDocument | null,
  currentAssets: ProjectAsset[],
  display: ReplayDisplay,
  camera?: SceneCameraSettings,
  options?: { interpolate?: boolean; layerOverrides?: Readonly<Record<string, boolean>> }
): Promise<ReplayFrame> {
  const input: HistoryReplayInput = { ...dataset, versionAvailable: () => true };
  const state = reconstructHistory(input, time, { interpolate: options?.interpolate ?? true });
  const version = state.versionMissingReason ? null : state.version;
  let usingCurrent = !version;
  const ringBufferMode = isRingBufferDataset(dataset);
  const versionKey = version ? `${ringBufferMode ? 'ring' : 'history'}:${version.sceneVersionId}` : null;

  if (version && display.key !== versionKey && !(allowCurrentScene && display.unavailable.has(version.sceneVersionId))) {
    if (ringBufferMode) {
      if (display.key === 'current' && currentScene?.sceneId === version.sceneId && !camera) {
        display.key = versionKey;
      } else {
        await runtime.load(camera ? { ...version.scene, camera } : version.scene, currentAssets);
        display.key = versionKey;
      }
    } else {
      try {
        await runtime.load(camera ? { ...version.scene, camera } : version.scene, version.assets, {
          resolveAssetUrl: (asset, file) => historyAssetUrl(dataset.query.projectId, version.sceneVersionId, asset, file)
        });
        display.key = versionKey;
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') throw error;
        display.unavailable.add(version.sceneVersionId);
        if (!allowCurrentScene) throw error;
        usingCurrent = true;
      }
    }
  } else if (version && display.unavailable.has(version.sceneVersionId) && allowCurrentScene) {
    usingCurrent = true;
  }

  if (usingCurrent) {
    if (!allowCurrentScene) throw new Error(state.versionMissingReason ?? '历史场景版本不可用。');
    if (!currentScene) throw new Error('场景已删除，无法使用当前场景降级回放。');
    if (display.key !== 'current') {
      await runtime.load(camera ? { ...currentScene, camera } : currentScene, currentAssets);
      display.key = 'current';
    }
  }

  const shownScene = usingCurrent ? currentScene! : version!.scene;
  const selectedDevices = dataset.query.deviceIds === undefined ? null : new Set(dataset.query.deviceIds);
  const partlyQueriedEntities = new Set(
    selectedDevices === null
      ? []
      : shownScene.mqtt.bindings.filter((binding) => !selectedDevices.has(binding.deviceId)).map((binding) => binding.entityId)
  );
  runtime.setFolders(shownScene.folders);
  if (options?.layerOverrides && shownScene.sceneId === currentScene?.sceneId) {
    for (const [folderId, visible] of Object.entries(options.layerOverrides)) {
      runtime.setFolderVisibility(folderId, visible);
    }
  }
  const byEntity = new Map<string, HistoricalDevice[]>();
  for (const device of state.devices) {
    if (!device.entityId) continue;
    const items = byEntity.get(device.entityId) ?? [];
    items.push(device);
    byEntity.set(device.entityId, items);
  }
  const devices: Record<string, ReplayDevice> = {};
  for (const device of state.devices) {
    const candidates = device.entityId ? byEntity.get(device.entityId) ?? [] : [];
    const conflicted = new Set(candidates.map((item) => JSON.stringify([item.sourceKind, item.sourceId]))).size > 1;
    const stateField = replayField(input, device.state, device, time);
    const position = replayField(input, device.position, device, time);
    const rotation = replayField(input, device.rotation, device, time);
    const alarmField = device.alarm ? replayField(input, device.alarm, device, time) : undefined;
    if (conflicted) {
      for (const field of [stateField, position, rotation, alarmField]) {
        if (field && field.value !== null) field.quality = 'conflict';
      }
    }
    const visualStatus: ReplayVisualStatus =
      conflicted || usingCurrent || (device.entityId !== null && partlyQueriedEntities.has(device.entityId))
        ? 'unknown'
        : resolveReplayVisualState(currentDeviceForVisual(input, device, time)).status;

    devices[JSON.stringify([device.sourceKind, device.sourceId, device.deviceId])] = {
      deviceId: device.deviceId,
      sourceKind: device.sourceKind,
      sourceId: device.sourceId,
      entityId: device.entityId,
      state: stateField,
      position: { ...position, coordinateSpace: device.position?.coordinateSpace ?? 'unknown' },
      rotation: { ...rotation, coordinateSpace: device.rotation?.coordinateSpace ?? 'unknown' },
      ...(alarmField ? { alarm: alarmField } : {}),
      visualStatus
    };
  }

  const warnings: string[] = ['模型动画按回放相对时间同步采样，非真实录制的动画关键帧。'];
  if (ringBufferMode) {
    warnings.push('当前正在回放本次会话的内存仿真缓存（未持久化到 SQLite）。');
  }
  if (selectedDevices !== null) warnings.push('仅查询指定设备；其他设备的历史状态未知。存在未查询绑定的对象不应用部分设备的回放结果。');

  const generatedUpdates: Promise<void>[] = [];
  for (const entity of shownScene.entities) {
    const candidates = byEntity.get(entity.entityId) ?? [];
    if (entity.kind === 'model-generator') {
      let models: ReturnType<typeof historicalGeneratorModels> = [];
      if (!usingCurrent && version && !partlyQueriedEntities.has(entity.entityId)) {
        try {
          models = historicalGeneratorModels(input, version, entity, candidates, time);
        } catch {
          warnings.push(`${entity.name}：已记录的生成器快照无效，未显示生成模型。`);
        }
      }
      generatedUpdates.push(runtime.setGeneratedModels(entity.entityId, models));
      runtime.applyReplayVisualState(entity.entityId, null);
      continue;
    }

    const transform: TransformData = structuredClone(entity.transform);
    const sources = new Set(candidates.map((item) => JSON.stringify([item.sourceKind, item.sourceId])));
    const canApplyDevice =
      !usingCurrent && !partlyQueriedEntities.has(entity.entityId) && candidates.length === 1 && sources.size === 1;
    let entityVisualStatus: ReplayVisualStatus | null = null;

    const parsedWarehouse = entity.parameters.warehouse ? WarehouseProfileSchema.safeParse(entity.parameters.warehouse) : null;
    const isServerRack =
      parsedWarehouse?.success === true &&
      parsedWarehouse.data.category === 'facility-infra' &&
      parsedWarehouse.data.subType === 'server-rack';

    if (canApplyDevice) {
      const candidate = candidates[0];
      const device = devices[JSON.stringify([candidate.sourceKind, candidate.sourceId, candidate.deviceId])];
      if (device.position.quality === 'recorded' && device.position.coordinateSpace === 'scene-meters' && device.position.value) {
        transform.position = device.position.value;
      }
      if (device.rotation.quality === 'recorded' && device.rotation.coordinateSpace === 'scene-meters' && device.rotation.value) {
        transform.rotationQuaternion = device.rotation.value;
      }
      const presence = candidate.presence;
      const object = runtime.getObject3D(entity.entityId);
      if (
        object &&
        presence &&
        fieldIsCurrent(input, presence, time, candidate.deviceId) &&
        (!candidate.dataQuality ||
          (candidate.dataQuality.value === 'recorded' && fieldIsCurrent(input, candidate.dataQuality, time, candidate.deviceId)))
      ) {
        object.visible = object.visible && presence.value;
      }
      entityVisualStatus = device.visualStatus ?? 'unknown';

      if (
        parsedWarehouse?.success &&
        parsedWarehouse.data.category === 'facility-infra' &&
        parsedWarehouse.data.subType === 'server-rack'
      ) {
        const stateVal = device.state.quality === 'recorded' && device.state.sourceKind !== 'unverified' && device.state.timeBasis !== 'received'
          ? device.state.value
          : null;
        if (stateVal && typeof stateVal === 'object' && !Array.isArray(stateVal)) {
          const doorOpenDeg =
            typeof stateVal.doorOpenDeg === 'number' && Number.isFinite(stateVal.doorOpenDeg)
              ? Math.max(0, Math.min(180, stateVal.doorOpenDeg))
              : undefined;
          const rawStatus = typeof stateVal.status === 'string' ? stateVal.status : undefined;
          const mappedStatus =
            rawStatus && ['normal', 'warning', 'alarm', 'maintenance', 'offline'].includes(rawStatus)
              ? (rawStatus as 'normal' | 'warning' | 'alarm' | 'maintenance' | 'offline')
              : undefined;
          if (doorOpenDeg !== undefined || mappedStatus !== undefined) {
            runtime.applyWarehouseVisuals(entity.entityId, {
              ...parsedWarehouse.data,
              ...(doorOpenDeg !== undefined ? { doorOpenDeg } : {}),
              ...(mappedStatus !== undefined ? { status: mappedStatus } : {})
            });
          } else {
            runtime.applyWarehouseVisuals(entity.entityId, undefined);
          }
        } else {
          runtime.applyWarehouseVisuals(entity.entityId, undefined);
        }
      }
    } else {
      if (candidates.length > 0 || partlyQueriedEntities.has(entity.entityId)) {
        entityVisualStatus = 'unknown';
      }
      if (isServerRack) {
        runtime.applyWarehouseVisuals(entity.entityId, undefined);
      }
    }

    runtime.setTransientTransform(entity.entityId, transform);
    runtime.applyReplayVisualState(entity.entityId, entityVisualStatus);
  }

  const elapsedSec = Math.max(0, (time - dataset.query.startUtcMs) / 1000);
  runtime.scrubAnimations(elapsedSec);

  await Promise.all(generatedUpdates);
  if (shownScene.entities.some((entity) => entity.kind === 'model-generator')) warnings.push('生成模型仅依据来源、坐标和有效期均可确认的历史快照显示。');
  if (shownScene.entities.some((entity) => entity.kind === 'model' && (typeof entity.parameters.scriptAssetId === 'string' || entity.parameters.__twinHistoryScript !== undefined))) warnings.push('模型脚本源码和历史输出未写入历史场景；回放不执行脚本，显示场景基准参数。');
  if (shownScene.entities.some((entity) => entity.kind === 'poi' || entity.kind === 'location-marker')) warnings.push('场景标记和定位线框在非 100% 显示缩放下可能出现位置偏差。');
  for (const entity of shownScene.entities) {
    const details = runtime.getDxfInfo(entity.entityId)?.warnings ?? [];
    if (details.length) warnings.push(`${entity.name}：${details.join('；')}`);
    const incompatible = runtime.getModelParameterWarnings(entity.entityId);
    if (incompatible.length) warnings.push(`${entity.name}：模型参数不兼容（${incompatible.join('、')}），已使用默认值。`);
  }
  if (!ringBufferMode) {
    warnings.push(historyBaselineWarning(state.checkpoint, state.invalidCheckpointEntries));
  }
  if (state.coverage !== 'recorded') warnings.push(state.coverage === 'gap' ? '当前时点存在数据缺口，设备状态可能未知。' : '记录覆盖未知，不能推断未记录的设备状态。');
  if (state.versionMissingReason) warnings.push(state.versionMissingReason);
  if (version && display.unavailable.has(version.sceneVersionId) && usingCurrent) warnings.push('历史版本所需资源不可用，当前场景仅作为降级画面。');
  if (usingCurrent) warnings.push('当前场景的默认位置不代表历史设备位置。');
  return {
    timeUtcMs: time,
    sceneVersionId: usingCurrent ? null : version!.sceneVersionId,
    fidelity: usingCurrent ? 'current-scene' : 'full',
    devices,
    warnings
  };
}
