import { ArrowHelper, Group, Light, Material, Matrix4, Object3D, Vector3 } from 'three';
import { clone as cloneSkeleton } from 'three/addons/utils/SkeletonUtils.js';
import type { ArrayAxis } from '../shared/engine';
import { disposeModelClone } from './AssetResources';
import { arrayAxisVector } from './ArrayDragMath';

/** 独立于业务实体与拾取树；只拥有透明材质、骨骼实例和方向辅助线。 */
export class ArrayPreview {
  readonly root = new Group();
  private readonly copies: Object3D[] = [];
  private readonly materials = new Map<Material, Material>();
  private readonly sourceMatrix: Matrix4;
  private readonly arrow: ArrowHelper;

  constructor(private readonly source: Object3D, center: Vector3) {
    source.updateWorldMatrix(true, true);
    this.sourceMatrix = source.matrixWorld.clone();
    this.root.name = 'Array drag preview';
    this.arrow = new ArrowHelper(new Vector3(1, 0, 0), center, 1, 0x51c8ff);
    this.arrow.visible = false;
    for (const part of [this.arrow.line, this.arrow.cone]) {
      const materials = Array.isArray(part.material) ? part.material : [part.material];
      for (const material of materials) {
        material.depthTest = false;
        material.transparent = true;
        material.opacity = 0.9;
      }
      part.renderOrder = 1000;
    }
    this.root.add(this.arrow);
  }

  private materialFor(original: Material): Material {
    let material = this.materials.get(original);
    if (!material) {
      material = original.clone();
      material.opacity = original.opacity * 0.42;
      material.transparent = true;
      material.depthWrite = false;
      material.needsUpdate = true;
      this.materials.set(original, material);
    }
    return material;
  }

  private createCopy(): Object3D {
    // 从当前实例克隆，保留源单位、参数化节点、材质覆盖与骨骼姿态，不重新加载模型。
    const copy = cloneSkeleton(this.source);
    try {
      copy.traverse((object) => {
        const renderable = object as Object3D & { material?: Material | Material[] };
        if (renderable.material) {
          renderable.material = Array.isArray(renderable.material)
            ? renderable.material.map((material) => this.materialFor(material))
            : this.materialFor(renderable.material);
        }
        if (object instanceof Light) object.visible = false;
        object.castShadow = false;
        object.receiveShadow = false;
        delete object.userData.__runtimeEntityId;
      });
      copy.matrixAutoUpdate = false;
      return copy;
    } catch (error) {
      disposeModelClone(copy);
      throw error;
    }
  }

  update(axis: ArrayAxis, direction: 1 | -1, count: number, step: number, distance: number): void {
    const needed = count - 1;
    while (this.copies.length < needed) {
      const copy = this.createCopy();
      this.copies.push(copy);
      this.root.add(copy);
    }
    const offset = arrayAxisVector(axis).multiplyScalar(step * direction);
    for (let index = 0; index < this.copies.length; index++) {
      const copy = this.copies[index];
      copy.visible = index < needed;
      if (!copy.visible) continue;
      copy.matrix.copy(this.sourceMatrix);
      copy.matrix.elements[12] += offset.x * (index + 1);
      copy.matrix.elements[13] += offset.y * (index + 1);
      copy.matrix.elements[14] += offset.z * (index + 1);
      copy.matrixWorldNeedsUpdate = true;
    }
    const length = Math.abs(distance);
    this.arrow.visible = length > 0 && Number.isFinite(length);
    if (this.arrow.visible) {
      this.arrow.setDirection(arrayAxisVector(axis).multiplyScalar(direction));
      this.arrow.setColor([0xff6b69, 0x85d678, 0x65aaff][axis]);
      this.arrow.setLength(length, Math.min(length * 0.2, step * 0.25), Math.min(length * 0.08, step * 0.1));
    }
  }

  hide(): void {
    for (const copy of this.copies) copy.visible = false;
    this.arrow.visible = false;
  }

  dispose(): void {
    this.root.removeFromParent();
    for (const copy of this.copies) disposeModelClone(copy);
    this.copies.length = 0;
    for (const material of this.materials.values()) material.dispose();
    this.materials.clear();
    this.arrow.dispose();
    this.root.clear();
  }
}
