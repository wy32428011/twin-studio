import { Box3, Vector2, Vector3, type OrthographicCamera, type PerspectiveCamera, type Scene, type WebGLRenderer } from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { TransformControls } from 'three/addons/controls/TransformControls.js';
import { ARRAY_MAX_COUNT, type ArrayAxis, type ArrayDragCommit, type ArrayDragOptions, type ArrayDragPreview, type TransformTool } from '../../shared/engine';
import type { Vec3 } from '../../shared/types';
import { arrayAxisVector, arrayDragDistance, chooseArrayAxis, createArrayDragPlane } from '../ArrayDragMath';
import { ArrayPreview } from '../ArrayPreview';
import { getTransform } from '../SceneObjects';
import { folderState, transformChanged, type ArrayGesture, type EntityRecord, type PointerDownState, type SceneSession } from './types';

export interface ArrayGestureHost {
  scene: Scene;
  renderer: WebGLRenderer;
  transform: TransformControls;
  getOrbit(): OrbitControls<PerspectiveCamera | OrthographicCamera>;
  getCamera(): PerspectiveCamera | OrthographicCamera;
  getSession(): SceneSession | null;
  getSelection(): string[];
  getTool(): TransformTool;
  isEditorReady(): boolean;
  hasActiveDrag(): boolean;
  pickEntity(clientX: number, clientY: number): { record: EntityRecord; point: Vector3 } | null;
  refreshSelection(): void;
  getPointerDown(): PointerDownState | null;
  clearPointerDown(): void;
  selectAtPointer(event: PointerEvent, additive: boolean): void;
  cancelInteraction(): boolean;
  releasePointer(pointerId: number): void;
  onTransformActive?(active: boolean): void;
  onArrayPreview?(preview: ArrayDragPreview | null): void;
  onArrayCommit?(commit: ArrayDragCommit): void;
  onInteractionHint?(message: string): void;
}

export class ArrayGestureController {
  private arrayOptions: ArrayDragOptions = { enabled: false, gap: 0 };
  private arrayGesture: ArrayGesture | null = null;
  private arrayPreview: ArrayDragPreview | null = null;

  constructor(private readonly host: ArrayGestureHost) {}

  isActive(): boolean {
    return this.arrayGesture !== null;
  }

  getActiveSourceEntityId(): string | null {
    return this.arrayGesture?.source.entityId ?? null;
  }

  getActivePointerId(): number | null {
    return this.arrayGesture?.pointerId ?? null;
  }

  setOptions(options: ArrayDragOptions): void {
    if (this.arrayOptions.enabled === options.enabled && Object.is(this.arrayOptions.gap, options.gap)) return;
    if (this.arrayGesture) this.host.cancelInteraction();
    // 负净间距允许重叠；实际步长在锁轴后按包围盒尺寸校验。
    this.arrayOptions = { enabled: options.enabled, gap: options.gap };
  }

  consumePointer(event: PointerEvent): void {
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  tryPointerDown(event: PointerEvent): boolean {
    const session = this.host.getSession();
    const orbit = this.host.getOrbit();
    if (!event.shiftKey || event.ctrlKey || event.metaKey || event.altKey || event.pointerType !== 'mouse' ||
        !this.arrayOptions.enabled || !this.host.isEditorReady() || !session || this.host.hasActiveDrag() || this.host.transform.dragging) {
      return false;
    }
    const handle = this.host.transform.axis;
    if (handle !== null && this.host.getTool() !== 'translate') return false;
    const selection = this.host.getSelection();
    const record = selection.length === 1 ? session.entities.get(selection[0]) : undefined;
    if (!record || !['model', 'box', 'sphere', 'plane', 'cylinder'].includes(record.entity.kind)) {
      if (handle === null) return false;
      this.consumePointer(event);
      this.host.clearPointerDown();
      this.host.onInteractionHint?.('拖拽阵列仅支持单个模型或基础几何体，请调整选区后重试。');
      return true;
    }
    const visibility = folderState(record.entity, session.folders);
    if (!record.root.visible || !visibility.visible || visibility.locked) return false;
    const axis: ArrayAxis | null = handle === 'X' ? 0 : handle === 'Y' ? 1 : handle === 'Z' ? 2 : null;
    const hit = handle === null ? this.host.pickEntity(event.clientX, event.clientY) : null;
    if (handle === null && hit?.record !== record) return false;
    const viewport = this.host.renderer.domElement.getBoundingClientRect();
    if (!viewport.width || !viewport.height) return false;
    const bounds = new Box3().setFromObject(record.root);
    const blocked = Object.keys(record.entity.components).length
      ? '该对象包含暂不支持复制的 components，请移除组件后再阵列。'
      : !Number.isFinite(this.arrayOptions.gap)
        ? '阵列净间距必须是有限数值。'
        : bounds.isEmpty() || ![...bounds.min.toArray(), ...bounds.max.toArray()].every(Number.isFinite)
          ? '对象没有有效的模型包围盒，无法计算阵列步长。' : null;
    const gesture: ArrayGesture = {
      session, record, source: structuredClone(record.entity), pointerId: event.pointerId,
      start: new Vector2(event.clientX, event.clientY), current: new Vector2(event.clientX, event.clientY),
      initialMovement: null, viewport, anchor: hit?.point ?? record.root.getWorldPosition(new Vector3()),
      bounds, size: bounds.getSize(new Vector3()), axis, plane: null, gap: this.arrayOptions.gap, blocked,
      started: false, dirty: false, orbitEnabled: orbit.enabled, transformEnabled: this.host.transform.enabled,
      preview: null, value: null
    };
    this.arrayGesture = gesture;
    orbit.enabled = false;
    this.host.transform.enabled = false;
    window.addEventListener('pointermove', this.onArrayPointerMove, true);
    window.addEventListener('pointerup', this.onArrayPointerUp, true);
    window.addEventListener('pointercancel', this.onArrayPointerCancel, true);
    this.consumePointer(event);
    try { this.host.renderer.domElement.setPointerCapture(event.pointerId); }
    catch {
      this.finish();
      this.host.onInteractionHint?.('无法捕获鼠标，请重新在视口内开始阵列拖动。');
      return true;
    }
    if (blocked) this.host.onInteractionHint?.(blocked);
    return true;
  }

  private updateArrayPointer(gesture: ArrayGesture, event: PointerEvent): void {
    gesture.current.set(event.clientX, event.clientY);
    if (!gesture.initialMovement && gesture.current.distanceTo(gesture.start) > 4) {
      // 阈值一旦越过就锁存，即使同一帧内退回起点也不能落入 Shift 单击逻辑。
      gesture.initialMovement = gesture.current.clone().sub(gesture.start);
    }
    gesture.dirty = true;
  }

  private onArrayPointerMove = (event: PointerEvent): void => {
    const gesture = this.arrayGesture;
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    this.consumePointer(event);
    if (!(event.buttons & 1)) { this.host.cancelInteraction(); return; }
    this.updateArrayPointer(gesture, event);
  };

  private onArrayPointerCancel = (event: PointerEvent): void => {
    if (this.arrayGesture?.pointerId === event.pointerId) {
      this.consumePointer(event);
      this.host.cancelInteraction();
    }
  };

  private arraySourceAvailable(gesture: ArrayGesture): boolean {
    const selection = this.host.getSelection();
    if (!this.host.isEditorReady() || !this.arrayOptions.enabled || this.host.getSession() !== gesture.session ||
        selection.length !== 1 || selection[0] !== gesture.source.entityId ||
        gesture.session.entities.get(gesture.source.entityId) !== gesture.record) return false;
    const state = folderState(gesture.record.entity, gesture.session.folders);
    return state.visible && !state.locked && gesture.record.root.visible &&
      !transformChanged(getTransform(gesture.record.root), gesture.source.transform);
  }

  private notifyArrayPreview(value: ArrayDragPreview | null): void {
    const previous = this.arrayPreview;
    if (previous === value || (previous && value && previous.entityId === value.entityId && previous.axis === value.axis &&
        previous.direction === value.direction && previous.count === value.count && Object.is(previous.gap, value.gap) &&
        Object.is(previous.step, value.step) && previous.limited === value.limited && previous.message === value.message)) return;
    this.arrayPreview = value;
    this.host.onArrayPreview?.(value ? { ...value } : null);
    if (value?.message && previous?.message !== value.message) this.host.onInteractionHint?.(value.message);
  }

  update(): void {
    const gesture = this.arrayGesture;
    if (!gesture) return;
    if (!this.arraySourceAvailable(gesture)) { this.host.cancelInteraction(); return; }
    if (!gesture.dirty || !gesture.initialMovement) return;
    gesture.dirty = false;
    const camera = this.host.getCamera();
    if (!gesture.started) {
      gesture.started = true;
      this.host.transform.detach();
      this.host.onTransformActive?.(true);
      if (this.arrayGesture !== gesture) return;
      gesture.axis ??= chooseArrayAxis(camera, gesture.anchor, gesture.initialMovement, gesture.viewport);
    }
    const axis = gesture.axis;
    let message = gesture.blocked;
    let step: number | null = null;
    let distance = 0;
    let count = 1;
    let limited = false;
    if (!message && axis === null) message = '当前视角无法确定阵列方向，请按 X、Y 或 Z 指定世界轴。';
    if (!message && axis !== null) {
      const candidate = gesture.size.getComponent(axis) + gesture.gap;
      if (!Number.isFinite(candidate) || candidate <= 0) message = '该轴尺寸加净间距必须大于 0 且为有限数值，请调整净间距或切换轴。';
      else step = candidate;
      gesture.plane ??= createArrayDragPlane(camera, gesture.anchor, gesture.start, gesture.viewport, axis);
      if (!message && !gesture.plane) message = '该世界轴与视线接近重合，无法计算距离；请切换轴或调整视角后重试。';
      if (!message && gesture.plane && step !== null) {
        const moved = arrayDragDistance(camera, gesture.current, gesture.viewport, gesture.plane);
        if (moved === null) message = '当前鼠标方向无法投影到阵列轴，请移回视口或切换轴。';
        else {
          distance = moved;
          const requested = 1 + Math.floor(Math.abs(distance) / step);
          count = Math.min(ARRAY_MAX_COUNT, requested);
          limited = requested >= ARRAY_MAX_COUNT;
        }
      }
    }
    const direction: 1 | -1 = distance < 0 ? -1 : 1;
    try {
      if (!message && axis !== null && step !== null) {
        if (!gesture.preview) {
          gesture.preview = new ArrayPreview(gesture.record.root, gesture.bounds.getCenter(new Vector3()));
          this.host.scene.add(gesture.preview.root);
        }
        gesture.preview.update(axis, direction, count, step, limited ? step * (count - 1) * direction : distance);
      } else gesture.preview?.hide();
    } catch (error) {
      gesture.preview?.dispose();
      gesture.preview = null;
      count = 1;
      limited = false;
      message = `无法创建阵列预览：${error instanceof Error ? error.message : String(error)}`;
      gesture.blocked = message;
    }
    if (!message && limited) message = `已达到阵列总数上限 ${ARRAY_MAX_COUNT}，继续拖动不会增加副本。`;
    gesture.value = { entityId: gesture.source.entityId, axis, direction, count, gap: gesture.gap, step, limited, message };
    this.notifyArrayPreview(gesture.value);
  }

  finish(): void {
    const gesture = this.arrayGesture;
    if (!gesture) return;
    this.arrayGesture = null;
    this.host.clearPointerDown();
    window.removeEventListener('pointermove', this.onArrayPointerMove, true);
    window.removeEventListener('pointerup', this.onArrayPointerUp, true);
    window.removeEventListener('pointercancel', this.onArrayPointerCancel, true);
    this.host.releasePointer(gesture.pointerId);
    gesture.preview?.dispose();
    this.host.getOrbit().enabled = gesture.orbitEnabled;
    this.host.transform.enabled = gesture.transformEnabled;
    this.host.refreshSelection();
    this.notifyArrayPreview(null);
    if (gesture.started) this.host.onTransformActive?.(false);
  }

  private onArrayPointerUp = (event: PointerEvent): void => {
    const gesture = this.arrayGesture;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    this.consumePointer(event);
    if (event.button !== 0) { this.host.cancelInteraction(); return; }
    const down = this.host.getPointerDown();
    this.updateArrayPointer(gesture, event);
    const crossedThreshold = gesture.initialMovement !== null;
    this.update();
    if (this.arrayGesture !== gesture) return;
    const value = gesture.value;
    let commit: ArrayDragCommit | null = null;
    if (crossedThreshold && value && value.axis !== null && value.step !== null && value.count > 1 &&
        (!value.message || value.limited) && this.arraySourceAvailable(gesture)) {
      const offset = arrayAxisVector(value.axis).multiplyScalar(value.step * value.direction);
      const offsets: Vec3[] = Array.from({ length: value.count - 1 }, (_, index) => [offset.x * (index + 1), offset.y * (index + 1), offset.z * (index + 1)]);
      commit = { sceneId: gesture.session.sceneId, source: gesture.source, offsets };
    }
    this.finish();
    if (commit) this.host.onArrayCommit?.(commit);
    else if (!crossedThreshold && down && !down.gizmo) this.host.selectAtPointer(event, down.additive);
  };

  handleKeyDown(event: KeyboardEvent): boolean {
    const gesture = this.arrayGesture;
    if (!gesture?.initialMovement || event.ctrlKey || event.metaKey || event.altKey) return false;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return false;
    const axis = ({ x: 0, y: 1, z: 2 } as const)[event.key.toLowerCase() as 'x' | 'y' | 'z'];
    if (axis === undefined) return false;
    event.preventDefault();
    event.stopImmediatePropagation();
    gesture.axis = axis;
    gesture.plane = null;
    gesture.dirty = true;
    return true;
  }

  handleWheel(event: WheelEvent): boolean {
    if (!this.arrayGesture) return false;
    event.preventDefault();
    event.stopImmediatePropagation();
    return true;
  }
}
