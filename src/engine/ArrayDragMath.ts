import { Camera, PerspectiveCamera, Plane, Raycaster, Vector2, Vector3 } from 'three';
import type { ArrayAxis } from '../shared/engine';

export type ArrayViewport = Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>;

export interface ArrayDragPlane {
  axis: ArrayAxis;
  plane: Plane;
  start: Vector3;
}

export function arrayAxisVector(axis: ArrayAxis): Vector3 {
  return new Vector3().setComponent(axis, 1);
}

export function chooseArrayAxis(camera: Camera, origin: Vector3, movement: Vector2, viewport: ArrayViewport): ArrayAxis | null {
  if (!viewport.width || !viewport.height || movement.lengthSq() === 0) return null;
  const projected = origin.clone().project(camera);
  const sample = Math.max(0.001, camera.getWorldPosition(new Vector3()).distanceTo(origin) * 0.01);
  let best: ArrayAxis | null = null;
  let bestScore = -1;
  for (const axis of [0, 1, 2] as const) {
    const end = origin.clone().addScaledVector(arrayAxisVector(axis), sample).project(camera);
    const direction = new Vector2((end.x - projected.x) * viewport.width, -(end.y - projected.y) * viewport.height);
    if (!Number.isFinite(direction.lengthSq()) || direction.lengthSq() < 1e-8) continue;
    const score = Math.abs(direction.normalize().dot(movement));
    if (score > bestScore) { best = axis; bestScore = score; }
  }
  return best;
}

function intersectPointer(camera: Camera, pointer: Vector2, viewport: ArrayViewport, plane: Plane): Vector3 | null {
  if (!viewport.width || !viewport.height) return null;
  const ndc = new Vector2((pointer.x - viewport.left) / viewport.width * 2 - 1, -(pointer.y - viewport.top) / viewport.height * 2 + 1);
  const raycaster = new Raycaster();
  raycaster.setFromCamera(ndc, camera);
  const point = raycaster.ray.intersectPlane(plane, new Vector3());
  return point && point.toArray().every(Number.isFinite) ? point : null;
}

export function createArrayDragPlane(camera: Camera, origin: Vector3, start: Vector2, viewport: ArrayViewport, axis: ArrayAxis): ArrayDragPlane | null {
  const normal = camera instanceof PerspectiveCamera
    ? camera.getWorldPosition(new Vector3()).sub(origin)
    : camera.getWorldDirection(new Vector3()).negate();
  const fullLength = normal.lengthSq();
  normal.setComponent(axis, 0);
  // 视线与轴近乎重合时无法从屏幕位移反推距离，明确拒绝而不是产生巨大偏移。
  if (!Number.isFinite(fullLength) || fullLength <= 0 || normal.lengthSq() / fullLength < 1e-8) return null;
  const plane = new Plane().setFromNormalAndCoplanarPoint(normal.normalize(), origin);
  const point = intersectPointer(camera, start, viewport, plane);
  return point ? { axis, plane, start: point } : null;
}

export function arrayDragDistance(camera: Camera, pointer: Vector2, viewport: ArrayViewport, dragPlane: ArrayDragPlane): number | null {
  const point = intersectPointer(camera, pointer, viewport, dragPlane.plane);
  if (!point) return null;
  const distance = point.getComponent(dragPlane.axis) - dragPlane.start.getComponent(dragPlane.axis);
  return Number.isFinite(distance) ? distance : null;
}
