import {
  AmbientLight, Box3, Box3Helper, Color, Group, InstancedMesh, Mesh, Object3D, OrthographicCamera,
  PerspectiveCamera, Plane, PMREMGenerator, Quaternion, Raycaster, Scene, SRGBColorSpace, Timer,
  Vector2, Vector3, WebGLRenderer
} from 'three';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import { CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js';
import './labels.css';
import { BakeResultSchema, bakeSourceFingerprint } from '../shared/bake';
import { assetUrl } from '../shared/bridge';
import type {
  ArrayDragOptions, BakeRuntimeStatus, BakeSceneInput, BakeSceneInventory, CameraViewPreset,
  DxfInfo, GeneratedModel, LightingPartInfo, ModelAnimationInfo, PresentationMode, SceneLoadOptions,
  SceneModelResourceStatistics, SceneModelStatistics, SceneRuntimeApi, SceneRuntimeOptions,
  TransformChange, TransformSpace, TransformTool, WebGLContextState
} from '../shared/engine';
import type { ReplayVisualStatus } from '../shared/replay';
import {
  DEFAULT_BLOOM_SETTINGS, EnvironmentSchema, identityTransform, ModelGeneratorParametersSchema,
  ProjectAssetSchema, resolveLightingVisualSettings, SceneDocumentSchema, SceneEntitySchema,
  TransformSchema, type ModelParameterValue
} from '../shared/schema';
import type {
  AppError, Id, ProjectAsset, SceneCameraSettings, SceneDocument, SceneEntity,
  SceneEnvironmentSettings, SceneFolder, SceneLightingSettings, SceneRegionCamera,
  TransformData, TwinHighlightLevel, TwinPatrolCommand, TwinProjectedMarker, Vec3
} from '../shared/types';
import type { WarehouseProfile } from '../shared/warehouse';
import { AssetResources, modelVariantNames } from './AssetResources';
import {
  assertEntitySupported, assertEnvironmentSupported, assertSceneSupported,
  compileLighting, modelAssetVersion, resolveModelParameters
} from './capabilities';
import { applyEnvironment, prepareEnvironment, type PreparedEnvironment } from './Environment';
import { createEntityObject, createModelObject, getTransform, setTransform, type RuntimeObject } from './SceneObjects';
import { ArrayGestureController } from './runtime/ArrayGestureController';
import { BakeController, prepareBakeApplication } from './runtime/BakeController';
import { CameraRigController } from './runtime/CameraRigController';
import { EntityVisualsController } from './runtime/EntityVisualsController';
import { PostProcessController } from './runtime/PostProcessController';
import { VisualEffectsController } from './runtime/VisualEffectsController';
import {
  applyObjectLighting, attachEntityContent, bakeDocument, clearGenerated, copyTransform,
  disposeSession, environmentSubject, folderMap, folderState, objectBox, releaseSunLight,
  restoreTransientModel, setObjectLights, SupersededError, syncSunLight, transformChanged,
  updateSunLight, validateAssets, validateLighting,
  type DragState, type EntityRecord, type PointerDownState, type PreparedBakeApplication,
  type SceneSession
} from './runtime/types';

/** SceneDocument 的运行态投影；文档只在外部收到提交回调后修改。 */
export class SceneRuntime implements SceneRuntimeApi {
  private readonly scene = new Scene();
  private readonly renderer: WebGLRenderer;
  private readonly labels = new CSS2DRenderer();
  private readonly transform: TransformControls;
  private readonly resolveAssetUrl: (asset: ProjectAsset, file?: string) => string;
  private readonly pmrem: PMREMGenerator;
  private readonly raycaster = new Raycaster();
  private readonly timer = new Timer();
  private readonly pointer = new Vector2();
  private readonly selectionBoxes = new Map<string, Box3Helper>();
  private readonly selectionPivot = new Group();
  private readonly resizeObserver?: ResizeObserver;

  private readonly bakeController: BakeController;
  private readonly arrayController: ArrayGestureController;
  private readonly cameraRig: CameraRigController;
  private readonly postProcess: PostProcessController;
  private readonly visualEffects: VisualEffectsController;
  private readonly entityVisuals: EntityVisualsController;

  private session: SceneSession | null = null;
  private selection: string[] = [];
  private tool: TransformTool = 'select';
  private space: TransformSpace = 'world';
  private presentationMode: PresentationMode = 'editor';
  private presentationVersion = 0;
  private animationsPlaying = true;
  private drag: DragState | null = null;
  private pointerDown: PointerDownState | null = null;
  private loadVersion = 0;
  private loadBakeAbort: AbortController | null = null;
  private contextState: WebGLContextState = 'ready';
  private contextEpoch = 0;
  private renderStopped = false;
  private disposed = false;

  constructor(private readonly container: HTMLElement, private readonly options: SceneRuntimeOptions) {
    const mode = options.presentationMode ?? 'editor';
    if (!['editor', 'preview', 'history', 'viewer'].includes(mode)) {
      throw new Error(`不支持的场景展示模式：${mode}`);
    }
    this.presentationMode = mode;
    try {
      this.renderer = new WebGLRenderer({ antialias: true, alpha: true });
    } catch (error) {
      options.onError({ code: 'WEBGL_INIT_FAILED', message: '无法初始化 WebGL 渲染器', detail: String(error), retryable: true });
      throw error;
    }
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.container.appendChild(this.renderer.domElement);
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.style.display = 'block';
    this.labels.domElement.style.position = 'absolute';
    this.labels.domElement.style.inset = '0';
    this.labels.domElement.style.pointerEvents = 'none';
    this.container.appendChild(this.labels.domElement);

    RectAreaLightUniformsLib.init();
    this.pmrem = new PMREMGenerator(this.renderer);
    this.resolveAssetUrl = options.resolveAssetUrl ?? ((asset, file) => assetUrl(options.projectId, asset, file));

    const tempCamera = new PerspectiveCamera(50, 1, 0.1, 2000);
    this.transform = new TransformControls(tempCamera, this.renderer.domElement);

    this.entityVisuals = new EntityVisualsController(this.scene, () => this.session);
    this.visualEffects = new VisualEffectsController(this.scene, this.renderer, this.pmrem, mode);
    this.postProcess = new PostProcessController(this.renderer, this.scene, tempCamera);

    this.cameraRig = new CameraRigController({
      container: this.container,
      renderer: this.renderer,
      transform: this.transform,
      showViewHelper: Boolean(options.showViewHelper),
      getSession: () => this.session,
      getSelection: () => this.selection,
      getPresentationMode: () => this.presentationMode,
      isDisposed: () => this.disposed,
      canChangeCamera: () => this.canChangeCamera(),
      onCameraChanged: (camera) => this.postProcess.setCamera(camera),
      onViewChange: (view) => this.options.onViewChange?.(view),
      onOrbitChange: () => this.options.onOrbitChange?.(),
      onPatrolChanged: (entityId) => this.options.onPatrolChanged?.(entityId),
      onError: (code, message, err) => this.report(code, message, err),
      getEntityMarkerMeta: (entityId) => this.entityVisuals.getEntityMarkerMeta(entityId)
    });
    this.transform.camera = this.cameraRig.camera;
    this.postProcess.setCamera(this.cameraRig.camera);

    this.bakeController = new BakeController({
      renderer: this.renderer,
      getSession: () => this.session,
      isDisposed: () => this.disposed,
      isContextReady: () => this.contextState === 'ready',
      isEditorMode: () => this.presentationMode === 'editor',
      isViewerOrEditorMode: () => ['editor', 'viewer'].includes(this.presentationMode),
      getPresentationVersion: () => this.presentationVersion,
      onBakeStatus: (status) => this.options.onBakeStatus?.(status),
      onBakeAppliedChanged: () => {
        this.visualEffects.syncEnvironmentIbl(this.session);
        this.entityVisuals.reapplyAll();
      },
      withoutTransientVisuals: (fn) => this.entityVisuals.withoutTransientOverrides(fn)
    });

    this.arrayController = new ArrayGestureController({
      scene: this.scene,
      renderer: this.renderer,
      transform: this.transform,
      getOrbit: () => this.cameraRig.orbit,
      getCamera: () => this.cameraRig.camera,
      getSession: () => this.session,
      getSelection: () => this.selection,
      getTool: () => this.tool,
      isEditorReady: () => !this.disposed && this.contextState === 'ready' && !this.renderStopped && this.presentationMode === 'editor',
      hasActiveDrag: () => Boolean(this.drag),
      pickEntity: (clientX, clientY) => this.pickEntity(clientX, clientY),
      refreshSelection: () => this.refreshSelection(),
      getPointerDown: () => this.pointerDown,
      clearPointerDown: () => { this.pointerDown = null; },
      selectAtPointer: (event, additive) => this.selectAtPointer(event, additive),
      cancelInteraction: () => this.cancelInteraction(),
      releasePointer: (pointerId) => this.releasePointer(pointerId),
      onTransformActive: (active) => this.options.onTransformActive?.(active),
      onArrayPreview: (preview) => this.options.onArrayPreview?.(preview),
      onArrayCommit: (commit) => this.options.onArrayCommit?.(commit),
      onInteractionHint: (message) => this.options.onInteractionHint?.(message)
    });

    this.scene.add(this.selectionPivot, this.transform.getHelper());
    this.raycaster.params.Line = { threshold: 0.12 };

    this.transform.addEventListener('mouseDown', this.onTransformStart);
    this.transform.addEventListener('objectChange', this.onTransformChange);
    this.transform.addEventListener('mouseUp', this.onTransformEnd);
    this.transform.addEventListener('dragging-changed', this.onDraggingChanged);
    this.renderer.domElement.addEventListener('pointerdown', this.onPointerDown, true);
    this.renderer.domElement.addEventListener('pointermove', this.onPointerMove, true);
    this.renderer.domElement.addEventListener('pointerup', this.onPointerUp, true);
    this.renderer.domElement.addEventListener('pointercancel', this.onPointerCancel, true);
    this.renderer.domElement.addEventListener('lostpointercapture', this.onLostPointerCapture);
    this.renderer.domElement.addEventListener('wheel', this.onArrayWheel, { capture: true, passive: false });
    this.renderer.domElement.addEventListener('webglcontextlost', this.onContextLost);
    this.renderer.domElement.addEventListener('webglcontextrestored', this.onContextRestored);
    window.addEventListener('keydown', this.onInteractionKeyDown, true);
    window.addEventListener('blur', this.onWindowBlur);
    window.addEventListener('resize', this.resize);
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(this.resize);
      this.resizeObserver.observe(this.container);
    }
    this.resize();
    this.timer.connect(document);
    this.timer.reset();
    this.renderer.setAnimationLoop(this.render);
  }

  private report(code: string, message: string, error?: unknown): void {
    const detail = error instanceof Error ? error.message : error === undefined ? undefined : String(error);
    const result: AppError = { code, message, ...(detail ? { detail } : {}) };
    this.options.onError(result);
  }

  private ensureOpen(): void {
    if (this.disposed) throw new SupersededError();
  }

  getBakeStatus(): BakeRuntimeStatus { return this.bakeController.getBakeStatus(); }
  getBakeSceneInventory(sceneId: string): BakeSceneInventory {
    this.ensureOpen();
    return this.bakeController.getBakeSceneInventory(sceneId);
  }
  prepareBakeSceneInput(sceneId: string, maxExpandedBytes: number, signal?: AbortSignal): Promise<BakeSceneInput> {
    this.ensureOpen();
    return this.bakeController.prepareBakeSceneInput(sceneId, maxExpandedBytes, signal);
  }

  private resize = (): void => {
    if (this.disposed) return;
    if (this.arrayController.isActive()) this.cancelInteraction();
    const { width, height } = this.cameraRig.resize();
    this.renderer.setSize(width, height, false);
    this.labels.setSize(width, height);
    this.postProcess.setSize(width, height);
  };

  private render = (timestamp: number): void => {
    if (this.disposed) return;
    try {
      this.timer.update(timestamp);
      if (!this.arrayController.isActive()) this.cameraRig.orbit.update();
      this.arrayController.update();
      const session = this.session;
      if (session) {
        const delta = this.timer.getDelta();
        this.cameraRig.update(delta);
        const playMode = this.presentationMode === 'preview' || this.presentationMode === 'viewer';
        const paused = !this.animationsPlaying;
        session.environment.update(this.cameraRig.camera, delta, playMode && !paused);
        for (const record of session.entities.values()) record.object.update(delta, playMode, paused);
        for (const generator of session.generators.values()) {
          for (const model of generator.models.values()) model.update(delta, playMode, paused);
        }
        session.root.updateMatrixWorld();
        updateSunLight(session);
        this.updateSelectionBoxes();
        this.entityVisuals.updateHighlightBoxes();
      }
      this.postProcess.render();
      this.cameraRig.renderViewHelper();
      if (session?.hasLabels || this.labels.domElement.childElementCount > 0) {
        this.labels.render(this.scene, this.cameraRig.camera);
      }
      this.cameraRig.notifyViewChange();
    } catch (error) {
      this.renderStopped = true;
      this.cancelInteraction();
      this.renderer.setAnimationLoop(null);
      this.report('RENDER_FAILED', '场景渲染失败', error);
    }
  };

  isRenderStopped(): boolean { return this.renderStopped; }

  retryRendering(): boolean {
    if (this.disposed || this.contextState !== 'ready' || !this.renderStopped) return false;
    this.cameraRig.stopPatrol();
    this.timer.reset();
    this.renderStopped = false;
    this.render(performance.now());
    if (this.renderStopped) return false;
    try { this.renderer.setAnimationLoop(this.render); return true; }
    catch (error) {
      this.renderStopped = true;
      this.report('RENDER_FAILED', '无法恢复场景渲染', error);
      return false;
    }
  }

  private onContextLost = (event: Event): void => {
    event.preventDefault();
    if (this.disposed) return;
    this.contextEpoch++;
    this.contextState = 'lost';
    this.options.onContextStateChange?.('lost');
    this.renderer.setAnimationLoop(null);
    this.cancelPendingLoad();
    this.pointerDown = null;
    this.cancelDrag();
    this.postProcess.onContextLost();
    this.visualEffects.onContextLost();
    if (this.session?.bakeAbort) {
      this.session.bakeVersion++;
      this.session.bakeAbort.abort();
      this.session.bakeAbort = null;
    }
  };

  private onContextRestored = (): void => {
    if (!this.disposed && this.contextState === 'lost') this.beginContextRestore();
  };

  private beginContextRestore(): void {
    this.contextState = 'restoring';
    this.contextEpoch++;
    this.options.onContextStateChange?.('restoring');
    if (this.session) this.restoreSessionEnvironment(this.session);
    else this.finishContextRestore(this.contextEpoch);
  }

  private finishContextRestore(epoch: number): void {
    if (this.disposed || this.contextState !== 'restoring' || this.contextEpoch !== epoch || this.renderer.getContext().isContextLost()) return;
    try {
      this.timer.reset();
      this.visualEffects.onContextRestored(this.session, this.presentationMode);
      this.postProcess.onContextRestored();
      this.postProcess.render();
      this.cameraRig.renderViewHelper();
      if (this.session?.hasLabels || this.labels.domElement.childElementCount > 0) {
        this.labels.render(this.scene, this.cameraRig.camera);
      }
      this.contextState = 'ready';
      if (this.session) this.bakeController.refreshBake(this.session, true);
      this.renderer.setAnimationLoop(this.render);
      this.renderStopped = false;
      this.options.onContextStateChange?.('ready');
    } catch (error) {
      this.contextState = 'failed';
      this.report('WEBGL_RESTORE_FAILED', 'WebGL 上下文恢复失败', error);
      this.options.onContextStateChange?.('failed');
    }
  }

  private restoreSessionEnvironment(session: SceneSession): void {
    if (this.disposed || this.session !== session) return;
    if (session.environmentPending) {
      session.restoreEnvironment = true;
      return;
    }
    session.restoreEnvironment = false;
    const epoch = this.contextEpoch;
    void this.setEnvironment(session.environmentSettings, session.assets).then(() => {
      if (this.contextState !== 'restoring' || this.contextEpoch !== epoch || this.disposed) return;
      if (this.session && this.session !== session) this.restoreSessionEnvironment(this.session);
      else this.finishContextRestore(epoch);
    }).catch((error: unknown) => {
      if (this.contextState !== 'restoring' || this.contextEpoch !== epoch || this.disposed) return;
      if (this.session && this.session !== session) { this.restoreSessionEnvironment(this.session); return; }
      if (error instanceof SupersededError) {
        session.restoreEnvironment = true;
        if (!session.environmentPending) queueMicrotask(() => this.restoreSessionEnvironment(session));
        return;
      }
      this.contextState = 'failed';
      this.options.onContextStateChange?.('failed');
    });
  }

  retryContextRestore(): boolean {
    if (this.disposed || this.contextState !== 'failed' || this.renderer.getContext().isContextLost()) return false;
    this.beginContextRestore();
    return true;
  }

  getLoadedSceneId(): string | null { return this.session?.sceneId ?? null; }

  cancelPendingLoad(): boolean {
    const pending = this.loadBakeAbort;
    if (!pending || pending.signal.aborted) return false;
    pending.abort();
    return true;
  }

  async load(scene: SceneDocument, assets: ProjectAsset[], options?: SceneLoadOptions): Promise<void> {
    this.ensureOpen();
    if (this.contextState !== 'ready') throw new Error('WebGL 上下文尚未恢复，不能加载场景。');
    const resolveAssetUrl = options?.resolveAssetUrl ?? this.resolveAssetUrl;
    const resources = new AssetResources(this.renderer, resolveAssetUrl);
    const version = ++this.loadVersion;
    this.loadBakeAbort?.abort();
    const bakeAbort = new AbortController();
    this.loadBakeAbort = bakeAbort;
    const cancelResources = () => resources.close();
    bakeAbort.signal.addEventListener('abort', cancelResources, { once: true });
    const checkCurrent = () => {
      if (this.disposed || version !== this.loadVersion || bakeAbort.signal.aborted) throw new SupersededError();
    };
    const created: RuntimeObject[] = [];
    const staging: { environment?: PreparedEnvironment; bake?: PreparedBakeApplication; session?: SceneSession } = {};
    let committed = false;
    try {
      const document = SceneDocumentSchema.parse(scene);
      assertSceneSupported(document);
      if (document.projectId !== this.options.projectId) throw new Error('场景不属于当前项目');
      const manifest = validateAssets(assets);
      const lighting = validateLighting(document.lighting);
      const folders = folderMap(document.folders);
      const objects = new Map<string, EntityRecord>();
      const jobs = document.entities.map(async (entity) => {
        const object = await createEntityObject(entity, manifest, resources);
        created.push(object);
        checkCurrent();
        const stableRoot = new Group();
        attachEntityContent(stableRoot, entity, object);
        objects.set(entity.entityId, { entity, root: stableRoot, object });
      });
      jobs.push((async () => {
        staging.environment = await prepareEnvironment(document.environment, manifest, resources, this.pmrem, checkCurrent);
      })());
      const outcomes = await Promise.allSettled(jobs);
      checkCurrent();
      const failed = outcomes.find((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected');
      if (failed) throw failed.reason;
      const environment = staging.environment;
      if (!environment) throw new Error('场景环境未能准备完成');

      const root = new Group();
      root.name = `Scene ${document.sceneId}`;
      const ambient = new AmbientLight(0xffffff, lighting.ambientIntensity);
      root.add(ambient, environment.root);
      for (const [id, record] of objects) {
        record.root.userData.__runtimeEntityId = id;
        root.add(record.root);
        if (record.object.helper) {
          record.object.helper.userData.__runtimeEntityId = id;
          root.add(record.object.helper);
        }
        setObjectLights(record.object.root, lighting.sceneLightsEnabled !== false);
        record.object.setShadows(lighting.shadows);
      }
      setObjectLights(environment.root, lighting.sceneLightsEnabled !== false);
      environment.setShadows(lighting.shadows);
      let hasLabels = false;
      root.traverse((object) => { if ('isCSS2DObject' in object && object.isCSS2DObject) hasLabels = true; });
      const next: SceneSession = {
        root, sceneId: document.sceneId, document, resolveAssetUrl, bake: null, bakeVersion: 0, bakeAbort: null,
        folders, entities: objects, generators: new Map(), ambient,
        environment, sunLight: null, resources, environmentSettings: document.environment, lighting, assets: manifest,
        perspectiveFov: document.camera.fov, environmentVersion: 0, environmentPending: false,
        restoreEnvironment: false, hasLabels, entityVersions: new Map()
      };
      staging.session = next;
      this.applyVisibility(next);
      syncSunLight(next, document.environment.background);
      if (Object.keys(lighting.bake).length) {
        const result = BakeResultSchema.parse(lighting.bake);
        const asset = manifest.find((item) => item.assetId === result.assetId);
        const signature = JSON.stringify([result, asset?.kind, asset?.files]);
        next.bake = { result, signature, status: { state: 'stale', message: '场景已变化，烘焙结果未应用。' }, application: null };
        if (bakeSourceFingerprint(document, manifest) === result.sourceHash) {
          try {
            staging.bake = await prepareBakeApplication(next, result, this.renderer.capabilities.maxTextureSize,
              this.renderer.extensions.has('OES_texture_float_linear'), bakeAbort.signal, checkCurrent);
            checkCurrent();
            staging.bake.apply();
            next.bake.application = staging.bake;
            next.bake.status = { state: 'ready', message: staging.bake.warning };
          } catch (error) {
            checkCurrent();
            staging.bake?.dispose();
            staging.bake = undefined;
            next.bake.status = { state: 'error', message: `烘焙资源不可用，未应用该结果：${error instanceof Error ? error.message : String(error)}` };
          }
        }
      }
      const camera = this.cameraRig.makeCamera(document.camera);
      const nextOrbit = this.cameraRig.createOrbitForCamera(camera, document.camera.target);

      const previous = this.session;
      const previousCamera = this.cameraRig.camera;
      const previousOrbit = this.cameraRig.orbit;
      const previousSelection = this.selection;
      const previousBackground = this.scene.background;
      const previousEnvironment = this.scene.environment;
      const previousBackgroundIntensity = this.scene.backgroundIntensity;
      const previousBackgroundBlurriness = this.scene.backgroundBlurriness;
      const previousBackgroundRotation = this.scene.backgroundRotation.clone();
      const previousEnvironmentIntensity = this.scene.environmentIntensity;
      const previousEnvironmentRotation = this.scene.environmentRotation.clone();
      const previousShadow = this.renderer.shadowMap.enabled;
      const previousExposure = this.renderer.toneMappingExposure;
      const previousToneMapping = this.renderer.toneMapping;
      let swappedOrbit: typeof previousOrbit | null = null;
      try {
        nextOrbit.update();
        this.cancelDrag();
        this.clearSelectionBoxes();
        this.selection = [];
        this.transform.detach();
        this.scene.add(root);
        this.session = next;
        swappedOrbit = this.cameraRig.commitCameraSwap(camera, nextOrbit);
        this.resize();
        applyEnvironment(this.scene, environment);
        this.applyLighting(next, lighting);
        this.entityVisuals.syncFromSession(next);
        this.visualEffects.sync(next, this.presentationMode);
        this.postProcess.setSettings(resolveLightingVisualSettings(lighting).bloom);
      } catch (error) {
        root.removeFromParent();
        this.session = previous;
        if (swappedOrbit) this.cameraRig.commitCameraSwap(previousCamera, swappedOrbit);
        this.selection = previousSelection;
        this.scene.background = previousBackground;
        this.scene.environment = previousEnvironment;
        this.scene.backgroundIntensity = previousBackgroundIntensity;
        this.scene.backgroundBlurriness = previousBackgroundBlurriness;
        this.scene.backgroundRotation.copy(previousBackgroundRotation);
        this.scene.environmentIntensity = previousEnvironmentIntensity;
        this.scene.environmentRotation.copy(previousEnvironmentRotation);
        this.renderer.shadowMap.enabled = previousShadow;
        this.renderer.toneMappingExposure = previousExposure;
        this.renderer.toneMapping = previousToneMapping;
        this.entityVisuals.syncFromSession(previous);
        this.visualEffects.sync(previous, this.presentationMode);
        this.postProcess.setSettings(previous ? resolveLightingVisualSettings(previous.lighting).bloom : DEFAULT_BLOOM_SETTINGS);
        nextOrbit.dispose();
        this.renderer.domElement.style.touchAction = 'none';
        this.refreshSelection();
        throw error;
      }
      committed = true;
      previousOrbit.dispose();
      this.renderer.domElement.style.touchAction = 'none';
      if (previous) disposeSession(previous);
      if (this.renderStopped) {
        this.timer.reset();
        this.renderer.setAnimationLoop(this.render);
        this.renderStopped = false;
      }
      this.cameraRig.notifyViewChange();
      this.bakeController.notifyBakeStatus(next);
      if (previousSelection.length) this.options.onSelectionChange([]);
    } catch (error) {
      if (!committed) {
        if (staging.session) releaseSunLight(staging.session);
        staging.bake?.dispose();
        for (const object of created) object.dispose();
        staging.environment?.dispose();
        resources.close();
      }
      if (!(error instanceof SupersededError)) {
        this.report('SCENE_LOAD_FAILED', committed ? '场景已切换，但旧场景清理或状态通知失败' : '场景加载失败，原场景保持不变', error);
      }
      throw error;
    } finally {
      bakeAbort.signal.removeEventListener('abort', cancelResources);
      if (this.loadBakeAbort === bakeAbort) this.loadBakeAbort = null;
    }
  }

  private applyVisibility(session: SceneSession): void {
    for (const record of session.entities.values()) {
      const state = folderState(record.entity, session.folders);
      record.root.visible = state.visible;
      record.object.setHelperVisible(state.visible && this.presentationMode === 'editor');
    }
    for (const [id, generator] of session.generators) {
      const record = session.entities.get(id);
      generator.root.visible = Boolean(record && folderState(record.entity, session.folders).visible && this.presentationMode !== 'editor' && generator.pendingKey === null);
    }
  }

  setFolders(folders: SceneFolder[]): void {
    if (!this.session || this.disposed) return;
    if (this.arrayController.isActive()) this.cancelInteraction();
    try {
      const next = folderMap(folders);
      this.session.folders = next;
      const dragged = this.drag?.items.map((item) => this.session?.entities.get(item.entityId)).filter((record): record is EntityRecord => !!record) ?? [];
      if (dragged.some((record) => {
        const state = folderState(record.entity, next);
        return !state.visible || state.locked;
      })) this.cancelDrag();
      this.applyVisibility(this.session);
      this.visualEffects.syncShadowsAndRig(this.session);
      this.refreshSelection();
      this.bakeController.refreshBake(this.session);
    } catch (error) {
      this.report('FOLDER_UPDATE_FAILED', '文件夹状态更新失败', error);
    }
  }

  setFolderVisibility(folderId: Id, visible: boolean): boolean {
    if (!this.session || this.disposed) return false;
    const existing = this.session.folders.get(folderId);
    if (!existing) return false;
    const updated = [...this.session.folders.values()].map((folder) =>
      folder.folderId === folderId ? { ...folder, visible } : folder
    );
    this.session.document.folders = updated;
    this.setFolders(updated);
    return true;
  }

  getBounds(entityIds: string[]): { min: Vec3; max: Vec3 } | null {
    if (!this.session || this.disposed) return null;
    this.session.root.updateMatrixWorld(true);
    const bounds = new Box3();
    for (const id of new Set(entityIds)) {
      const record = this.session.entities.get(id);
      if (record) bounds.union(objectBox(record, new Box3()));
    }
    if (bounds.isEmpty()) return null;
    return { min: [bounds.min.x, bounds.min.y, bounds.min.z], max: [bounds.max.x, bounds.max.y, bounds.max.z] };
  }

  getPlacementPoint(clientX?: number, clientY?: number): Vec3 | null {
    const session = this.session;
    if (!session || this.disposed || this.presentationMode !== 'editor') return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (!rect.width || !rect.height || (clientX === undefined) !== (clientY === undefined)) return null;
    const x = clientX ?? rect.left + rect.width / 2;
    const y = clientY ?? rect.top + rect.height / 2;
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return null;
    this.pointer.set((x - rect.left) / rect.width * 2 - 1, -(y - rect.top) / rect.height * 2 + 1);
    const camera = this.cameraRig.camera;
    camera.updateMatrixWorld(true);
    session.root.updateMatrixWorld(true);
    this.raycaster.setFromCamera(this.pointer, camera);
    const visibleAtCamera = (point: Vector3): boolean => {
      const projected = point.clone().project(camera);
      return [projected.x, projected.y, projected.z].every(Number.isFinite) && projected.z >= -1 && projected.z <= 1;
    };
    const surfaces = [session.environment.root, ...[...session.entities.values()]
      .filter((record) => ['model', 'box', 'sphere', 'plane', 'cylinder'].includes(record.entity.kind) && folderState(record.entity, session.folders).visible)
      .map((record) => record.root)];
    for (const hit of this.raycaster.intersectObjects(surfaces, true)) {
      if (!(hit.object instanceof Mesh)) continue;
      const materials = hit.object.material;
      const material = Array.isArray(materials) ? materials[hit.face?.materialIndex ?? 0] : materials;
      if (!material?.visible || material.opacity === 0) continue;
      let object: Object3D | null = hit.object;
      while (object && object !== session.root && object.visible && !(object as Object3D & { isSky?: boolean }).isSky) object = object.parent;
      if (object !== session.root || !visibleAtCamera(hit.point)) continue;
      return hit.point.toArray() as Vec3;
    }
    const point = new Vector3();
    const ground = new Plane(new Vector3(0, 1, 0), 0);
    if (this.raycaster.ray.intersectPlane(ground, point) && visibleAtCamera(point)) return point.toArray() as Vec3;
    const viewPlane = new Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new Vector3()), this.cameraRig.orbit.target);
    return this.raycaster.ray.intersectPlane(viewPlane, point) && visibleAtCamera(point) ? point.toArray() as Vec3 : null;
  }

  async prepareModelPlacement(asset: ProjectAsset, assets: ProjectAsset[], point: Vec3): Promise<{ position: Vec3; release(): void }> {
    this.ensureOpen();
    const session = this.session;
    if (!session || this.presentationMode !== 'editor') throw new Error('当前场景不可放置模型');
    if (point.length !== 3 || !point.every(Number.isFinite)) throw new Error('模型放置位置无效');
    const manifest = validateAssets(assets);
    const model = manifest.find((item) => item.assetId === asset.assetId && item.kind === 'model');
    if (!model) throw new Error('所选模型不属于当前项目');
    const object = await createModelObject(session.resources, model, identityTransform(), 1, undefined, null, undefined, manifest);
    try {
      if (this.disposed || this.session !== session || this.presentationMode !== 'editor') throw new SupersededError();
      object.root.updateMatrixWorld(true);
      const bounds = new Box3().setFromObject(object.root);
      if (bounds.isEmpty() || ![...bounds.min.toArray(), ...bounds.max.toArray()].every(Number.isFinite)) {
        throw new Error('模型没有可用于定位的几何范围');
      }
      const center = bounds.getCenter(new Vector3());
      const position: Vec3 = [point[0] - center.x, point[1] - bounds.min.y, point[2] - center.z];
      if (!position.every(Number.isFinite)) throw new Error('模型放置位置无效');
      return { position, release: () => object.dispose() };
    } catch (error) {
      object.dispose();
      throw error;
    }
  }

  getDxfInfo(entityId: string): DxfInfo | null {
    const info = this.disposed ? null : this.session?.entities.get(entityId)?.object.dxfInfo;
    return info ? structuredClone(info) : null;
  }

  getModelAnimations(entityId: string): ModelAnimationInfo[] {
    if (this.disposed) return [];
    return (this.session?.entities.get(entityId)?.object.animations ?? []).map((animation) => ({ ...animation }));
  }

  getModelParameterWarnings(entityId: string): string[] {
    return [...(this.disposed ? [] : this.session?.entities.get(entityId)?.object.parameterWarnings ?? [])];
  }

  async getModelVariants(asset: ProjectAsset): Promise<string[]> {
    this.ensureOpen();
    const session = this.session;
    if (!session) throw new Error('没有已加载的场景');
    const lease = await session.resources.acquireModel(ProjectAssetSchema.parse(asset));
    try {
      if (this.disposed || this.session !== session) throw new SupersededError();
      return modelVariantNames(lease.value);
    } finally {
      lease.release();
    }
  }

  getEntityMaterialVariants(entityId: Id): string[] {
    if (this.disposed || !this.session) return [];
    return [...(this.session.entities.get(entityId)?.object.materialVariants ?? [])];
  }

  async setModelVariant(entityId: Id, variant: string | null): Promise<void> {
    this.ensureOpen();
    const session = this.session;
    const record = session?.entities.get(entityId);
    if (!session || !record || record.entity.kind !== 'model' || !record.entity.assetId) {
      throw new Error('不支持材质变体的模型对象');
    }
    const nextParameters = { ...record.entity.parameters };
    if (variant === null) delete nextParameters.materialVariant;
    else nextParameters.materialVariant = variant;
    await this.upsertEntity({ ...record.entity, parameters: nextParameters }, session.assets);
  }

  applyWarehouseVisuals(entityId: Id, profile?: WarehouseProfile | null): void {
    if (this.disposed) return;
    this.entityVisuals.applyWarehouseVisuals(entityId, profile);
  }

  setEntityHighlight(entityId: Id | null, level: TwinHighlightLevel = 'selected', _reason?: string): void {
    if (this.disposed) return;
    this.entityVisuals.setEntityHighlight(entityId, level);
  }

  highlightEntity(entityId: Id | null, level: TwinHighlightLevel = 'selected'): void {
    this.setEntityHighlight(entityId, level);
  }

  applyReplayVisualState(entityId: Id, status: ReplayVisualStatus | null): void {
    if (this.disposed) return;
    this.entityVisuals.applyReplayVisualState(entityId, status);
  }

  scrubAnimations(seconds: number | null, entityIds?: Id[]): void {
    const session = this.session;
    if (!session || this.disposed) return;
    if (entityIds !== undefined) {
      for (const id of entityIds) {
        session.entities.get(id)?.object.scrubTime?.(seconds);
      }
      return;
    }
    for (const record of session.entities.values()) {
      record.object.scrubTime?.(seconds);
    }
    for (const generator of session.generators.values()) {
      for (const model of generator.models.values()) model.scrubTime?.(seconds);
    }
  }

  setAnimationsPlaying(playing: boolean): void {
    if (this.disposed) return;
    this.animationsPlaying = Boolean(playing);
  }

  getLightingParts(entityId: string | null): LightingPartInfo[] {
    if (this.disposed || !this.session) return [];
    const parts = entityId === null ? this.session.environment.lightingParts : this.session.entities.get(entityId)?.object.lightingParts ?? [];
    return parts.map((part) => ({ ...part }));
  }

  getSceneModelStatistics(scene: SceneDocument): SceneModelStatistics {
    this.ensureOpen();
    const session = this.session;
    if (!session || session.sceneId !== scene.sceneId || session.document.projectId !== scene.projectId ||
        this.contextState !== 'ready' || !['editor', 'viewer'].includes(this.presentationMode) || session.environmentPending ||
        session.environmentSettings.modelAssetId !== scene.environment.modelAssetId) {
      throw new Error('场景尚未准备好，不能统计模型资源。');
    }
    const models = scene.entities.filter((entity) => entity.kind === 'model');
    if ([...session.entities.values()].filter((record) => record.entity.kind === 'model').length !== models.length) {
      throw new Error('场景与运行态尚未同步，不能统计模型资源。');
    }
    const resources = new Map<string, SceneModelResourceStatistics>();
    const add = (assetId: string, role: SceneModelResourceStatistics['role'], meshes: Array<{ mesh: Mesh }>): void => {
      const key = `${role}:${assetId}`;
      let item = resources.get(key);
      if (!item) {
        item = { assetId, role, instances: 0, triangles: 0 };
        resources.set(key, item);
      }
      item.instances++;
      for (const { mesh } of meshes) {
        const count = mesh.geometry.index?.count ?? mesh.geometry.getAttribute('position')?.count;
        const instances = mesh instanceof InstancedMesh ? mesh.count : 1;
        if (count === undefined || !Number.isSafeInteger(count) || count < 0 ||
            !Number.isSafeInteger(instances) || instances < 0 || item.triangles === null) {
          item.triangles = null;
          continue;
        }
        const next = item.triangles + Math.floor(count / 3) * instances;
        item.triangles = Number.isSafeInteger(next) ? next : null;
      }
    };
    for (const entity of models) {
      const record = session.entities.get(entity.entityId);
      if (!entity.assetId || !record || record.entity.kind !== 'model' || record.entity.assetId !== entity.assetId || !record.object.lightingMeshes) {
        throw new Error('模型资源与运行态尚未同步，不能统计。');
      }
      add(entity.assetId, 'model', record.object.lightingMeshes);
    }
    if (scene.environment.modelAssetId) add(scene.environment.modelAssetId, 'environment', session.environment.lightingMeshes);
    let triangles: number | null = 0;
    for (const item of resources.values()) {
      if (triangles === null || item.triangles === null || !Number.isSafeInteger(triangles + item.triangles)) triangles = null;
      else triangles += item.triangles;
    }
    return { resources: [...resources.values()], triangles };
  }

  getObject3D(entityId: string): Object3D | null {
    return this.disposed ? null : (this.session?.entities.get(entityId)?.root ?? null);
  }

  setPresentationMode(mode: PresentationMode): void {
    if (this.disposed || mode === this.presentationMode) return;
    if (!['editor', 'preview', 'history', 'viewer'].includes(mode)) {
      this.report('PRESENTATION_MODE_INVALID', `不支持的场景展示模式：${mode}`);
      return;
    }
    this.cancelDrag();
    if (mode !== 'preview' && mode !== 'viewer') this.cameraRig.stopPatrol();
    let restoredBakedTransient = false;
    if (this.session) {
      for (const id of this.session.generators.keys()) clearGenerated(this.session, id);
      restoredBakedTransient = [...this.session.entities.values()].some((record) => Boolean(record.baseObject));
      if (restoredBakedTransient && this.session.bake) this.bakeController.releaseBakeApplication(this.session);
      const hasInPlaceTransient = [...this.session.entities.values()].some((record) => Boolean(record.transientParametersActive));
      if (hasInPlaceTransient) {
        this.entityVisuals.withoutTransientOverrides(() => {
          for (const record of this.session!.entities.values()) {
            const touched = restoreTransientModel(record);
            if (touched && touched.size > 0) this.entityVisuals.invalidateMaterials(touched);
          }
        });
      } else {
        for (const record of this.session.entities.values()) restoreTransientModel(record);
      }
    }
    this.presentationVersion++;
    this.presentationMode = mode;
    if (this.session) {
      this.applyVisibility(this.session);
      const resolved = resolveLightingVisualSettings(this.session.lighting);
      this.visualEffects.syncGround(resolved.groundStyle, mode);
      if (restoredBakedTransient) this.bakeController.refreshBake(this.session, true);
    } else {
      this.visualEffects.syncGround('grid', mode);
    }
    this.refreshSelection();
  }

  setSelection(entityIds: string[]): void {
    if (this.disposed) return;
    const next = [...new Set(entityIds)].filter((id) => this.session?.entities.has(id));
    if (next.length === this.selection.length && next.every((id, index) => id === this.selection[index])) return;
    this.cancelDrag();
    this.selection = next;
    this.refreshSelection();
  }

  private refreshSelection(): void {
    this.clearSelectionBoxes();
    const session = this.session;
    if (!session) {
      this.transform.detach();
      return;
    }
    for (const id of this.selection) {
      const record = session.entities.get(id);
      if (!record || !folderState(record.entity, session.folders).visible) continue;
      const helper = new Box3Helper(new Box3(), new Color(0x51c8ff));
      this.selectionBoxes.set(id, helper);
      this.scene.add(helper);
    }
    this.updateSelectionBoxes();
    const records = this.selection.map((id) => session.entities.get(id)).filter((record): record is EntityRecord => !!record);
    const editable = records.length === this.selection.length && records.every((record) => {
      const state = folderState(record.entity, session.folders);
      return state.visible && !state.locked;
    });
    const sky = session.environmentSettings.background;
    const linkedRotation = this.tool === 'rotate' && sky.kind === 'procedural' &&
      Boolean(sky.sunLightEntityId && this.selection.includes(sky.sunLightEntityId));
    if (this.presentationMode !== 'editor' || this.tool === 'select' || !editable || !records.length || linkedRotation) {
      this.transform.detach();
    } else if (records.length === 1) {
      this.transform.setMode(this.tool);
      this.transform.setSpace(this.space);
      this.transform.attach(records[0].root);
    } else if (this.tool !== 'scale') {
      const bounds = new Box3();
      for (const record of records) bounds.union(objectBox(record, new Box3()));
      bounds.getCenter(this.selectionPivot.position);
      this.selectionPivot.quaternion.identity();
      this.selectionPivot.scale.set(1, 1, 1);
      this.selectionPivot.updateMatrixWorld(true);
      this.transform.setMode(this.tool);
      this.transform.setSpace('world');
      this.transform.attach(this.selectionPivot);
    } else {
      this.transform.detach();
    }
  }

  private clearSelectionBoxes(): void {
    for (const helper of this.selectionBoxes.values()) {
      helper.removeFromParent();
      helper.dispose();
    }
    this.selectionBoxes.clear();
  }

  private updateSelectionBoxes(): void {
    if (!this.session) return;
    for (const [id, helper] of this.selectionBoxes) {
      const record = this.session.entities.get(id);
      helper.visible = !!record?.root.visible;
      if (record && helper.visible) objectBox(record, helper.box);
    }
  }

  setTool(tool: TransformTool): void {
    if (this.disposed || this.tool === tool) return;
    if (!['select', 'translate', 'rotate', 'scale'].includes(tool)) {
      this.report('TOOL_INVALID', `不支持的变换工具：${tool}`);
      return;
    }
    this.cancelDrag();
    this.tool = tool;
    this.refreshSelection();
  }

  setSpace(space: TransformSpace): void {
    if (this.disposed) return;
    if (space !== 'world' && space !== 'local') {
      this.report('SPACE_INVALID', `不支持的变换空间：${space}`);
      return;
    }
    this.cancelDrag();
    this.space = space;
    this.transform.setSpace(this.selection.length > 1 ? 'world' : space);
  }

  private onDraggingChanged = (event: { value: unknown }): void => {
    const active = Boolean(event.value);
    this.cameraRig.orbit.enabled = !active;
    this.options.onTransformActive?.(active);
  };

  private onTransformStart = (): void => {
    const session = this.session;
    if (this.presentationMode !== 'editor' || !session || !this.selection.length || !this.transform.object) return;
    const records = this.selection.map((id) => session.entities.get(id)).filter((record): record is EntityRecord => !!record);
    const sky = session.environmentSettings.background;
    if (records.length !== this.selection.length || records.some((record) => {
      const state = folderState(record.entity, session.folders);
      return !state.visible || state.locked;
    }) || (records.length > 1 && this.tool === 'scale') ||
        (this.tool === 'rotate' && sky.kind === 'procedural' && Boolean(sky.sunLightEntityId && this.selection.includes(sky.sunLightEntityId)))) return;
    const pivot = records.length > 1 ? getTransform(this.selectionPivot) : null;
    this.drag = {
      items: records.map((record) => ({ entityId: record.entity.entityId, before: getTransform(record.root) })),
      pivot: pivot ? { position: pivot.position, rotationQuaternion: pivot.rotationQuaternion } : null
    };
    if (this.pointerDown) this.pointerDown.gizmo = true;
  };

  private onTransformChange = (): void => {
    const drag = this.drag;
    const session = this.session;
    if (!drag || !session) return;
    const changes: TransformChange[] = [];
    if (drag.pivot) {
      const start = new Vector3(...drag.pivot.position);
      const delta = this.selectionPivot.quaternion.clone().multiply(new Quaternion(...drag.pivot.rotationQuaternion).invert()).normalize();
      for (const item of drag.items) {
        const record = session.entities.get(item.entityId);
        if (!record) continue;
        const position = new Vector3(...item.before.position).sub(start).applyQuaternion(delta).add(this.selectionPivot.position);
        const rotation = delta.clone().multiply(new Quaternion(...item.before.rotationQuaternion).normalize()).normalize();
        const after: TransformData = {
          position: [position.x, position.y, position.z],
          rotationQuaternion: [rotation.x, rotation.y, rotation.z, rotation.w],
          scale: [...item.before.scale]
        };
        setTransform(record.root, after);
        changes.push({ entityId: item.entityId, before: copyTransform(item.before), after });
      }
    } else {
      const item = drag.items[0];
      const record = session.entities.get(item.entityId);
      if (record) changes.push({ entityId: item.entityId, before: copyTransform(item.before), after: getTransform(record.root) });
    }
    updateSunLight(session);
    if (session.bake?.status.state !== 'stale') this.bakeController.refreshBake(session);
    this.options.onTransformPreview(changes);
  };

  private onTransformEnd = (): void => {
    const drag = this.drag;
    this.drag = null;
    if (!drag || !this.session) return;
    const changes: TransformChange[] = [];
    for (const item of drag.items) {
      const record = this.session.entities.get(item.entityId);
      if (!record) continue;
      const after = getTransform(record.root);
      if (transformChanged(item.before, after)) changes.push({ entityId: item.entityId, before: copyTransform(item.before), after });
    }
    this.visualEffects.syncShadowsAndRig(this.session);
    this.bakeController.refreshBake(this.session);
    if (changes.length) this.options.onTransformCommit(changes);
    else this.options.onTransformPreview([]);
  };

  private cancelDrag(): void {
    const pointerId = this.pointerDown?.pointerId;
    this.pointerDown = null;
    this.arrayController.finish();
    const drag = this.drag;
    this.drag = null;
    if (drag && this.session) {
      for (const item of drag.items) {
        const record = this.session.entities.get(item.entityId);
        if (record) setTransform(record.root, item.before);
      }
      updateSunLight(this.session);
      this.options.onTransformPreview([]);
      this.bakeController.refreshBake(this.session);
    }
    if (this.transform.dragging) {
      this.transform.reset();
      this.transform.pointerUp(null);
      this.transform.disconnect();
      this.transform.connect(this.renderer.domElement);
    }
    this.cameraRig.orbit.enabled = true;
    if (pointerId !== undefined) this.releasePointer(pointerId);
    if (drag) this.options.onTransformActive?.(false);
  }

  setArrayOptions(options: ArrayDragOptions): void {
    if (!this.disposed) this.arrayController.setOptions(options);
  }

  cancelInteraction(): boolean {
    const consumed = Boolean(this.arrayController.isActive() || this.drag || this.transform.dragging);
    if (!consumed) return false;
    const pointerId = this.pointerDown?.pointerId;
    this.pointerDown = null;
    this.arrayController.finish();
    this.cancelDrag();
    if (pointerId !== undefined) this.releasePointer(pointerId);
    return true;
  }

  private releasePointer(pointerId: number): void {
    const canvas = this.renderer.domElement;
    if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
  }

  private pickEntity(clientX: number, clientY: number): { record: EntityRecord; point: Vector3 } | null {
    const session = this.session;
    if (!session) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    this.pointer.set((clientX - rect.left) / rect.width * 2 - 1, -(clientY - rect.top) / rect.height * 2 + 1);
    const camera = this.cameraRig.camera;
    camera.updateMatrixWorld(true);
    this.raycaster.setFromCamera(this.pointer, camera);
    session.root.updateMatrixWorld(true);
    for (const hit of this.raycaster.intersectObjects(session.root.children, true)) {
      let object = hit.object;
      let visible = object.visible;
      while (object.parent && object.parent !== session.root) {
        object = object.parent;
        visible = visible && object.visible;
      }
      if (!visible) continue;
      const id = object.parent === session.root ? object.userData.__runtimeEntityId : undefined;
      const record = typeof id === 'string' ? session.entities.get(id) : undefined;
      if (!record) continue;
      const state = folderState(record.entity, session.folders);
      if (state.visible && (this.presentationMode !== 'editor' || !state.locked)) return { record, point: hit.point.clone() };
    }
    return null;
  }

  private onInteractionKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      if (this.cancelInteraction()) { event.preventDefault(); event.stopImmediatePropagation(); }
      return;
    }
    this.arrayController.handleKeyDown(event);
  };

  private onWindowBlur = (): void => {
    this.cancelInteraction();
    this.pointerDown = null;
  };

  private onArrayWheel = (event: WheelEvent): void => {
    this.arrayController.handleWheel(event);
  };

  private onPointerDown = (event: PointerEvent): void => {
    if (this.arrayController.isActive()) { this.arrayController.consumePointer(event); return; }
    if (event.button !== 0 || !event.isPrimary || this.disposed || this.contextState !== 'ready' || this.renderStopped) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width && rect.height && this.transform.enabled && this.transform.object && !this.transform.dragging) {
      this.cameraRig.camera.updateMatrixWorld(true);
      this.transform.getHelper().updateMatrixWorld(true);
      this.transform.pointerHover({ x: (event.clientX - rect.left) / rect.width * 2 - 1,
        y: -(event.clientY - rect.top) / rect.height * 2 + 1, button: event.button } as PointerEvent);
    }
    this.pointerDown = { x: event.clientX, y: event.clientY, pointerId: event.pointerId,
      gizmo: this.transform.dragging || this.transform.axis !== null, moved: false,
      additive: event.shiftKey || event.ctrlKey || event.metaKey };
    this.arrayController.tryPointerDown(event);
  };

  private onPointerMove = (event: PointerEvent): void => {
    const down = this.pointerDown;
    if (down?.pointerId === event.pointerId && Math.hypot(event.clientX - down.x, event.clientY - down.y) > 4) down.moved = true;
  };

  private onPointerCancel = (event: PointerEvent): void => {
    if (this.arrayController.getActivePointerId() === event.pointerId) {
      this.arrayController.consumePointer(event);
      this.cancelInteraction();
    } else if (this.pointerDown?.pointerId === event.pointerId) {
      this.cancelInteraction();
      this.pointerDown = null;
    }
  };

  private onLostPointerCapture = (event: PointerEvent): void => {
    if (this.arrayController.getActivePointerId() === event.pointerId || this.pointerDown?.pointerId === event.pointerId) {
      this.cancelInteraction();
      this.pointerDown = null;
    }
  };

  private onPointerUp = (event: PointerEvent): void => {
    const down = this.pointerDown;
    if (!down || down.pointerId !== event.pointerId) return;
    this.pointerDown = null;
    if (down.gizmo || down.moved || event.button !== 0 || Math.hypot(event.clientX - down.x, event.clientY - down.y) > 4) return;
    this.selectAtPointer(event, down.additive);
  };

  private selectAtPointer(event: PointerEvent, additive: boolean): void {
    if (!this.session) return;
    const hitId = this.pickEntity(event.clientX, event.clientY)?.record.entity.entityId;
    let next: string[];
    if (additive || event.shiftKey || event.ctrlKey || event.metaKey) {
      next = hitId ? (this.selection.includes(hitId) ? this.selection.filter((id) => id !== hitId) : [...this.selection, hitId]) : this.selection;
    } else {
      next = hitId ? [hitId] : [];
    }
    const changed = next.length !== this.selection.length || next.some((id, index) => id !== this.selection[index]);
    if (changed) {
      this.setSelection(next);
      this.options.onSelectionChange([...this.selection]);
    }
  }

  async upsertEntity(entity: SceneEntity, assets: ProjectAsset[]): Promise<void> {
    this.ensureOpen();
    const session = this.session;
    if (!session) {
      const error = new Error('没有已加载的场景');
      this.report('ENTITY_UPDATE_FAILED', '对象更新失败', error);
      throw error;
    }
    const version = (session.entityVersions.get(entity.entityId) ?? 0) + 1;
    session.entityVersions.set(entity.entityId, version);
    let object: RuntimeObject | undefined;
    let releasedBake = false;
    try {
      const parsed = SceneEntitySchema.parse(entity);
      assertEntitySupported(parsed);
      const manifest = validateAssets(assets);
      object = await createEntityObject(parsed, manifest, session.resources);
      if (this.disposed || this.session !== session || session.entityVersions.get(parsed.entityId) !== version) throw new SupersededError();
      const previous = session.entities.get(parsed.entityId);
      if (this.drag?.items.some((item) => item.entityId === parsed.entityId) ||
          this.arrayController.getActiveSourceEntityId() === parsed.entityId) this.cancelDrag();
      if (session.bake) { this.bakeController.releaseBakeApplication(session); releasedBake = true; }
      const stableRoot = previous?.root ?? new Group();
      applyObjectLighting(object, { entityId: parsed.entityId, name: parsed.name, kind: parsed.kind }, session.lighting, compileLighting(session.lighting));
      attachEntityContent(stableRoot, parsed, object);
      stableRoot.userData.__runtimeEntityId = parsed.entityId;
      if (!previous) session.root.add(stableRoot);
      if (object.helper) {
        object.helper.userData.__runtimeEntityId = parsed.entityId;
        session.root.add(object.helper);
      }
      const nextRecord: EntityRecord = { entity: parsed, root: stableRoot, object };
      session.entities.set(parsed.entityId, nextRecord);
      syncSunLight(session, session.environmentSettings.background);
      const documentIndex = session.document.entities.findIndex((item) => item.entityId === parsed.entityId);
      if (documentIndex < 0) session.document.entities.push(parsed); else session.document.entities[documentIndex] = parsed;
      clearGenerated(session, parsed.entityId);
      object = undefined;
      if (previous) {
        previous.object.root.removeFromParent();
        previous.object.helper?.removeFromParent();
        previous.object.dispose();
        previous.baseObject?.dispose();
      }
      session.assets = manifest;
      this.applyVisibility(session);
      this.entityVisuals.syncEntityProfileFromEntity(nextRecord);
      this.visualEffects.syncShadowsAndRig(session);
      this.refreshSelection();
      this.bakeController.refreshBake(session, true);
    } catch (error) {
      object?.dispose();
      if (releasedBake && !this.disposed && this.session === session) this.bakeController.refreshBake(session, true);
      if (this.disposed || this.session !== session || session.entityVersions.get(entity.entityId) !== version) {
        throw new SupersededError();
      }
      if (!(error instanceof SupersededError)) this.report('ENTITY_UPDATE_FAILED', `对象 ${entity.name} 更新失败`, error);
      throw error;
    }
  }

  removeEntity(entityId: string): void {
    const session = this.session;
    if (!session || this.disposed) return;
    const sky = session.environmentSettings.background;
    if (sky.kind === 'procedural' && sky.sunLightEntityId === entityId) throw new Error('方向光正与程序化天空关联，请先解除关联。');
    session.entityVersions.set(entityId, (session.entityVersions.get(entityId) ?? 0) + 1);
    const record = session.entities.get(entityId);
    if (!record) return;
    if (this.drag?.items.some((item) => item.entityId === entityId) ||
        this.arrayController.getActiveSourceEntityId() === entityId) this.cancelDrag();
    if (session.bake) this.bakeController.releaseBakeApplication(session);
    session.entities.delete(entityId);
    session.document.entities = session.document.entities.filter((item) => item.entityId !== entityId);
    clearGenerated(session, entityId);
    this.entityVisuals.onEntityRemoved(entityId);
    record.root.removeFromParent();
    record.object.helper?.removeFromParent();
    record.object.dispose();
    record.baseObject?.dispose();
    const selected = this.selection.includes(entityId);
    if (selected) this.selection = this.selection.filter((id) => id !== entityId);
    this.visualEffects.syncShadowsAndRig(session);
    this.refreshSelection();
    this.bakeController.refreshBake(session, true);
    if (selected) this.options.onSelectionChange([...this.selection]);
  }

  async setTransientModelParameters(entityId: string, values: Record<string, ModelParameterValue>): Promise<void> {
    this.ensureOpen();
    const session = this.session;
    const record = session?.entities.get(entityId);
    if (!session || !record || record.entity.kind !== 'model' || !record.entity.assetId) throw new Error('参数脚本的模型对象不存在');
    if (this.presentationMode !== 'preview' && this.presentationMode !== 'viewer') throw new Error('参数脚本只能在实时预览或 Viewer 中运行');
    const asset = session.assets.find((item) => item.assetId === record.entity.assetId && item.kind === 'model');
    if (!asset) throw new Error('参数脚本的模型资源不可用');
    const resolved = resolveModelParameters(asset, values, session.assets);
    if (!resolved.pack || resolved.incompatible.length) throw new Error('参数脚本返回了不兼容的实例参数');
    const version = (session.entityVersions.get(entityId) ?? 0) + 1;
    const modeVersion = this.presentationVersion;
    session.entityVersions.set(entityId, version);

    if (!session.bake && record.object.applyTransientModelParameters) {
      const pendingImages = new Map<string, ProjectAsset>();
      for (const definition of resolved.pack.parameters) {
        if (definition.kind !== 'image') continue;
        const value = resolved.values.get(definition.key);
        if (value === null) continue;
        const imageAssetId = value as string;
        if (pendingImages.has(imageAssetId)) continue;
        const image = session.assets.find((candidate) => candidate.assetId === imageAssetId && candidate.kind === 'image');
        if (!image) throw new Error(`模型参数 ${definition.label} 的图片不可用`);
        pendingImages.set(imageAssetId, image);
      }
      const acquiredLeases: Array<import('./AssetResources').Lease<import('three').Texture>> = [];
      const imageMap = new Map<string, import('three').Texture>();
      let leasesTransferred = false;
      try {
        if (pendingImages.size > 0) {
          const acquired = await Promise.all([...pendingImages.entries()].map(async ([imgId, image]) => {
            const imgLease = await session.resources.acquireModelImage(image);
            acquiredLeases.push(imgLease);
            return [imgId, imgLease.value] as const;
          }));
          for (const [imgId, tex] of acquired) imageMap.set(imgId, tex);
        }
        if (this.disposed || this.session !== session || session.entities.get(entityId) !== record ||
            session.entityVersions.get(entityId) !== version || this.presentationVersion !== modeVersion) {
          throw new SupersededError();
        }
        this.entityVisuals.withoutTransientOverrides(() => {
          leasesTransferred = true;
          const touched = record.object.applyTransientModelParameters!(resolved, imageMap, acquiredLeases);
          if (touched.size > 0) this.entityVisuals.invalidateMaterials(touched);
        });
        record.transientParametersActive = true;
        this.entityVisuals.updateHighlightBoxes();
        const selectionBox = this.selectionBoxes.get(entityId);
        if (selectionBox) objectBox(record, selectionBox.box);
        return;
      } catch (error) {
        if (!leasesTransferred) {
          for (const leaseItem of acquiredLeases) leaseItem.release();
        }
        if (this.disposed || this.session !== session || session.entityVersions.get(entityId) !== version || this.presentationVersion !== modeVersion) {
          throw new SupersededError();
        }
        throw error;
      }
    }

    const entity: SceneEntity = { ...record.entity, parameters: { ...record.entity.parameters, modelParameters: { ...resolved.compatible } } };
    let object: RuntimeObject | undefined;
    try {
      object = await createEntityObject(entity, session.assets, session.resources);
      if (this.disposed || this.session !== session || session.entities.get(entityId) !== record ||
          session.entityVersions.get(entityId) !== version || this.presentationVersion !== modeVersion) throw new SupersededError();
      applyObjectLighting(object, { entityId, name: entity.name, kind: entity.kind }, session.lighting, compileLighting(session.lighting));
      object.root.position.set(0, 0, 0);
      object.root.quaternion.identity();
      object.root.scale.set(1, 1, 1);
      object.root.updateMatrix();
      if (session.bake) this.bakeController.releaseBakeApplication(session);
      const previous = record.object;
      previous.root.removeFromParent();
      record.root.add(object.root);
      record.object = object;
      object = undefined;
      if (record.baseObject) previous.dispose();
      else record.baseObject = previous;
      this.applyVisibility(session);
      this.entityVisuals.syncEntityProfileFromEntity(record);
      this.bakeController.refreshBake(session, true);
    } catch (error) {
      object?.dispose();
      if (this.disposed || this.session !== session || session.entityVersions.get(entityId) !== version || this.presentationVersion !== modeVersion) {
        throw new SupersededError();
      }
      throw error;
    }
  }

  clearTransientModelParameters(entityId: string): void {
    const session = this.session;
    if (!session || this.disposed) return;
    session.entityVersions.set(entityId, (session.entityVersions.get(entityId) ?? 0) + 1);
    const record = session.entities.get(entityId);
    if (!record || (!record.baseObject && !record.transientParametersActive)) return;
    if (record.baseObject) {
      if (session.bake) this.bakeController.releaseBakeApplication(session);
      restoreTransientModel(record);
      this.applyVisibility(session);
      this.entityVisuals.syncEntityProfileFromEntity(record);
      this.bakeController.refreshBake(session, true);
      return;
    }
    this.entityVisuals.withoutTransientOverrides(() => {
      const touched = restoreTransientModel(record);
      if (touched && touched.size > 0) this.entityVisuals.invalidateMaterials(touched);
    });
    this.entityVisuals.updateHighlightBoxes();
    const selectionBox = this.selectionBoxes.get(entityId);
    if (selectionBox) objectBox(record, selectionBox.box);
  }

  async setGeneratedModels(entityId: string, models: GeneratedModel[]): Promise<void> {
    this.ensureOpen();
    const session = this.session;
    const record = session?.entities.get(entityId);
    if (!session || !record || record.entity.kind !== 'model-generator') throw new Error('模型生成器不存在');
    if (!Array.isArray(models)) { clearGenerated(session, entityId); throw new Error('生成器快照无效'); }
    if (!models.length) { clearGenerated(session, entityId); return; }
    if (this.presentationMode === 'editor') { clearGenerated(session, entityId); throw new Error('编辑模式不显示生成器的运行态模型'); }
    let snapshot: GeneratedModel[];
    try {
      const config = ModelGeneratorParametersSchema.parse(record.entity.parameters);
      if (models.length > config.maxInstances) throw new Error('生成器快照超过实例数量上限');
      const ids = new Set<string>();
      snapshot = models.map((model) => {
        if (!model || typeof model.id !== 'string' || !model.id.trim() || model.id.length > 300 || ids.has(model.id)) {
          throw new Error('生成器快照中的实例编号无效或重复');
        }
        ids.add(model.id);
        return { id: model.id, transform: TransformSchema.parse(model.transform) };
      }).sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
    } catch (error) {
      clearGenerated(session, entityId);
      throw error;
    }
    const asset = session.assets.find((item) => item.assetId === record.entity.assetId && item.kind === 'model');
    if (!asset) { clearGenerated(session, entityId); throw new Error('生成器的模型资源不存在'); }
    const assetVersion = modelAssetVersion(asset);
    let state = session.generators.get(entityId);
    if (state && state.assetVersion !== assetVersion) { clearGenerated(session, entityId); state = undefined; }
    if (!state) {
      const root = new Group();
      root.name = `生成器 ${record.entity.name}`;
      state = { root, models: new Map(), assetVersion, version: 0, key: null, pendingKey: null, pending: null };
      session.generators.set(entityId, state);
      session.root.add(root);
    }
    const current = state;
    const key = JSON.stringify(snapshot);
    if (current.pendingKey === key && current.pending) return current.pending;
    if (current.key === key) {
      current.version++;
      current.pendingKey = null;
      current.pending = null;
      this.applyVisibility(session);
      return;
    }
    const version = ++current.version;
    current.pendingKey = key;
    current.root.visible = false;
    const isCurrent = () => !this.disposed && this.session === session &&
      session.generators.get(entityId) === current && current.version === version && session.entities.get(entityId) === record;
    const work = (async () => {
      const created = new Map<string, RuntimeObject>();
      try {
        const outcomes = await Promise.allSettled(snapshot.filter((model) => !current.models.has(model.id)).map(async (model) => {
          const object = await createModelObject(session.resources, asset, model.transform);
          created.set(model.id, object);
        }));
        if (!isCurrent()) return;
        const failed = outcomes.find((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected');
        if (failed) throw failed.reason;
        const next = new Map<string, RuntimeObject>();
        const resolve = compileLighting(session.lighting);
        const subject = { entityId, name: record.entity.name, kind: record.entity.kind };
        for (const model of snapshot) {
          const object = current.models.get(model.id) ?? created.get(model.id)!;
          setTransform(object.root, model.transform);
          applyObjectLighting(object, subject, session.lighting, resolve);
          current.root.add(object.root);
          next.set(model.id, object);
        }
        for (const [id, object] of current.models) {
          if (!next.has(id)) { object.root.removeFromParent(); object.dispose(); }
        }
        current.models = next;
        current.key = key;
        current.pendingKey = null;
        created.clear();
        this.applyVisibility(session);
      } catch (error) {
        if (isCurrent()) clearGenerated(session, entityId);
        throw error;
      } finally {
        for (const object of created.values()) object.dispose();
        if (current.version === version) { current.pendingKey = null; current.pending = null; }
      }
    })();
    current.pending = work;
    return work;
  }

  private applyLighting(session: SceneSession, settings: SceneLightingSettings): void {
    session.ambient.intensity = settings.ambientIntensity;
    this.renderer.shadowMap.enabled = settings.shadows;
    this.renderer.toneMappingExposure = settings.exposure;
    const resolve = compileLighting(settings);
    for (const record of session.entities.values()) {
      const subject = { entityId: record.entity.entityId, name: record.entity.name, kind: record.entity.kind };
      applyObjectLighting(record.object, subject, settings, resolve);
      if (record.baseObject) applyObjectLighting(record.baseObject, subject, settings, resolve);
      for (const model of session.generators.get(record.entity.entityId)?.models.values() ?? []) applyObjectLighting(model, subject, settings, resolve);
    }
    applyObjectLighting(session.environment, environmentSubject(session.environmentSettings, session.assets), settings, resolve);
    session.lighting = settings;
  }

  setLighting(settings: SceneLightingSettings): void {
    const session = this.session;
    if (!session || this.disposed) {
      const error = new Error(this.disposed ? '场景运行时已释放' : '没有已加载的场景');
      this.report('LIGHTING_UPDATE_FAILED', '灯光设置更新失败', error);
      throw error;
    }
    const previous = session.lighting;
    let applying = false;
    try {
      const parsed = validateLighting(settings);
      const bakeKey = (value: SceneLightingSettings['bake']): string =>
        Object.keys(value).length ? JSON.stringify(BakeResultSchema.parse(value)) : '';
      if (bakeKey(parsed.bake) !== bakeKey(previous.bake)) {
        throw new Error('更改烘焙产物需要重新准备完整场景，原结果保持不变。');
      }
      applying = true;
      this.applyLighting(session, parsed);
      this.visualEffects.sync(session, this.presentationMode);
      this.postProcess.setSettings(resolveLightingVisualSettings(parsed).bloom);
      this.bakeController.refreshBake(session);
    } catch (error) {
      let failure: unknown = error;
      let restored = true;
      if (applying) {
        try {
          this.applyLighting(session, previous);
          this.visualEffects.sync(session, this.presentationMode);
          this.postProcess.setSettings(resolveLightingVisualSettings(previous).bloom);
        } catch (rollbackError) {
          restored = false;
          failure = new AggregateError([error, rollbackError], '灯光设置更新失败，且无法恢复原设置');
        }
      }
      this.report('LIGHTING_UPDATE_FAILED', restored ? '灯光设置更新失败，原设置保持不变' : '灯光设置更新失败，且无法恢复原设置', failure);
      throw failure;
    }
  }

  async setEnvironment(settings: SceneEnvironmentSettings, assets: ProjectAsset[]): Promise<void> {
    this.ensureOpen();
    if (this.contextState === 'lost' || this.contextState === 'failed') throw new Error('WebGL 上下文尚未恢复，不能更新环境。');
    const session = this.session;
    if (!session) {
      const error = new Error('没有已加载的场景');
      this.report('ENVIRONMENT_UPDATE_FAILED', '环境设置更新失败', error);
      throw error;
    }
    if (session.bake && this.presentationMode === 'editor' && JSON.stringify(settings) !== JSON.stringify(session.environmentSettings)) {
      const parsed = EnvironmentSchema.parse(settings);
      assertEnvironmentSupported(parsed);
      const document = { ...bakeDocument(session), environment: parsed, camera: this.captureCamera() };
      const selected = [...this.selection];
      await this.load(document, assets, { resolveAssetUrl: session.resolveAssetUrl });
      this.setSelection(selected);
      if (selected.length) this.options.onSelectionChange([...this.selection]);
      return;
    }
    const version = ++session.environmentVersion;
    session.environmentPending = true;
    const checkCurrent = () => {
      if (this.disposed || this.session !== session || session.environmentVersion !== version) throw new SupersededError();
    };
    let prepared: PreparedEnvironment | undefined;
    let committed = false;
    try {
      const parsed = EnvironmentSchema.parse(settings);
      assertEnvironmentSupported(parsed);
      const sunId = parsed.background.kind === 'procedural' ? parsed.background.sunLightEntityId : undefined;
      if (sunId && session.entities.get(sunId)?.entity.kind !== 'directional-light') throw new Error('程序化天空关联的方向光不存在。');
      const manifest = validateAssets(assets);
      prepared = await prepareEnvironment(parsed, manifest, session.resources, this.pmrem, checkCurrent);
      checkCurrent();
      applyObjectLighting(prepared, environmentSubject(parsed, manifest), session.lighting, compileLighting(session.lighting));
      const previous = session.environment;
      session.root.add(prepared.root);
      try {
        applyEnvironment(this.scene, prepared);
      } catch (error) {
        prepared.root.removeFromParent();
        applyEnvironment(this.scene, previous);
        throw error;
      }
      if (session.bake) this.bakeController.releaseBakeApplication(session);
      session.environment = prepared;
      session.environmentSettings = parsed;
      session.assets = manifest;
      prepared = undefined;
      committed = true;
      previous.dispose();
      syncSunLight(session, parsed.background);
      this.visualEffects.syncFog(parsed);
      this.visualEffects.syncEnvironmentIbl(session);
      this.visualEffects.syncShadowsAndRig(session);
      this.refreshSelection();
      this.bakeController.refreshBake(session, true);
    } catch (error) {
      prepared?.dispose();
      if (this.disposed || this.session !== session || session.environmentVersion !== version) {
        throw new SupersededError();
      }
      if (!(error instanceof SupersededError)) {
        this.report('ENVIRONMENT_UPDATE_FAILED', committed ? '环境已更新，但旧环境清理失败' : '环境设置更新失败，原设置保持不变', error);
      }
      throw error;
    } finally {
      if (session.environmentVersion === version) {
        session.environmentPending = false;
        if (session.restoreEnvironment) queueMicrotask(() => this.restoreSessionEnvironment(session));
      }
    }
  }

  setEntityTransforms(changes: Array<{ entityId: string; transform: TransformData }>): void {
    this.ensureOpen();
    const session = this.session;
    if (!session) throw new Error('没有已加载的场景');
    if (this.drag?.items.some((item) => changes.some((change) => change.entityId === item.entityId)) ||
        changes.some((change) => change.entityId === this.arrayController.getActiveSourceEntityId())) this.cancelDrag();
    const ids = new Set<string>();
    const items = changes.map((change) => {
      if (ids.has(change.entityId)) throw new Error('变换包含重复对象');
      ids.add(change.entityId);
      const record = session.entities.get(change.entityId);
      if (!record) throw new Error('变换对象已不存在');
      return { record, before: getTransform(record.root), previous: copyTransform(record.entity.transform), after: TransformSchema.parse(change.transform) };
    });
    try {
      for (const item of items) {
        setTransform(item.record.root, item.after);
        item.record.entity.transform = copyTransform(item.after);
      }
      updateSunLight(session);
      this.visualEffects.syncShadowsAndRig(session);
      this.refreshSelection();
      this.bakeController.refreshBake(session);
    } catch (error) {
      for (const item of items) {
        setTransform(item.record.root, item.before);
        item.record.entity.transform = item.previous;
      }
      updateSunLight(session);
      this.refreshSelection();
      throw error;
    }
  }

  setTransientTransform(entityId: string, transform: TransformData): void {
    const session = this.session;
    const record = session?.entities.get(entityId);
    if (!session || !record || this.disposed) return;
    try {
      if (this.drag?.items.some((item) => item.entityId === entityId) ||
          this.arrayController.getActiveSourceEntityId() === entityId) this.cancelDrag();
      setTransform(record.root, TransformSchema.parse(transform));
      updateSunLight(session);
      this.bakeController.refreshBake(session);
    } catch (error) {
      this.report('TRANSFORM_INVALID', `对象 ${record.entity.name} 的临时变换无效`, error);
    }
  }

  private canChangeCamera(): boolean {
    return !this.disposed && this.contextState === 'ready' && !this.renderStopped &&
      this.session !== null && !this.drag && !this.arrayController.isActive() && !this.transform.dragging;
  }

  setCameraProjection(projection: SceneCameraSettings['projection']): void { this.cameraRig.setCameraProjection(projection); }
  restoreRegionCamera(pose: SceneRegionCamera): void { this.cameraRig.restoreRegionCamera(pose); }
  setViewPreset(preset: CameraViewPreset): boolean { return this.cameraRig.setViewPreset(preset); }
  handleViewHelperClick(event: MouseEvent): void { this.cameraRig.handleViewHelperClick(event); }
  captureCamera(): SceneCameraSettings { return this.cameraRig.captureCamera(); }
  startPatrol(entityId: string): void { this.ensureOpen(); this.cameraRig.startPatrol(entityId); }
  stopPatrol(): void { this.cameraRig.stopPatrol(); }
  controlPatrol(command: TwinPatrolCommand, routeIdOrOptions?: Id | { routeId?: Id; progress?: number }): void {
    if (!this.disposed) this.cameraRig.controlPatrol(command, routeIdOrOptions);
  }
  focusSelection(): void { this.cameraRig.focusSelection(); }
  focusAll(): void { this.cameraRig.focusAll(); }
  focusEntity(entityId: Id, durationMs?: number): void { this.cameraRig.focusEntity(entityId, durationMs); }
  projectEntitiesToViewport(entityIds?: Id[]): TwinProjectedMarker[] {
    return this.cameraRig.projectEntitiesToViewport(entityIds);
  }

  dispose(): void {
    if (this.disposed) return;
    this.cancelDrag();
    this.cameraRig.stopPatrol();
    this.disposed = true;
    this.loadVersion++;
    this.loadBakeAbort?.abort();
    this.loadBakeAbort = null;
    this.renderer.setAnimationLoop(null);
    this.timer.dispose();
    this.resizeObserver?.disconnect();
    window.removeEventListener('resize', this.resize);
    window.removeEventListener('keydown', this.onInteractionKeyDown, true);
    window.removeEventListener('blur', this.onWindowBlur);
    const canvas = this.renderer.domElement;
    canvas.removeEventListener('pointerdown', this.onPointerDown, true);
    canvas.removeEventListener('pointermove', this.onPointerMove, true);
    canvas.removeEventListener('pointerup', this.onPointerUp, true);
    canvas.removeEventListener('pointercancel', this.onPointerCancel, true);
    canvas.removeEventListener('lostpointercapture', this.onLostPointerCapture);
    canvas.removeEventListener('wheel', this.onArrayWheel, true);
    canvas.removeEventListener('webglcontextlost', this.onContextLost);
    canvas.removeEventListener('webglcontextrestored', this.onContextRestored);
    this.transform.removeEventListener('mouseDown', this.onTransformStart);
    this.transform.removeEventListener('objectChange', this.onTransformChange);
    this.transform.removeEventListener('mouseUp', this.onTransformEnd);
    this.transform.removeEventListener('dragging-changed', this.onDraggingChanged);
    this.transform.detach();
    this.transform.getHelper().removeFromParent();
    this.transform.dispose();
    this.cameraRig.dispose();
    this.clearSelectionBoxes();
    this.entityVisuals.dispose();
    this.visualEffects.dispose();
    this.postProcess.dispose();
    this.scene.background = null;
    this.scene.environment = null;
    if (this.session) disposeSession(this.session);
    this.session = null;
    this.pmrem.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.labels.domElement.remove();
    canvas.remove();
  }
}
