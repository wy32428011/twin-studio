import { useEffect, useRef, useState } from 'react';
import { Alert, App as AntApplication, Button, Form, Input, Modal, Select, Switch, Tabs } from 'antd';
import type { BakeSceneInventory, SceneRuntimeApi } from '@shared/engine';
import { BAKE_CHUNK_LIMIT, BAKE_INPUT_LIMIT, bakeSourceFingerprint, type BakeRequest } from '@shared/bake';
import type {
  BakeCandidateResult,
  BakeProgress,
  BakeSystemCapacity,
  BlenderDeviceReport,
  BlenderInstallation,
  LightingCategory,
  ProjectAsset,
  SceneDocument,
  SceneLightingSettings
} from '@shared/types';
import { LightingSchema } from '@shared/schema';
import { compileLighting } from '@engine/capabilities';
import { BridgeError, bridge, unwrap, useAppStore, waitForMutations } from '../../store/app';
import { editScene, waitForEditorOperations } from './sceneOps';
import { createSceneHistoryEntry } from './sceneHistory';
import { getRuntime } from './runtimeRef';
import './editor-panels.css';

export interface BakeModalProps {
  open: boolean;
  onClose(): void;
}

interface BakeEstimate {
  inventory: BakeSceneInventory;
  capacity: BakeSystemCapacity;
  resolution: number;
  samples: number;
}

interface BakeJob {
  request: BakeRequest;
  controller: AbortController;
  registered: boolean;
  retainedStage: string | null;
}

interface BakeReview {
  job: BakeJob;
  result: BakeCandidateResult;
  runtime: SceneRuntimeApi;
  previousScene: SceneDocument;
  assets: ProjectAsset[];
  selection: string[];
  outcome: 'pending' | 'applied' | 'rejected';
}

export function formatBytes(value: bigint): string {
  const unit = value >= 1024n ** 3n ? 1024n ** 3n : 1024n ** 2n;
  const hundredths = (value * 100n + unit / 2n) / unit;
  return `${hundredths / 100n}.${String(hundredths % 100n).padStart(2, '0')} ${unit === 1024n ** 3n ? 'GiB' : 'MiB'}`;
}

const categories: Array<{ value: LightingCategory; label: string }> = [
  { value: 'static', label: '静态对象' },
  { value: 'dynamic', label: '动态设备' },
  { value: 'excluded', label: '不参与阴影与烘焙' }
];

export function BakeModal({ open, onClose }: BakeModalProps) {
  const { message } = AntApplication.useApp();
  const scene = useAppStore((state) => state.scene);
  const assets = useAppStore((state) => state.assets);
  const session = useAppStore((state) => state.session);
  const dirty = useAppStore((state) => state.dirty);
  const sceneUnavailable = useAppStore((state) =>
    Boolean(state.runtimeError || state.runtimeLoading || state.operationPending || state.transformDragging || state.saving)
  );
  const contextUnavailable = useAppStore((state) => state.contextState !== 'ready');
  const readOnly = (session?.readOnly ?? true) || contextUnavailable;

  const [lightingDraft, setLightingDraft] = useState<SceneLightingSettings | null>(null);
  const [applyingRules, setApplyingRules] = useState(false);
  const [lightingTarget, setLightingTarget] = useState('environment');
  const [lightingPart, setLightingPart] = useState('');
  const [blender, setBlender] = useState<BlenderInstallation | null>(null);
  const [blenderAction, setBlenderAction] = useState<'load' | 'choose' | 'check' | 'devices' | 'clear' | null>(null);
  const [blenderDevices, setBlenderDevices] = useState<BlenderDeviceReport | null>(null);
  const [blenderError, setBlenderError] = useState<string | null>(null);
  const [bakeResolution, setBakeResolution] = useState(2048);
  const [bakeSamples, setBakeSamples] = useState(64);
  const [bakeEstimate, setBakeEstimate] = useState<BakeEstimate | null>(null);
  const [bakeError, setBakeError] = useState<string | null>(null);
  const [bakeBusy, setBakeBusy] = useState(false);
  const [bakeProgress, setBakeProgress] = useState<BakeProgress | null>(null);
  const [bakeTaskError, setBakeTaskError] = useState<string | null>(null);
  const [bakeReview, setBakeReview] = useState<BakeReview | null>(null);
  const [bakeReviewBusy, setBakeReviewBusy] = useState(false);
  const [bakeDevice, setBakeDevice] = useState<BakeRequest['device']>('CPU');

  const bakeJob = useRef<BakeJob | null>(null);
  const bakeReviewAction = useRef(false);
  const blenderRequest = useRef(0);
  const bakeRequest = useRef(0);
  const blenderBusy = blenderAction !== null;

  useEffect(() => {
    if (!window.twinStudio) return;
    return window.twinStudio.lighting.onBakeProgress((progress) => {
      if (bakeJob.current?.request.jobId === progress.jobId) setBakeProgress(progress);
    });
  }, []);

  useEffect(() => {
    bakeRequest.current += 1;
    setBakeEstimate(null);
    setBakeError(null);
    setBakeBusy(false);
    return () => {
      bakeRequest.current += 1;
    };
  }, [open, scene, assets, session, sceneUnavailable, lightingDraft, bakeResolution, bakeSamples, blender]);

  useEffect(() => {
    if (!open) return;
    const request = ++blenderRequest.current;
    setBlenderAction('load');
    setBlender(null);
    setBlenderDevices(null);
    setBakeDevice('CPU');
    setBlenderError(null);
    void (async () => {
      try {
        const installation = unwrap(await bridge().lighting.getBlender());
        if (blenderRequest.current === request) setBlender(installation);
      } catch (error) {
        if (blenderRequest.current === request) {
          setBlenderError(
            error instanceof BridgeError && error.detail
              ? `${error.message} ${error.detail}`
              : error instanceof Error
                ? error.message
                : '无法读取 Blender 配置。'
          );
        }
      } finally {
        if (blenderRequest.current === request) setBlenderAction(null);
      }
    })();
    return () => {
      blenderRequest.current += 1;
    };
  }, [open]);

  useEffect(() => {
    if (open && scene) {
      setLightingDraft(structuredClone(scene.lighting));
      setLightingTarget('environment');
      setLightingPart('');
      setBakeTaskError(null);
    }
  }, [open, scene?.sceneId]);

  if (!scene || (!open && !bakeReview)) return null;
  const lighting = lightingDraft ?? scene.lighting;

  const hasUnappliedRuleDraft =
    JSON.stringify(lighting.rules) !== JSON.stringify(scene.lighting.rules) ||
    JSON.stringify(lighting.overrides) !== JSON.stringify(scene.lighting.overrides);

  async function configureBlender(action: 'choose' | 'check' | 'devices' | 'clear') {
    if (blenderBusy || bakeJob.current) return;
    const request = ++blenderRequest.current;
    setBlenderAction(action);
    setBlenderDevices(null);
    setBakeDevice('CPU');
    setBlenderError(null);
    try {
      if (action === 'clear') {
        unwrap(await bridge().lighting.clearBlender());
        if (blenderRequest.current === request) setBlender(null);
      } else if (action === 'devices') {
        const devices = unwrap(await bridge().lighting.detectDevices());
        if (blenderRequest.current === request) setBlenderDevices(devices);
      } else {
        const installation = unwrap(
          await (action === 'choose' ? bridge().lighting.chooseBlender() : bridge().lighting.checkBlender())
        );
        if (installation && blenderRequest.current === request) setBlender(installation);
      }
    } catch (error) {
      if (blenderRequest.current === request) {
        setBlenderError(
          error instanceof BridgeError && error.detail
            ? `${error.message} ${error.detail}`
            : error instanceof Error
              ? error.message
              : 'Blender 操作未完成。'
        );
      }
    } finally {
      if (blenderRequest.current === request) setBlenderAction(null);
    }
  }

  function updateLightingDraft(change: (draft: SceneLightingSettings) => void) {
    if (bakeJob.current) return;
    setLightingDraft((current) => {
      const base = current ?? scene?.lighting;
      if (!base) return current;
      const next = structuredClone(base);
      change(next);
      return next;
    });
  }

  const environmentAsset = assets.find((asset) => asset.assetId === scene.environment.modelAssetId);
  const runtime = getRuntime();
  const lightingTargets = [
    { key: 'environment', entityId: null, name: environmentAsset?.name ?? '环境模型', kind: 'environment' },
    ...scene.entities.map((entity) => ({
      key: entity.entityId,
      entityId: entity.entityId,
      name: entity.name,
      kind: entity.kind
    }))
  ];
  const selectedTarget = lightingTargets.find((target) => target.key === lightingTarget) ?? lightingTargets[0];
  const partCache = new Map<string, ReturnType<NonNullable<typeof runtime>['getLightingParts']>>();
  function partsFor(entityId: string | null) {
    const key = entityId ?? 'environment';
    if (!partCache.has(key)) {
      const available = runtime?.getLightingParts(entityId) ?? [];
      partCache.set(key, available);
    }
    return partCache.get(key)!;
  }
  const selectedParts = partsFor(selectedTarget.entityId);
  const selectedPart = selectedParts.find((part) => part.path === lightingPart);
  const selectedOverride = lighting.overrides.find(
    (item) => item.entityId === selectedTarget.entityId && item.partPath === (selectedPart?.path ?? null)
  );
  const effectiveLighting = compileLighting(lighting)(selectedTarget, selectedPart);
  const partVersions = new Map<string, Map<string, string>>();
  const staleOverrides = lighting.overrides.filter((item) => {
    if (item.partPath === null) return false;
    const key = item.entityId ?? 'environment';
    if (!partVersions.has(key)) {
      partVersions.set(key, new Map(partsFor(item.entityId).map((part) => [part.path, part.assetVersion])));
    }
    return partVersions.get(key)!.get(item.partPath) !== item.assetVersion;
  });
  const staleOverrideKeys = new Set(staleOverrides.map((item) => `${item.entityId ?? 'environment'}:${item.partPath}`));

  function setLightingOverride(value: LightingCategory | 'inherit') {
    updateLightingDraft((draft) => {
      const partPath = selectedPart?.path ?? null;
      draft.overrides = draft.overrides.filter(
        (item) => item.entityId !== selectedTarget.entityId || item.partPath !== partPath
      );
      if (value !== 'inherit') {
        draft.overrides.push({
          entityId: selectedTarget.entityId,
          partPath,
          assetVersion: selectedPart?.assetVersion ?? null,
          category: value
        });
      }
    });
  }

  async function applyLightingRules() {
    if (readOnly || bakeJob.current || !lightingDraft) return;
    const checkedLighting = LightingSchema.safeParse(lightingDraft);
    if (!checkedLighting.success) {
      void message.warning(checkedLighting.error.issues[0]?.message ?? '光照分类规则无效');
      return;
    }
    if (staleOverrides.length) {
      void message.warning('存在失效的模型部件例外，请先移除或恢复原资源。');
      return;
    }
    setApplyingRules(true);
    try {
      await editScene(
        (draft) => {
          draft.lighting.rules = structuredClone(checkedLighting.data.rules);
          draft.lighting.overrides = structuredClone(checkedLighting.data.overrides);
        },
        (_before, after) => {
          const activeRuntime = getRuntime();
          if (!activeRuntime) throw new Error('三维场景尚未就绪');
          activeRuntime.setLighting(after.lighting);
        }
      );
      void message.success('分类规则与例外已应用，请保存场景后参与烘焙');
    } catch (error) {
      void message.error(error instanceof Error ? error.message : '无法应用分类规则');
    } finally {
      setApplyingRules(false);
    }
  }

  async function estimateBakeBudget() {
    if (bakeBusy || !session || !scene) return;
    if (hasUnappliedRuleDraft) {
      setBakeError('请先应用分类规则与例外，再重新预检。');
      return;
    }
    const current = useAppStore.getState();
    const activeRuntime = getRuntime();
    if (
      current.scene !== scene ||
      current.assets !== assets ||
      current.session !== session ||
      current.page !== 'editor' ||
      current.runtimeError ||
      current.runtimeLoading ||
      current.operationPending ||
      current.transformDragging ||
      current.saving ||
      !activeRuntime
    ) {
      setBakeError('场景正在更新、加载失败或尚未就绪，请处理后重试。');
      return;
    }
    const request = ++bakeRequest.current;
    setBakeBusy(true);
    setBakeError(null);
    setBakeEstimate(null);
    try {
      const inventory = activeRuntime.getBakeSceneInventory(scene.sceneId);
      const capacity = unwrap(await bridge().lighting.getBakeCapacity(session.project.projectId));
      const latest = useAppStore.getState();
      if (request !== bakeRequest.current) return;
      if (
        latest.scene !== scene ||
        latest.assets !== assets ||
        latest.session !== session ||
        latest.page !== 'editor' ||
        getRuntime() !== activeRuntime ||
        latest.runtimeError ||
        latest.runtimeLoading ||
        latest.operationPending ||
        latest.transformDragging ||
        latest.saving
      ) {
        throw new Error('预检期间场景已变化，请重新预检。');
      }
      setBakeEstimate({ inventory, capacity, resolution: bakeResolution, samples: bakeSamples });
    } catch (error) {
      if (request === bakeRequest.current) {
        setBakeError(
          error instanceof BridgeError && error.detail
            ? `${error.message} ${error.detail}`
            : error instanceof Error
              ? error.message
              : '无法预检烘焙预算。'
        );
      }
    } finally {
      if (request === bakeRequest.current) setBakeBusy(false);
    }
  }

  async function clearBakeResult() {
    if (readOnly || bakeJob.current || !scene || !Object.keys(scene.lighting.bake).length) return;
    try {
      await editScene(
        (draft) => {
          draft.lighting.bake = {};
        },
        async (_before, after) => {
          const current = useAppStore.getState();
          const activeRuntime = getRuntime();
          if (!activeRuntime) throw new Error('三维场景尚未就绪。');
          const selection = [...current.selectedIds];
          await activeRuntime.load({ ...after, camera: activeRuntime.captureCamera() }, current.assets);
          activeRuntime.setSelection(selection);
          useAppStore.getState().setSelectedIds(selection);
        }
      );
      setLightingDraft((current) => (current ? { ...current, bake: {} } : current));
      void message.success('已移除烘焙结果，请保存场景。');
    } catch (error) {
      setBakeTaskError(error instanceof Error ? error.message : '无法移除烘焙结果。');
    }
  }

  async function startBake() {
    const state = useAppStore.getState();
    const currentScene = state.scene;
    const currentSession = state.session;
    const currentRuntime = getRuntime();
    if (bakeJob.current || !currentScene || !currentSession || !currentRuntime || !blender || blenderBusy) return;
    if (
      state.page !== 'editor' ||
      currentSession.readOnly ||
      state.dirty ||
      state.runtimeError ||
      state.runtimeLoading ||
      state.operationPending ||
      state.transformDragging ||
      state.saving ||
      hasUnappliedRuleDraft
    ) {
      setBakeTaskError('请先应用设置并保存场景，等待当前操作结束后再烘焙。');
      return;
    }
    const projectId = currentSession.project.projectId;
    let request: BakeRequest;
    try {
      request = {
        jobId: crypto.randomUUID(),
        projectId,
        sceneId: currentScene.sceneId,
        sceneRevision: currentScene.revision,
        sourceHash: bakeSourceFingerprint(currentScene, state.assets),
        resolution: bakeResolution,
        samples: bakeSamples,
        device: bakeDevice
      };
    } catch (error) {
      setBakeTaskError(error instanceof Error ? error.message : '无法确定烘焙输入。');
      return;
    }
    const job: BakeJob = { request, controller: new AbortController(), registered: false, retainedStage: null };
    bakeJob.current = job;
    setBakeTaskError(null);
    setBakeProgress({
      projectId,
      sceneId: currentScene.sceneId,
      jobId: request.jobId,
      phase: 'preparing',
      completed: 0,
      total: 1
    });
    useAppStore.getState().setOperationPending(true);
    let candidate: BakeCandidateResult | null = null;
    let candidateAssets: ProjectAsset[] = state.assets;
    let previewed = false;
    let reviewing = false;
    try {
      await Promise.all([waitForEditorOperations(), waitForMutations()]);
      const latest = useAppStore.getState();
      if (
        latest.scene !== currentScene ||
        latest.assets !== state.assets ||
        latest.session !== currentSession ||
        getRuntime() !== currentRuntime ||
        job.controller.signal.aborted
      ) {
        throw new Error('场景已变化或任务已取消，未开始烘焙。');
      }
      unwrap(await bridge().lighting.beginBake(request));
      job.registered = true;
      const input = await currentRuntime.prepareBakeSceneInput(
        currentScene.sceneId,
        BAKE_INPUT_LIMIT,
        job.controller.signal
      );
      if (
        input.sourceHash !== request.sourceHash ||
        useAppStore.getState().scene !== currentScene ||
        getRuntime() !== currentRuntime
      ) {
        throw new Error('运行场景与保存的烘焙输入不一致。');
      }
      unwrap(
        await bridge().lighting.prepareBakeUpload(projectId, request.jobId, {
          worldColor: input.worldColor,
          targets: input.targets,
          size: input.glb.byteLength,
          geometryBytes: input.geometryBytes,
          maxTextureSize: input.maxTextureSize
        })
      );
      for (let offset = 0; offset < input.glb.byteLength; offset += BAKE_CHUNK_LIMIT) {
        if (job.controller.signal.aborted) throw new Error('烘焙已取消。');
        const bytes = new Uint8Array(input.glb, offset, Math.min(BAKE_CHUNK_LIMIT, input.glb.byteLength - offset)).slice();
        unwrap(await bridge().lighting.appendBakeChunk(projectId, request.jobId, offset, bytes));
      }
      candidate = unwrap(await bridge().lighting.finishBake(projectId, request.jobId));
      candidateAssets = unwrap(await bridge().assets.list(projectId));
      const beforePreview = useAppStore.getState();
      if (
        beforePreview.scene !== currentScene ||
        beforePreview.session !== currentSession ||
        getRuntime() !== currentRuntime
      ) {
        throw new Error('候选产物已保存，但场景已变化，未应用结果。');
      }
      useAppStore.getState().setAssets(candidateAssets);
      const selection = [...beforePreview.selectedIds];
      currentRuntime.setTool('select');
      await currentRuntime.load({ ...candidate.scene, camera: currentRuntime.captureCamera() }, candidateAssets);
      previewed = true;
      currentRuntime.setSelection(selection);
      useAppStore.getState().setSelectedIds(selection);
      if (currentRuntime.getBakeStatus().state !== 'ready') throw new Error('候选烘焙未能在当前视口中加载。');
      useAppStore.getState().setRuntimeError(null);
      setBakeReview({
        job,
        result: candidate,
        runtime: currentRuntime,
        previousScene: currentScene,
        assets: candidateAssets,
        selection,
        outcome: 'pending'
      });
      reviewing = true;
      onClose();
    } catch (error) {
      if (candidate && previewed && getRuntime() === currentRuntime) {
        try {
          await currentRuntime.load({ ...currentScene, camera: currentRuntime.captureCamera() }, candidateAssets);
          currentRuntime.setSelection(state.selectedIds);
          useAppStore.getState().setSelectedIds(state.selectedIds);
          useAppStore.getState().setRuntimeError(null);
        } catch (restoreError) {
          useAppStore
            .getState()
            .setRuntimeError(
              restoreError instanceof Error ? `无法恢复原场景：${restoreError.message}` : '无法恢复原场景。'
            );
        }
      } else if (candidate && getRuntime() === currentRuntime) {
        useAppStore.getState().setRuntimeError(null);
      }
      let acknowledgementError: string | null = null;
      if (candidate) {
        try {
          unwrap(await bridge().lighting.acknowledgeBake(projectId, request.jobId));
        } catch (ackError) {
          acknowledgementError = ackError instanceof Error ? ackError.message : '无法确认烘焙任务状态。';
          setBakeReview({
            job,
            result: candidate,
            runtime: currentRuntime,
            previousScene: currentScene,
            assets: candidateAssets,
            selection: [...state.selectedIds],
            outcome: 'rejected'
          });
          reviewing = true;
          onClose();
        }
      } else if (job.registered) {
        try {
          const cancelled = unwrap(await bridge().lighting.cancelBake(projectId, request.jobId));
          job.retainedStage ??= cancelled.retainedStage;
        } catch {
          /* 保留原始失败信息 */
        }
      }
      const reason =
        error instanceof BridgeError && error.detail
          ? `${error.message} ${error.detail}`
          : error instanceof Error
            ? error.message
            : '烘焙任务未完成。';
      const retained =
        job.retainedStage && !reason.includes(job.retainedStage) ? ` 暂存目录已保留：${job.retainedStage}` : '';
      setBakeTaskError(
        `${reason}${candidate ? ' 候选资源已保留，可在资源面板中查看。' : ''}${retained}${acknowledgementError ? ` ${acknowledgementError}，请重试确认。` : ''}`
      );
    } finally {
      if (!reviewing) {
        bakeJob.current = null;
        setBakeProgress(null);
        useAppStore.getState().setOperationPending(false);
        if (getRuntime() === currentRuntime) currentRuntime.setTool(useAppStore.getState().tool);
      }
    }
  }

  async function cancelBake() {
    const job = bakeJob.current;
    if (!job) return;
    try {
      const result = unwrap(await bridge().lighting.cancelBake(job.request.projectId, job.request.jobId));
      if (result.status === 'committing') {
        setBakeTaskError('候选资源正在保存，当前阶段不能取消。');
        return;
      }
      job.retainedStage = result.retainedStage;
      if (result.retainedStage) setBakeTaskError(`烘焙已取消，暂存目录已保留：${result.retainedStage}`);
      job.controller.abort();
    } catch (error) {
      setBakeTaskError(error instanceof Error ? error.message : '无法取消烘焙任务。');
    }
  }

  async function finishBakeReview(apply: boolean) {
    const review = bakeReview;
    if (!review || bakeReviewAction.current) return;
    bakeReviewAction.current = true;
    setBakeReviewBusy(true);
    setBakeTaskError(null);
    try {
      const current = useAppStore.getState();
      if (
        review.outcome === 'pending' &&
        apply &&
        (current.scene !== review.previousScene ||
          current.session?.project.projectId !== review.job.request.projectId ||
          getRuntime() !== review.runtime)
      ) {
        throw new Error('场景已变化，不能应用烘焙候选。');
      }
      let outcome = review.outcome;
      if (apply && outcome === 'pending') {
        const selection = current.selectedIds.filter((id) =>
          review.result.scene.entities.some((entity) => entity.entityId === id)
        );
        const entry = createSceneHistoryEntry(review.previousScene, review.result.scene, review.selection, selection);
        const saved = unwrap(
          await bridge().scenes.save(
            review.job.request.projectId,
            review.result.scene,
            review.previousScene.revision
          )
        );
        useAppStore.setState((latest) => ({
          scene: saved,
          assets: review.assets,
          dirty: false,
          savedFingerprint: JSON.stringify(saved),
          editVersion: latest.editVersion + 1,
          undoStack: entry ? [...latest.undoStack.slice(-99), entry] : latest.undoStack,
          redoStack: [],
          runtimeError: null
        }));
        review.runtime.setSelection(selection);
        outcome = 'applied';
        setBakeReview({ ...review, outcome });
      } else if (!apply && outcome === 'pending') {
        if (
          current.scene &&
          current.session?.project.projectId === review.job.request.projectId &&
          getRuntime() === review.runtime
        ) {
          const selection = current.selectedIds.filter((id) =>
            current.scene!.entities.some((entity) => entity.entityId === id)
          );
          await review.runtime.load({ ...current.scene, camera: review.runtime.captureCamera() }, current.assets);
          review.runtime.setSelection(selection);
          useAppStore.getState().setSelectedIds(selection);
          useAppStore.getState().setRuntimeError(null);
        }
        outcome = 'rejected';
        setBakeReview({ ...review, outcome });
      }
      unwrap(await bridge().lighting.acknowledgeBake(review.job.request.projectId, review.job.request.jobId));
      setBakeReview(null);
      bakeJob.current = null;
      setBakeProgress(null);
      useAppStore.getState().setOperationPending(false);
      if (getRuntime() === review.runtime) review.runtime.setTool(useAppStore.getState().tool);
      if (outcome === 'applied') void message.success('已应用并保存候选烘焙，请继续检查实际光照。');
      else void message.info('原场景保持不变；候选资源保留在资源面板的烘焙分类。');
    } catch (error) {
      setBakeTaskError(
        error instanceof BridgeError && error.detail
          ? `${error.message} ${error.detail}`
          : error instanceof Error
            ? error.message
            : '无法处理烘焙候选。'
      );
    } finally {
      bakeReviewAction.current = false;
      setBakeReviewBusy(false);
    }
  }

  const estimatedMaps = bakeEstimate
    ? bakeEstimate.inventory.staticMeshes - bakeEstimate.inventory.unestimatedStaticMeshes
    : 0;
  const estimatedTexels = bakeEstimate ? BigInt(estimatedMaps) * BigInt(bakeEstimate.resolution) ** 2n : 0n;
  const bakePhases: Record<BakeProgress['phase'], string> = {
    preparing: '准备场景',
    uploading: '传输场景',
    import: '导入 Blender',
    unwrap: '展开 UV',
    bake: '计算间接光',
    validating: '校验产物',
    committing: '保存候选资源'
  };
  const backendOptions = [...new Set(blenderDevices?.devices.map((device) => device.backend) ?? [])];
  const bakeStatus = getRuntime()?.getBakeStatus();

  const overviewTab = (
    <div>
      <section>
        <h3>Blender 与 Cycles 烘焙</h3>
        <Alert
          type="warning"
          showIcon
          title="烘焙结果需人工检查"
          description="候选结果受场景、Blender 版本及设备影响，只有确认后才写入场景；设备错误可能未被 Blender 完整报告。"
        />
        <p className="dialog-hint">
          仅静态网格和静态灯光参与；天空贴图照明、半球光及矩形面光等尚不支持。动态和排除对象不参与间接光计算。
        </p>
        <p className="dialog-hint">
          选择可信的 Blender 4 或更高版本。检测会运行所选程序；程序名及版本输出不能证明其来源。
        </p>
        {blender ? (
          <div className="blender-configuration">
            <strong>上次检测：{blender.version}</strong>
            <div className="blender-path">{blender.executablePath}</div>
            <div className="blender-digest">SHA-256：{blender.sha256}</div>
            <p className="dialog-hint">配置仅保存在本机；程序更新后需重新选择并确认。</p>
          </div>
        ) : (
          <p className="dialog-hint">尚未配置 Blender。</p>
        )}
        <div className="button-row">
          <Button
            disabled={blenderBusy || Boolean(bakeProgress)}
            loading={blenderAction === 'choose'}
            onClick={() => void configureBlender('choose')}
          >
            选择程序
          </Button>
          <Button
            disabled={blenderBusy || Boolean(bakeProgress) || !blender}
            loading={blenderAction === 'check'}
            onClick={() => void configureBlender('check')}
          >
            重新检测
          </Button>
          <Button
            disabled={blenderBusy || Boolean(bakeProgress) || !blender}
            loading={blenderAction === 'devices'}
            onClick={() => void configureBlender('devices')}
          >
            查询设备
          </Button>
          <Button
            disabled={blenderBusy || Boolean(bakeProgress) || !blender}
            onClick={() => void configureBlender('clear')}
          >
            清除配置
          </Button>
        </div>
        {blenderDevices &&
          (blenderDevices.cyclesAvailable ? (
            <div className="blender-devices">
              <strong>Blender 报告的 GPU</strong>
              {blenderDevices.devices.length ? (
                <ul>
                  {blenderDevices.devices.map((device, index) => (
                    <li key={`${device.backend}-${index}`}>
                      {device.name}（{device.backend}）
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="dialog-hint">未报告 GPU；未能查询的后端不代表没有设备。</p>
              )}
              <p className="dialog-hint">
                未能查询：
                {blenderDevices.backends
                  .filter((backend) => !backend.queried)
                  .map((backend) => backend.backend)
                  .join('、') || '无'}
                。设备结果不保证烘焙可用，显存尚未检测。
              </p>
            </div>
          ) : (
            <Alert
              className="settings-alert"
              type="warning"
              showIcon
              title="无法查询 Cycles 设备"
              description="当前 Blender 未暴露可用的 Cycles 设备查询接口，不能据此判断是否存在 GPU。"
            />
          ))}
        {blenderError && (
          <Alert className="settings-alert" type="error" showIcon title="Blender 配置未完成" description={blenderError} />
        )}
      </section>

      <section className="bake-budget">
        <h3>预算预检与执行</h3>
        <Form layout="vertical" disabled={Boolean(bakeProgress)}>
          <div className="settings-grid">
            <Form.Item label="贴图分辨率">
              <Select<number>
                aria-label="烘焙预检贴图分辨率"
                value={bakeResolution}
                onChange={setBakeResolution}
                options={[512, 1024, 2048, 4096].map((value) => ({ value, label: `${value} × ${value}` }))}
              />
            </Form.Item>
            <Form.Item label="每像素采样数">
              <Select<number>
                aria-label="烘焙预检采样数"
                value={bakeSamples}
                onChange={setBakeSamples}
                options={[32, 64, 128, 256].map((value) => ({ value, label: `${value} 次` }))}
              />
            </Form.Item>
            <Form.Item label="计算设备">
              <Select<BakeRequest['device']>
                aria-label="烘焙计算设备"
                value={bakeDevice}
                onChange={setBakeDevice}
                options={[{ value: 'CPU', label: 'CPU' }, ...backendOptions.map((value) => ({ value, label: value }))]}
              />
            </Form.Item>
          </div>
        </Form>
        {hasUnappliedRuleDraft && (
          <Alert
            className="settings-alert"
            type="info"
            showIcon
            title="请先应用分类规则"
            description="预检和烘焙只读取已应用到当前场景的光照分类规则。"
            action={
              <Button size="small" loading={applyingRules} onClick={() => void applyLightingRules()}>
                应用规则
              </Button>
            }
          />
        )}
        {dirty && (
          <Alert
            className="settings-alert"
            type="info"
            showIcon
            title="请先保存场景"
            description="烘焙仅使用已保存的场景与资源版本。"
          />
        )}
        {sceneUnavailable && !bakeProgress && (
          <Alert
            className="settings-alert"
            type="warning"
            showIcon
            title="场景尚未就绪"
            description="请先完成场景更新，或处理场景加载错误。"
          />
        )}
        {bakeStatus && bakeStatus.state !== 'none' && bakeStatus.state !== 'ready' && (
          <Alert className="settings-alert" type="warning" showIcon title="当前烘焙状态" description={bakeStatus.message} />
        )}
        <p className="dialog-hint">
          预检读取当前已加载场景和项目卷的空间快照，不修改场景或资源；上述分辨率与采样数也用于本次烘焙。
        </p>
        <div className="button-row">
          <Button
            loading={bakeBusy}
            disabled={
              hasUnappliedRuleDraft ||
              sceneUnavailable ||
              !session ||
              blenderAction === 'load' ||
              Boolean(bakeProgress)
            }
            onClick={() => void estimateBakeBudget()}
          >
            预检预算
          </Button>
          {!bakeProgress ? (
            <Button
              type="primary"
              disabled={
                readOnly ||
                dirty ||
                hasUnappliedRuleDraft ||
                sceneUnavailable ||
                !blender ||
                blenderBusy ||
                (bakeDevice !== 'CPU' && !backendOptions.includes(bakeDevice))
              }
              onClick={() => void startBake()}
            >
              生成烘焙候选
            </Button>
          ) : (
            <Button disabled={bakeProgress.phase === 'committing'} onClick={() => void cancelBake()}>
              取消烘焙
            </Button>
          )}
          {Object.keys(scene.lighting.bake).length > 0 && (
            <Button
              disabled={readOnly || sceneUnavailable || Boolean(bakeProgress)}
              onClick={() => void clearBakeResult()}
            >
              移除烘焙结果
            </Button>
          )}
        </div>
        {bakeProgress && (
          <p className="dialog-hint" role="status" aria-live="polite">
            {bakePhases[bakeProgress.phase]}：{bakeProgress.completed} / {bakeProgress.total}
          </p>
        )}
        {bakeTaskError && (
          <Alert className="settings-alert" type="error" showIcon title="烘焙任务未完成" description={bakeTaskError} />
        )}
        {bakeError && (
          <Alert className="settings-alert" type="error" showIcon title="预算预检未完成" description={bakeError} />
        )}
        {bakeEstimate && (
          <div className="bake-budget-result">
            <Alert
              className="settings-alert"
              type="warning"
              showIcon
              title="无法判定实际烘焙是否可运行"
              description="显存、Blender 中间缓存、最终贴图布局、烘焙耗时和峰值内存均未知；以下仅为指定假设下的估算。"
            />
            <div className="bake-budget-summary">
              <div>
                静态网格：<strong>{bakeEstimate.inventory.staticMeshes}</strong>（可按单网格估算 {estimatedMaps}）
              </div>
              <div>
                动态 / 排除网格：
                <strong>
                  {bakeEstimate.inventory.dynamicMeshes} / {bakeEstimate.inventory.excludedMeshes}
                </strong>
              </div>
              <div>
                静态原始三角面：<strong>{bakeEstimate.inventory.staticTriangles.toLocaleString()}</strong>
              </div>
              <div>
                贴图像素 × 采样数：<strong>{(estimatedTexels * BigInt(bakeEstimate.samples)).toLocaleString()}</strong>
              </div>
              <div>
                假设贴图内存合计：<strong>{formatBytes(estimatedTexels * 16n)}</strong>
              </div>
              <div>
                系统可用 / 总内存：
                <strong>
                  {formatBytes(BigInt(bakeEstimate.capacity.freeMemoryBytes))} /{' '}
                  {formatBytes(BigInt(bakeEstimate.capacity.totalMemoryBytes))}
                </strong>
              </div>
              <div>
                项目卷可用空间：
                <strong>
                  {bakeEstimate.capacity.projectAvailableBytes === null
                    ? '未知'
                    : formatBytes(BigInt(bakeEstimate.capacity.projectAvailableBytes))}
                </strong>
              </div>
              <div>
                Blender：
                <strong>{blenderError ? '配置未确认' : blender ? '已配置，本次未复检' : '尚未配置'}</strong>
              </div>
            </div>
            {bakeEstimate.inventory.staticMeshes === 0 && (
              <Alert
                className="settings-alert"
                type="info"
                showIcon
                title="没有启用显示的静态网格"
                description={
                  readOnly
                    ? '当前项目为只读；需要在可编辑项目中设置静态分类。'
                    : '可在分类规则或对象与部件中设置静态分类。'
                }
              />
            )}
            {bakeEstimate.inventory.unestimatedStaticMeshes > 0 && (
              <Alert
                className="settings-alert"
                type="warning"
                showIcon
                title={`${bakeEstimate.inventory.unestimatedStaticMeshes} 个静态网格未计入贴图及三角面估算`}
                description="实例化或缺少可计数几何的网格需要在实际烘焙时单独处理。"
              />
            )}
            {bakeEstimate.inventory.animatedStaticMeshes > 0 && (
              <Alert
                className="settings-alert"
                type="warning"
                showIcon
                title={`${bakeEstimate.inventory.animatedStaticMeshes} 个静态网格需要确认动画或变形状态`}
                description="所属模型含动画轨道，或网格使用蒙皮、形变；轨道不一定作用于该网格，实际烘焙前仍需确认姿态。"
              />
            )}
            {bakeEstimate.capacity.projectSpaceError && (
              <Alert
                className="settings-alert"
                type="warning"
                showIcon
                title="无法读取项目卷可用空间"
                description={bakeEstimate.capacity.projectSpaceError}
              />
            )}
          </div>
        )}
      </section>
    </div>
  );

  const rulesTab = (
    <Form layout="vertical" disabled={readOnly || Boolean(bakeProgress)}>
      <div className="lighting-section-heading">
        <div>
          <h3>分类规则</h3>
          <p className="dialog-hint">从上到下应用首条匹配规则；对象和部件例外优先。</p>
        </div>
        <div className="button-row">
          <Button
            disabled={readOnly || Boolean(bakeProgress)}
            onClick={() =>
              updateLightingDraft((draft) => {
                draft.rules.push({
                  ruleId: crypto.randomUUID(),
                  name: `规则 ${draft.rules.length + 1}`,
                  enabled: true,
                  field: 'name',
                  value: '',
                  category: 'static'
                });
              })
            }
          >
            添加规则
          </Button>
          {hasUnappliedRuleDraft && (
            <Button type="primary" loading={applyingRules} onClick={() => void applyLightingRules()}>
              应用分类规则
            </Button>
          )}
        </div>
      </div>
      {lighting.rules.length === 0 && <p className="dialog-hint">尚无规则；对象默认按动态设备处理。</p>}
      <div className="lighting-rule-list">
        {lighting.rules.map((rule, index) => (
          <div className="lighting-rule" key={rule.ruleId}>
            <label>
              规则名称
              <Input
                aria-label={`规则 ${index + 1} 名称`}
                maxLength={200}
                value={rule.name}
                onChange={(event) =>
                  updateLightingDraft((draft) => {
                    draft.rules[index].name = event.target.value;
                  })
                }
              />
            </label>
            <label>
              匹配字段
              <Select
                aria-label={`规则 ${index + 1} 匹配字段`}
                value={rule.field}
                options={[
                  { value: 'name', label: '名称包含' },
                  { value: 'kind', label: '类型包含' },
                  { value: 'all', label: '全部对象' }
                ]}
                onChange={(value: 'name' | 'kind' | 'all') =>
                  updateLightingDraft((draft) => {
                    draft.rules[index].field = value;
                    if (value === 'all') draft.rules[index].value = '';
                  })
                }
              />
            </label>
            <label>
              匹配内容
              <Input
                aria-label={`规则 ${index + 1} 匹配内容`}
                placeholder={rule.field === 'all' ? '全部对象' : '输入匹配内容'}
                disabled={readOnly || rule.field === 'all'}
                maxLength={200}
                value={rule.value}
                onChange={(event) =>
                  updateLightingDraft((draft) => {
                    draft.rules[index].value = event.target.value;
                  })
                }
              />
            </label>
            <label>
              有效分类
              <Select
                aria-label={`规则 ${index + 1} 分类`}
                value={rule.category}
                options={categories}
                onChange={(value: LightingCategory) =>
                  updateLightingDraft((draft) => {
                    draft.rules[index].category = value;
                  })
                }
              />
            </label>
            <div className="lighting-rule-actions">
              <Switch
                aria-label={`启用规则 ${rule.name}`}
                checked={rule.enabled}
                onChange={(value) =>
                  updateLightingDraft((draft) => {
                    draft.rules[index].enabled = value;
                  })
                }
              />
              <Button
                size="small"
                disabled={readOnly || index === 0}
                onClick={() =>
                  updateLightingDraft((draft) => {
                    [draft.rules[index - 1], draft.rules[index]] = [draft.rules[index], draft.rules[index - 1]];
                  })
                }
              >
                上移
              </Button>
              <Button
                size="small"
                disabled={readOnly || index === lighting.rules.length - 1}
                onClick={() =>
                  updateLightingDraft((draft) => {
                    [draft.rules[index], draft.rules[index + 1]] = [draft.rules[index + 1], draft.rules[index]];
                  })
                }
              >
                下移
              </Button>
              <Button
                size="small"
                danger
                disabled={readOnly || Boolean(bakeProgress)}
                onClick={() =>
                  updateLightingDraft((draft) => {
                    draft.rules.splice(index, 1);
                  })
                }
              >
                删除
              </Button>
            </div>
          </div>
        ))}
      </div>
    </Form>
  );

  const sourceLabel =
    effectiveLighting.source === 'part'
      ? '部件例外'
      : effectiveLighting.source === 'object'
        ? '对象例外'
        : effectiveLighting.source === 'rule'
          ? `规则：${effectiveLighting.ruleName}`
          : '默认分类';

  const objectsTab = (
    <Form layout="vertical" disabled={readOnly || Boolean(bakeProgress)}>
      <div className="lighting-section-heading">
        <div>
          <h3>对象与部件</h3>
          <p className="dialog-hint">部件例外优先于对象例外；选择“跟随规则”可清除该层例外。</p>
        </div>
        {hasUnappliedRuleDraft && (
          <Button type="primary" loading={applyingRules} onClick={() => void applyLightingRules()}>
            应用分类例外
          </Button>
        )}
      </div>
      {staleOverrides.length > 0 && (
        <Alert
          className="settings-alert"
          type="warning"
          showIcon
          title={`${staleOverrides.length} 个部件例外与当前模型版本不匹配`}
          description="恢复原资源，或移除失效例外后再应用设置。"
          action={
            <Button
              size="small"
              disabled={readOnly || Boolean(bakeProgress)}
              onClick={() =>
                updateLightingDraft((draft) => {
                  draft.overrides = draft.overrides.filter(
                    (item) => !staleOverrideKeys.has(`${item.entityId ?? 'environment'}:${item.partPath}`)
                  );
                })
              }
            >
              移除失效例外
            </Button>
          }
        />
      )}
      <div className="settings-grid two-columns">
        <Form.Item label="场景对象">
          <Select
            aria-label="光照分类对象"
            value={selectedTarget.key}
            options={lightingTargets.map((target) => ({ value: target.key, label: target.name }))}
            onChange={(value) => {
              setLightingTarget(value);
              setLightingPart('');
            }}
          />
        </Form.Item>
        <Form.Item label="模型部件">
          <Select
            aria-label="光照分类部件"
            value={selectedPart?.path ?? ''}
            options={[
              { value: '', label: '对象整体' },
              ...selectedParts.map((part) => ({ value: part.path, label: `${part.name} (${part.path})` }))
            ]}
            onChange={setLightingPart}
          />
        </Form.Item>
        <Form.Item label="分类例外">
          <Select<LightingCategory | 'inherit'>
            aria-label="光照分类例外"
            value={selectedOverride?.category ?? 'inherit'}
            options={[{ value: 'inherit', label: '跟随规则' }, ...categories]}
            onChange={setLightingOverride}
          />
        </Form.Item>
        <section>
          <h3>当前生效</h3>
          <p>{categories.find((category) => category.value === effectiveLighting.category)?.label}</p>
          <p className="dialog-hint">来源：{sourceLabel}</p>
        </section>
      </div>
    </Form>
  );

  return (
    <>
      <Modal
        title="光照烘焙"
        open={open}
        width={960}
        onCancel={() => {
          if (!bakeJob.current) onClose();
        }}
        footer={
          <Button disabled={Boolean(bakeProgress)} onClick={onClose}>
            关闭
          </Button>
        }
        closable={!bakeProgress}
        keyboard={!bakeProgress}
        destroyOnHidden
      >
        <div className="lighting-manager">
          <Tabs
            tabPlacement="start"
            styles={{ body: { minWidth: 0 }, content: { minWidth: 0 } }}
            items={[
              { key: 'overview', label: '烘焙设置与预算', children: overviewTab },
              { key: 'rules', label: '分类规则', children: rulesTab },
              { key: 'objects', label: '对象与部件', children: objectsTab }
            ]}
          />
        </div>
      </Modal>
      <Modal
        title="检查烘焙候选"
        open={Boolean(bakeReview)}
        width={440}
        style={{ top: 70, margin: '0 24px 0 auto', pointerEvents: 'auto' }}
        classNames={{ wrapper: 'bake-review-modal' }}
        mask={false}
        closable={false}
        keyboard={false}
        onOk={() => void finishBakeReview(true)}
        onCancel={() => void finishBakeReview(false)}
        okText={bakeReview?.outcome === 'pending' ? '应用并保存' : '重试确认'}
        cancelText="保留原结果"
        confirmLoading={bakeReviewBusy}
        cancelButtonProps={{ disabled: bakeReviewBusy || bakeReview?.outcome !== 'pending' }}
      >
        {bakeReview?.outcome === 'pending' ? (
          <>
            <Alert
              type="warning"
              showIcon
              title="请在视口检查光照"
              description="候选文件通过格式检查，但 Blender 可能未报告部分设备错误；合法黑场也可能全黑。请核对亮度、贴图方向和异常区域，再决定是否应用。"
            />
            <p className="dialog-hint">
              确认前原场景不会被覆盖；不应用时，候选资源仍保留在资源面板的烘焙分类。
            </p>
          </>
        ) : (
          <Alert type="info" showIcon title="候选处理已结束" description="任务状态尚未确认，请重试确认后再继续。" />
        )}
        {bakeReview?.result.retainedStage && (
          <Alert type="warning" showIcon title="暂存目录已保留" description={bakeReview.result.retainedStage} />
        )}
        {bakeTaskError && (
          <Alert className="settings-alert" type="error" showIcon title="处理候选失败" description={bakeTaskError} />
        )}
      </Modal>
    </>
  );
}
