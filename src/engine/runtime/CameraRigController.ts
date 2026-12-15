import {
  Box3, MathUtils, MOUSE, OrthographicCamera, PerspectiveCamera, Quaternion,
  Sphere, Vector3, type Camera, type WebGLRenderer
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { TransformControls } from 'three/addons/controls/TransformControls.js';
import { ViewHelper } from 'three/addons/helpers/ViewHelper.js';
import type { CameraViewPreset, PresentationMode, SceneViewState } from '../../shared/engine';
import { PatrolRouteParametersSchema, RegionCameraSchema } from '../../shared/schema';
import type {
  Id, SceneCameraSettings, SceneRegionCamera, TwinHighlightLevel, TwinPatrolCommand, TwinProjectedMarker
} from '../../shared/types';
import {
  CAMERA_VIEWS, folderState, objectBox, ORTHOGRAPHIC_HEIGHT, type PatrolState, type SceneSession
} from './types';

interface CameraTransition {
  startPos: Vector3;
  endPos: Vector3;
  startTarget: Vector3;
  endTarget: Vector3;
  startZoom: number;
  endZoom: number;
  targetNear: number;
  targetFar: number;
  elapsed: number;
  durationSec: number;
}

function observeOrbitInput(
  canvas: HTMLCanvasElement,
  orbit: OrbitControls<PerspectiveCamera | OrthographicCamera>,
  notify: () => void
): () => void {
  const position = new Vector3(), target = new Vector3(), rotation = new Quaternion();
  let input: Event | null = null;
  let zoom = 1;
  const beforeInput = (event: PointerEvent | WheelEvent) => {
    if (!orbit.enabled || (event instanceof PointerEvent ? !event.buttons : !event.deltaY)) return;
    input = event;
    position.copy(orbit.object.position);
    rotation.copy(orbit.object.quaternion);
    target.copy(orbit.target);
    zoom = orbit.object.zoom;
  };
  const afterInput = (event: Event) => {
    if (input !== event) return;
    input = null;
    if (zoom !== orbit.object.zoom || !target.equals(orbit.target) || !position.equals(orbit.object.position) ||
      !rotation.equals(orbit.object.quaternion)) notify();
  };
  const listeners = new AbortController();
  for (const type of ['pointermove', 'wheel'] as const) {
    canvas.addEventListener(type, beforeInput, { capture: true, passive: true, signal: listeners.signal });
    window.addEventListener(type, afterInput, { passive: true, signal: listeners.signal });
  }
  return () => listeners.abort();
}

const LIGHT_KINDS = new Set([
  'ambient-light', 'directional-light', 'point-light', 'spot-light', 'hemisphere-light', 'rect-area-light'
]);
const NON_SPATIAL_MARKER_KINDS = new Set([
  ...LIGHT_KINDS,
  'patrol-route',
  'model-generator'
]);

export interface CameraRigHost {
  container: HTMLElement;
  renderer: WebGLRenderer;
  transform: TransformControls;
  showViewHelper: boolean;
  getSession(): SceneSession | null;
  getSelection(): string[];
  getPresentationMode(): PresentationMode;
  isDisposed(): boolean;
  canChangeCamera(): boolean;
  onCameraChanged(camera: PerspectiveCamera | OrthographicCamera): void;
  onViewChange?(view: SceneViewState): void;
  onOrbitChange?(): void;
  onPatrolChanged?(entityId: string | null): void;
  onError(code: string, message: string, error?: unknown): void;
  getEntityMarkerMeta?(entityId: string): { status?: string; alarmLevel?: TwinHighlightLevel } | null;
}

export class CameraRigController {
  camera: PerspectiveCamera | OrthographicCamera;
  orbit: OrbitControls<PerspectiveCamera | OrthographicCamera>;
  readonly viewHelper: (ViewHelper & { camera: Camera }) | null;
  private unobserveOrbitInput?: () => void;
  private readonly viewDirection = new Vector3();
  private lastViewState: SceneViewState | null = null;
  private patrol: PatrolState | null = null;
  private transition: CameraTransition | null = null;
  private disposed = false;

  constructor(private readonly host: CameraRigHost) {
    this.camera = new PerspectiveCamera(50, 1, 0.1, 2000);
    this.camera.position.set(10, 8, 10);
    this.orbit = new OrbitControls(this.camera, host.renderer.domElement);
    this.orbit.target.set(0, 0, 0);
    this.orbit.enableDamping = true;
    this.orbit.mouseButtons.LEFT = null;
    this.orbit.mouseButtons.RIGHT = MOUSE.ROTATE;
    this.viewHelper = host.showViewHelper
      ? new ViewHelper(this.camera, host.renderer.domElement) as ViewHelper & { camera: Camera }
      : null;
    if (this.viewHelper) {
      this.viewHelper.location.top = 12;
      this.viewHelper.location.right = 16;
      this.viewHelper.setLabels('X', 'Y', 'Z');
    }
    this.attachOrbitObserver(this.orbit);
  }

  private attachOrbitObserver(orbit: OrbitControls<PerspectiveCamera | OrthographicCamera>): void {
    this.unobserveOrbitInput?.();
    this.unobserveOrbitInput = observeOrbitInput(this.host.renderer.domElement, orbit, () => {
      this.transition = null;
      this.host.onOrbitChange?.();
    });
  }

  makeCamera(settings: SceneCameraSettings): PerspectiveCamera | OrthographicCamera {
    const camera = settings.projection === 'perspective'
      ? new PerspectiveCamera(settings.fov, 1, settings.near, settings.far)
      : new OrthographicCamera(-ORTHOGRAPHIC_HEIGHT / 2, ORTHOGRAPHIC_HEIGHT / 2, ORTHOGRAPHIC_HEIGHT / 2, -ORTHOGRAPHIC_HEIGHT / 2, settings.near, settings.far);
    camera.position.fromArray(settings.position);
    camera.zoom = settings.zoom;
    camera.lookAt(new Vector3().fromArray(settings.target));
    camera.updateProjectionMatrix();
    return camera;
  }

  createOrbitForCamera(camera: PerspectiveCamera | OrthographicCamera, target: [number, number, number]): OrbitControls<PerspectiveCamera | OrthographicCamera> {
    const nextOrbit = new OrbitControls(camera, this.host.renderer.domElement);
    nextOrbit.target.fromArray(target);
    nextOrbit.enableDamping = true;
    nextOrbit.mouseButtons.LEFT = null;
    nextOrbit.mouseButtons.RIGHT = MOUSE.ROTATE;
    return nextOrbit;
  }

  commitCameraSwap(camera: PerspectiveCamera | OrthographicCamera, nextOrbit: OrbitControls<PerspectiveCamera | OrthographicCamera>): OrbitControls<PerspectiveCamera | OrthographicCamera> {
    const previousOrbit = this.orbit;
    this.transition = null;
    this.camera = camera;
    this.orbit = nextOrbit;
    this.host.transform.camera = camera;
    this.host.onCameraChanged(camera);
    this.resize();
    this.stopPatrol();
    this.attachOrbitObserver(nextOrbit);
    return previousOrbit;
  }

  resize(): { width: number; height: number } {
    const width = Math.max(1, this.host.container.clientWidth);
    const height = Math.max(1, this.host.container.clientHeight);
    const aspect = width / height;
    if (this.camera instanceof PerspectiveCamera) {
      this.camera.aspect = aspect;
    } else {
      this.camera.left = -ORTHOGRAPHIC_HEIGHT / 2 * aspect;
      this.camera.right = ORTHOGRAPHIC_HEIGHT / 2 * aspect;
      this.camera.top = ORTHOGRAPHIC_HEIGHT / 2;
      this.camera.bottom = -ORTHOGRAPHIC_HEIGHT / 2;
    }
    this.camera.updateProjectionMatrix();
    return { width, height };
  }

  renderViewHelper(): void {
    const helper = this.viewHelper;
    if (!helper) return;
    helper.camera = this.camera;
    helper.center.copy(this.orbit.target);
    const autoClear = this.host.renderer.autoClear;
    this.host.renderer.autoClear = false;
    try { helper.render(this.host.renderer); }
    finally { this.host.renderer.autoClear = autoClear; }
  }

  notifyViewChange(): void {
    const session = this.host.getSession();
    if (!this.host.onViewChange || !session || this.host.isDisposed()) return;
    const direction = this.viewDirection.subVectors(this.camera.position, this.orbit.target);
    const distance = direction.length();
    let preset: SceneViewState['preset'] = 'free';
    if (Number.isFinite(distance) && distance > 0) {
      direction.divideScalar(distance);
      preset = CAMERA_VIEWS.find((view) => direction.distanceToSquared(view.direction) < 1e-6)?.preset ?? 'free';
    }
    const projection = this.camera instanceof PerspectiveCamera ? 'perspective' : 'orthographic';
    if (this.lastViewState?.projection === projection && this.lastViewState.preset === preset) return;
    this.lastViewState = { projection, preset };
    this.host.onViewChange({ ...this.lastViewState });
  }

  private prepareCameraChange(): void {
    this.transition = null;
    this.stopPatrol();
    const enableDamping = this.orbit.enableDamping;
    this.orbit.enableDamping = false;
    try { this.orbit.update(); }
    finally { this.orbit.enableDamping = enableDamping; }
  }

  private finishCameraChange(): void {
    this.orbit.update();
    this.camera.updateMatrixWorld(true);
    this.notifyViewChange();
  }

  bindCamera(camera: PerspectiveCamera | OrthographicCamera): void {
    this.transition = null;
    this.camera = camera;
    this.orbit.object = camera;
    this.host.transform.camera = camera;
    this.host.onCameraChanged(camera);
    this.resize();
    this.finishCameraChange();
  }

  setCameraProjection(projection: SceneCameraSettings['projection']): void {
    if (!this.host.canChangeCamera()) return;
    if (projection !== 'perspective' && projection !== 'orthographic') {
      this.host.onError('CAMERA_PROJECTION_INVALID', `不支持的相机投影：${projection}`);
      return;
    }
    this.prepareCameraChange();
    const settings = this.captureCamera();
    if (settings.projection === projection) {
      this.finishCameraChange();
      return;
    }
    const distance = this.camera.position.distanceTo(this.orbit.target);
    const perspectiveHeight = 2 * distance * Math.tan(MathUtils.degToRad(settings.fov) / 2);
    const height = (settings.projection === 'perspective' ? perspectiveHeight : ORTHOGRAPHIC_HEIGHT) / settings.zoom;
    const zoom = (projection === 'perspective' ? perspectiveHeight : ORTHOGRAPHIC_HEIGHT) / height;
    if (!Number.isFinite(height) || height <= 0 || !Number.isFinite(zoom) || zoom <= 0) {
      this.host.onError('CAMERA_PROJECTION_INVALID', '当前相机距离或缩放无效，无法切换投影');
      return;
    }
    const camera = this.makeCamera({ ...settings, projection, zoom });
    camera.quaternion.copy(this.camera.quaternion);
    camera.up.copy(this.camera.up);
    this.bindCamera(camera);
  }

  restoreRegionCamera(pose: SceneRegionCamera): void {
    const session = this.host.getSession();
    if (!session || !this.host.canChangeCamera()) throw new Error('场景尚未就绪，无法定位区域视角。');
    const checked = RegionCameraSchema.safeParse(pose);
    if (!checked.success) throw new Error(checked.error.issues[0]?.message ?? '区域视角无效。');
    const camera = this.makeCamera({ ...checked.data, near: this.camera.near, far: this.camera.far });
    this.prepareCameraChange();
    session.perspectiveFov = checked.data.fov;
    this.orbit.target.fromArray(checked.data.target);
    this.bindCamera(camera);
  }

  setViewPreset(preset: CameraViewPreset): boolean {
    if (!this.host.canChangeCamera()) return false;
    const view = CAMERA_VIEWS.find((item) => item.preset === preset);
    if (!view) {
      this.host.onError('CAMERA_VIEW_INVALID', `不支持的相机视角：${preset}`);
      return false;
    }
    const target = this.orbit.target.clone();
    const distance = this.camera.position.distanceTo(target);
    if (!Number.isFinite(distance) || distance <= 0) {
      this.host.onError('CAMERA_VIEW_INVALID', '相机与观察目标的距离无效，无法切换视角');
      return false;
    }
    this.prepareCameraChange();
    this.orbit.target.copy(target);
    this.camera.position.copy(target).addScaledVector(view.direction, distance);
    this.finishCameraChange();
    return true;
  }

  handleViewHelperClick(event: MouseEvent): void {
    const helper = this.viewHelper;
    if (!helper || event.button !== 0 || !this.host.canChangeCamera()) return;
    this.prepareCameraChange();
    const distance = this.camera.position.distanceTo(this.orbit.target);
    if (!Number.isFinite(distance) || distance <= 0) {
      this.host.onError('CAMERA_VIEW_INVALID', '相机与观察目标的距离无效，无法切换视角');
      return;
    }
    helper.camera = this.camera;
    helper.center.copy(this.orbit.target);
    helper.quaternion.copy(this.camera.quaternion).invert();
    helper.updateMatrixWorld(true);
    if (!helper.handleClick(event)) return;
    helper.update(1);
    this.finishCameraChange();
  }

  captureCamera(): SceneCameraSettings {
    const session = this.host.getSession();
    return {
      projection: this.camera instanceof PerspectiveCamera ? 'perspective' : 'orthographic',
      position: [this.camera.position.x, this.camera.position.y, this.camera.position.z],
      target: [this.orbit.target.x, this.orbit.target.y, this.orbit.target.z],
      fov: this.camera instanceof PerspectiveCamera ? this.camera.fov : session?.perspectiveFov ?? 50,
      near: this.camera.near,
      far: this.camera.far,
      zoom: this.camera.zoom
    };
  }

  startPatrol(entityId: string): void {
    const session = this.host.getSession();
    if (!this.host.canChangeCamera()) return;
    const mode = this.host.getPresentationMode();
    if (mode !== 'preview' && mode !== 'viewer') throw new Error('巡检只能在运行预览或 Viewer 中开始');
    const record = session?.entities.get(entityId);
    if (!session || !record || record.entity.kind !== 'patrol-route') throw new Error('所选巡检路线不存在');
    if (!folderState(record.entity, session.folders).visible) throw new Error('巡检路线已隐藏，不能开始');
    const route = PatrolRouteParametersSchema.parse(record.entity.parameters);
    if (route.waypoints.length < 2) throw new Error('巡检路线至少需要两个视点');
    session.root.updateMatrixWorld(true);
    const positions = route.waypoints.map((point) => ({
      position: new Vector3(...point.position).applyMatrix4(record.root.matrixWorld),
      target: new Vector3(...point.target).applyMatrix4(record.root.matrixWorld),
      durationSeconds: point.durationSeconds
    }));
    if (positions.some((point) => ![...point.position.toArray(), ...point.target.toArray()].every(Number.isFinite) || point.position.distanceToSquared(point.target) < 1e-12)) {
      throw new Error('巡检路线的世界坐标无效，请检查对象缩放和视点');
    }
    const pose = this.camera.clone();
    const points = positions.map((point) => {
      pose.position.copy(point.position);
      pose.lookAt(point.target);
      return { ...point, rotation: pose.quaternion.clone(), distance: point.position.distanceTo(point.target) };
    });
    this.prepareCameraChange();
    const orbitEnabled = this.orbit.enabled;
    this.orbit.enabled = false;
    this.patrol = { entityId, points, loop: route.loop, index: 0, elapsed: 0, paused: false, orbitEnabled };
    this.camera.position.copy(points[0].position);
    this.orbit.target.copy(points[0].target);
    this.camera.lookAt(this.orbit.target);
    this.host.onPatrolChanged?.(entityId);
  }

  stopPatrol(): void {
    const patrol = this.patrol;
    if (!patrol) return;
    this.patrol = null;
    this.orbit.enabled = patrol.orbitEnabled;
    this.host.onPatrolChanged?.(null);
  }

  controlPatrol(command: TwinPatrolCommand, routeIdOrOptions?: Id | { routeId?: Id; progress?: number }): void {
    const mode = this.host.getPresentationMode();
    if (this.host.isDisposed() || (mode !== 'preview' && mode !== 'viewer')) return;
    const session = this.host.getSession();
    if (!session) return;
    const opts = typeof routeIdOrOptions === 'string' ? { routeId: routeIdOrOptions } : (routeIdOrOptions ?? {});
    const resolveRouteId = (): Id | null => {
      if (opts.routeId && session.entities.has(opts.routeId)) return opts.routeId;
      if (this.patrol) return this.patrol.entityId;
      for (const record of session.entities.values()) {
        if (record.entity.kind === 'patrol-route' && folderState(record.entity, session.folders).visible) {
          const parsed = PatrolRouteParametersSchema.safeParse(record.entity.parameters);
          if (parsed.success && parsed.data.waypoints.length >= 2) return record.entity.entityId;
        }
      }
      return null;
    };

    switch (command) {
      case 'stop':
        this.stopPatrol();
        return;
      case 'pause':
        if (this.patrol && !this.patrol.paused) {
          this.patrol.paused = true;
          this.orbit.enabled = this.patrol.orbitEnabled;
        }
        return;
      case 'start': {
        if (this.patrol && (!opts.routeId || opts.routeId === this.patrol.entityId)) {
          if (this.patrol.paused) {
            this.patrol.paused = false;
            this.patrol.orbitEnabled = this.orbit.enabled;
            this.orbit.enabled = false;
          }
          return;
        }
        const targetId = resolveRouteId();
        if (targetId) this.startPatrol(targetId);
        return;
      }
      case 'toggle':
        if (this.patrol && !this.patrol.paused) {
          this.patrol.paused = true;
          this.orbit.enabled = this.patrol.orbitEnabled;
        } else {
          this.controlPatrol('start', opts);
        }
        return;
      case 'seek': {
        if (!this.patrol || (opts.routeId && opts.routeId !== this.patrol.entityId)) {
          const targetId = resolveRouteId();
          if (!targetId) return;
          this.startPatrol(targetId);
          if (this.patrol) {
            this.patrol.paused = true;
            this.orbit.enabled = this.patrol.orbitEnabled;
          }
        }
        const patrol = this.patrol;
        if (!patrol) return;
        const progress = typeof opts.progress === 'number' && Number.isFinite(opts.progress)
          ? MathUtils.clamp(opts.progress, 0, 1)
          : 0;
        const segmentCount = patrol.loop ? patrol.points.length : patrol.points.length - 1;
        const total = patrol.points.slice(0, segmentCount).reduce((sum, p) => sum + p.durationSeconds, 0);
        if (total <= 0) return;
        let remaining = progress * total;
        let index = 0;
        while (index < segmentCount - 1 && remaining >= patrol.points[index].durationSeconds) {
          remaining -= patrol.points[index].durationSeconds;
          index++;
        }
        patrol.index = index;
        patrol.elapsed = Math.min(remaining, patrol.points[index].durationSeconds);
        this.applyPatrolPose(patrol);
      }
    }
  }

  private applyPatrolPose(patrol: PatrolState): void {
    const current = patrol.points[patrol.index];
    const next = patrol.points[(patrol.index + 1) % patrol.points.length];
    const alpha = current.durationSeconds > 0 ? MathUtils.clamp(patrol.elapsed / current.durationSeconds, 0, 1) : 0;
    this.camera.position.lerpVectors(current.position, next.position, alpha);
    this.camera.quaternion.slerpQuaternions(current.rotation, next.rotation, alpha);
    const distance = MathUtils.lerp(current.distance, next.distance, alpha);
    this.orbit.target.set(0, 0, -1).applyQuaternion(this.camera.quaternion).multiplyScalar(distance).add(this.camera.position);
    this.camera.updateMatrixWorld(true);
  }

  update(delta: number): void {
    if (this.transition) {
      const tr = this.transition;
      tr.elapsed += Number.isFinite(delta) && delta > 0 ? delta : 0;
      const t = tr.durationSec > 0 ? Math.min(1, tr.elapsed / tr.durationSec) : 1;
      const s = t * t * (3 - 2 * t);
      this.camera.position.lerpVectors(tr.startPos, tr.endPos, s);
      this.orbit.target.lerpVectors(tr.startTarget, tr.endTarget, s);
      this.camera.zoom = MathUtils.lerp(tr.startZoom, tr.endZoom, s);
      this.camera.near = Math.min(this.camera.near, tr.targetNear);
      this.camera.far = Math.max(this.camera.far, tr.targetFar);
      this.camera.updateProjectionMatrix();
      this.camera.lookAt(this.orbit.target);
      if (t >= 1) {
        this.camera.near = tr.targetNear;
        this.camera.far = tr.targetFar;
        this.camera.updateProjectionMatrix();
        this.transition = null;
        this.finishCameraChange();
      }
    }
    const patrol = this.patrol;
    if (!patrol || patrol.paused || !Number.isFinite(delta) || delta <= 0) return;
    const duration = patrol.points.reduce((sum, point) => sum + point.durationSeconds, 0);
    if (duration <= 0) return;
    patrol.elapsed += patrol.loop ? delta % duration : delta;
    while (patrol.elapsed >= patrol.points[patrol.index].durationSeconds) {
      patrol.elapsed -= patrol.points[patrol.index].durationSeconds;
      if (patrol.index === patrol.points.length - 1) patrol.index = 0;
      else patrol.index++;
      if (!patrol.loop && patrol.index === patrol.points.length - 1) {
        const last = patrol.points[patrol.index];
        this.camera.position.copy(last.position);
        this.orbit.target.copy(last.target);
        this.camera.lookAt(this.orbit.target);
        this.stopPatrol();
        return;
      }
    }
    this.applyPatrolPose(patrol);
  }

  focusSelection(): void {
    this.focusEntities(this.host.getSelection());
  }

  focusAll(): void {
    const session = this.host.getSession();
    this.focusEntities(session ? [...session.entities.keys()] : []);
  }

  focusEntity(entityId: Id, durationMs?: number): void {
    this.focusEntities([entityId], durationMs);
  }

  focusEntities(entityIds: string[], durationMs?: number): void {
    const session = this.host.getSession();
    if (!session || !entityIds.length || !this.host.canChangeCamera()) return;
    session.root.updateMatrixWorld(true);
    const bounds = new Box3();
    for (const id of entityIds) {
      const record = session.entities.get(id);
      if (record && record.root.visible && folderState(record.entity, session.folders).visible) bounds.union(objectBox(record, new Box3()));
    }
    if (bounds.isEmpty() || ![...bounds.min.toArray(), ...bounds.max.toArray()].every(Number.isFinite)) return;
    const sphere = bounds.getBoundingSphere(new Sphere());
    const radius = Math.max(sphere.radius, 0.25);
    const direction = this.camera.position.clone().sub(this.orbit.target);
    if (direction.lengthSq() < 1e-12) direction.set(1, 0.7, 1);
    direction.normalize();
    let distance: number;
    let targetZoom = this.camera.zoom;
    if (this.camera instanceof PerspectiveCamera) {
      const vertical = MathUtils.degToRad(this.camera.getEffectiveFOV());
      const horizontal = 2 * Math.atan(Math.tan(vertical / 2) * this.camera.aspect);
      distance = radius / Math.sin(Math.min(vertical, horizontal) / 2) * 1.2;
    } else {
      const aspect = Math.max(1e-6, (this.camera.right - this.camera.left) / (this.camera.top - this.camera.bottom));
      targetZoom = Math.min(ORTHOGRAPHIC_HEIGHT * aspect / (radius * 2.4), ORTHOGRAPHIC_HEIGHT / (radius * 2.4));
      distance = Math.max(this.camera.position.distanceTo(this.orbit.target), radius * 2.4);
    }
    const endPos = sphere.center.clone().addScaledVector(direction, distance);
    const targetNear = Math.min(session.document.camera.near, Math.max(0.001, distance - radius * 1.5));
    const targetFar = Math.max(session.document.camera.far, distance + radius * 2);

    if (typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0) {
      this.stopPatrol();
      this.transition = {
        startPos: this.camera.position.clone(),
        endPos,
        startTarget: this.orbit.target.clone(),
        endTarget: sphere.center.clone(),
        startZoom: this.camera.zoom,
        endZoom: targetZoom,
        targetNear,
        targetFar,
        elapsed: 0,
        durationSec: durationMs / 1000
      };
      return;
    }

    this.prepareCameraChange();
    this.camera.zoom = targetZoom;
    this.camera.position.copy(endPos);
    this.camera.near = targetNear;
    this.camera.far = targetFar;
    this.camera.updateProjectionMatrix();
    this.orbit.target.copy(sphere.center);
    this.finishCameraChange();
  }

  projectEntitiesToViewport(entityIds?: Id[]): TwinProjectedMarker[] {
    const session = this.host.getSession();
    if (!session || this.host.isDisposed()) return [];
    const width = this.host.container.clientWidth;
    const height = this.host.container.clientHeight;
    if (width <= 0 || height <= 0) return [];

    this.camera.updateMatrixWorld(true);
    session.root.updateMatrixWorld(true);

    const records = entityIds !== undefined
      ? [...new Set(entityIds)].map((id) => session.entities.get(id)).filter((r): r is NonNullable<typeof r> => Boolean(r))
      : [...session.entities.values()].filter((r) => !NON_SPATIAL_MARKER_KINDS.has(r.entity.kind));

    const bindingByEntity = new Map<string, string>();
    for (const binding of session.document.mqtt.bindings) {
      if (!bindingByEntity.has(binding.entityId)) bindingByEntity.set(binding.entityId, binding.deviceId);
    }

    const box = new Box3();
    const center = new Vector3();
    const anchor = new Vector3();
    const anchorCam = new Vector3();
    const ndc = new Vector3();
    const markers: TwinProjectedMarker[] = [];

    for (const record of records) {
      const entity = record.entity;
      const entityVisible = record.root.visible && folderState(entity, session.folders).visible;
      objectBox(record, box);
      box.getCenter(center);
      anchor.set(center.x, box.max.y + 0.15, center.z);
      anchorCam.copy(anchor).applyMatrix4(this.camera.matrixWorldInverse);
      const inDepth = anchorCam.z <= -this.camera.near && anchorCam.z >= -this.camera.far;
      ndc.copy(anchor).project(this.camera);
      const finite = Number.isFinite(ndc.x) && Number.isFinite(ndc.y) && Number.isFinite(ndc.z);
      const screenX = finite ? (ndc.x * 0.5 + 0.5) * 100 : 0;
      const screenY = finite ? (-ndc.y * 0.5 + 0.5) * 100 : 0;
      const visible = entityVisible && finite && inDepth && ndc.z >= -1 && ndc.z <= 1 &&
        screenX >= 0 && screenX <= 100 && screenY >= 0 && screenY <= 100;
      const meta = this.host.getEntityMarkerMeta?.(entity.entityId);
      const deviceId = bindingByEntity.get(entity.entityId);
      markers.push({
        entityId: entity.entityId,
        ...(deviceId ? { deviceId } : {}),
        label: entity.name,
        screenX,
        screenY,
        visible,
        ...(meta?.status ? { status: meta.status } : {}),
        ...(meta?.alarmLevel ? { alarmLevel: meta.alarmLevel } : {})
      });
    }
    return markers;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.transition = null;
    this.stopPatrol();
    this.unobserveOrbitInput?.();
    this.orbit.dispose();
    this.viewHelper?.dispose();
  }
}
