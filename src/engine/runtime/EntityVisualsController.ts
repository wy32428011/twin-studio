import {
  Box3, Box3Helper, Color, MathUtils, Mesh, type Material, type Object3D, type Scene
} from 'three';
import type { ReplayVisualStatus } from '../../shared/replay';
import { WarehouseProfileSchema, type WarehouseProfile } from '../../shared/warehouse';
import type { Id, TwinHighlightLevel } from '../../shared/types';
import { folderState, objectBox, type EntityRecord, type SceneSession } from './types';

interface BaseMaterialState {
  color: Color | null;
  emissive: Color | null;
  emissiveIntensity: number;
  opacity: number;
  transparent: boolean;
}

function effectiveBaseEmissiveIntensity(base: BaseMaterialState | undefined): number {
  if (!base?.emissive) return 0;
  return base.emissive.r + base.emissive.g + base.emissive.b > 0 ? base.emissiveIntensity : 0;
}

/**
 * Resolve a glTF node by original name even when GLTFLoader deduplicates
 * mesh/node name collisions with numeric suffixes (storing original name in userData.name).
 */
function findObjectByGltfName(root: Object3D, targetName: string): Object3D | null {
  const stack: Object3D[] = [root];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current.name === targetName || current.userData?.name === targetName) {
      return current;
    }
    for (let i = current.children.length - 1; i >= 0; i--) {
      stack.push(current.children[i]);
    }
  }
  return null;
}

type TintableMaterial = Material & {
  color?: Color;
  emissive?: Color;
  emissiveIntensity?: number;
};

const HIGHLIGHT_STYLE: Record<Exclude<TwinHighlightLevel, 'none'>, { color: string; intensity: number }> = {
  selected: { color: '#51c8ff', intensity: 0.28 },
  info: { color: '#1677ff', intensity: 0.32 },
  warning: { color: '#faad14', intensity: 0.45 },
  alarm: { color: '#ff4d4f', intensity: 0.65 }
};

const REPLAY_STYLE: Record<ReplayVisualStatus, { color: string; emissiveIntensity: number; dimFactor?: number }> = {
  normal: { color: '#1677ff', emissiveIntensity: 0.12 },
  running: { color: '#52c41a', emissiveIntensity: 0.18 },
  warning: { color: '#faad14', emissiveIntensity: 0.35 },
  alarm: { color: '#ff4d4f', emissiveIntensity: 0.55 },
  offline: { color: '#595959', emissiveIntensity: 0.05, dimFactor: 0.5 },
  unknown: { color: '#8c8c8c', emissiveIntensity: 0.1, dimFactor: 0.75 }
};

function resolveWarehouseTone(profile: WarehouseProfile): {
  statusLabel: string;
  alarmLevel?: TwinHighlightLevel;
  emissiveHex?: string;
  emissiveIntensity?: number;
  dimFactor?: number;
} {
  let token = '';
  let highFill = false;
  switch (profile.category) {
    case 'rack-storage':
      token = profile.status;
      highFill = profile.occupancyPct >= 85;
      break;
    case 'conveyor-sorter':
      token = profile.status;
      highFill = profile.loadPct >= 85;
      break;
    case 'robot-agv':
      token = profile.status;
      if (token !== 'fault' && token !== 'offline' && typeof profile.batteryPct === 'number' && profile.batteryPct <= 15) {
        highFill = true;
      }
      break;
    case 'sensor-gate':
      token = profile.status;
      break;
    case 'cargo-unit':
      token = profile.flowStatus;
      break;
    case 'facility-infra':
      token = profile.status ?? 'normal';
      if (profile.subType === 'tank' && typeof profile.levelPct === 'number' && (profile.levelPct >= 90 || profile.levelPct <= 10)) {
        highFill = true;
      }
      break;
  }

  if (['fault', 'jammed', 'alarm', 'triggered'].includes(token)) {
    return { statusLabel: token, alarmLevel: 'alarm', emissiveHex: '#ff4d4f', emissiveIntensity: 0.35 };
  }
  if (['maintenance', 'warning', 'charging', 'hold', 'bypassed'].includes(token)) {
    return { statusLabel: token, alarmLevel: 'warning', emissiveHex: '#faad14', emissiveIntensity: 0.25 };
  }
  if (token === 'offline') {
    return { statusLabel: token, dimFactor: 0.55, emissiveIntensity: 0 };
  }
  if (highFill) {
    return { statusLabel: token, alarmLevel: 'warning', emissiveHex: '#faad14', emissiveIntensity: 0.15 };
  }
  if (['running', 'active', 'inbound', 'outbound', 'picking', 'online'].includes(token)) {
    return { statusLabel: token, emissiveHex: '#52c41a', emissiveIntensity: 0.08 };
  }
  return { statusLabel: token || 'normal' };
}

export class EntityVisualsController {
  private readonly baseStates = new WeakMap<Material, BaseMaterialState>();
  private readonly warehouseProfiles = new Map<Id, WarehouseProfile>();
  private readonly replayStates = new Map<Id, ReplayVisualStatus>();
  private readonly highlights = new Map<Id, TwinHighlightLevel>();
  private readonly highlightBoxes = new Map<Id, Box3Helper>();
  private suppressTransient = false;
  private disposed = false;

  constructor(
    private readonly scene: Scene,
    private readonly getSession: () => SceneSession | null
  ) {}

  syncFromSession(session: SceneSession | null): void {
    this.clearAll();
    if (!session || this.disposed) return;
    for (const record of session.entities.values()) {
      this.syncEntityProfileFromEntity(record);
    }
    this.updateHighlightBoxes();
  }

  syncEntityProfileFromEntity(record: EntityRecord): void {
    const raw = record.entity.parameters.warehouse;
    if (raw === undefined || raw === null) {
      this.warehouseProfiles.delete(record.entity.entityId);
    } else {
      const parsed = WarehouseProfileSchema.safeParse(raw);
      if (parsed.success) {
        this.warehouseProfiles.set(record.entity.entityId, parsed.data);
      } else {
        this.warehouseProfiles.delete(record.entity.entityId);
      }
    }
    this.recomputeEntity(record.entity.entityId);
  }

  onEntityRemoved(entityId: Id): void {
    this.warehouseProfiles.delete(entityId);
    this.replayStates.delete(entityId);
    this.highlights.delete(entityId);
    this.removeHighlightBox(entityId);
  }

  applyWarehouseVisuals(entityId: Id, profile?: WarehouseProfile | null): void {
    if (this.disposed) return;
    if (profile === undefined) {
      const session = this.getSession();
      const record = session?.entities.get(entityId);
      if (!record) return;
      this.syncEntityProfileFromEntity(record);
      return;
    }
    if (profile === null) {
      this.warehouseProfiles.delete(entityId);
    } else {
      const parsed = WarehouseProfileSchema.parse(profile);
      this.warehouseProfiles.set(entityId, parsed);
    }
    this.recomputeEntity(entityId);
  }

  applyReplayVisualState(entityId: Id, status: ReplayVisualStatus | null): void {
    if (this.disposed) return;
    if (status === null) {
      this.replayStates.delete(entityId);
    } else {
      this.replayStates.set(entityId, status);
    }
    this.recomputeEntity(entityId);
  }

  setEntityHighlight(entityId: Id | null, level: TwinHighlightLevel = 'selected'): void {
    if (this.disposed) return;
    if (entityId === null) {
      const ids = [...this.highlights.keys()];
      this.highlights.clear();
      for (const id of ids) {
        this.removeHighlightBox(id);
        this.recomputeEntity(id);
      }
      return;
    }
    if (level === 'none') {
      this.highlights.delete(entityId);
      this.removeHighlightBox(entityId);
    } else {
      this.highlights.set(entityId, level);
    }
    this.recomputeEntity(entityId);
    this.syncHighlightBox(entityId);
  }

  reapplyAll(): void {
    const session = this.getSession();
    if (!session || this.disposed) return;
    const ids = new Set<Id>([
      ...this.warehouseProfiles.keys(),
      ...this.replayStates.keys(),
      ...this.highlights.keys()
    ]);
    for (const id of ids) {
      this.recomputeEntity(id);
      this.syncHighlightBox(id);
    }
  }

  withoutTransientOverrides<T>(fn: () => T): T {
    if (this.suppressTransient) return fn();
    const ids = [...new Set([
      ...this.warehouseProfiles.keys(),
      ...this.replayStates.keys(),
      ...this.highlights.keys()
    ])];
    this.suppressTransient = true;
    for (const id of ids) {
      this.recomputeEntity(id);
      this.syncHighlightBox(id);
    }
    try {
      return fn();
    } finally {
      this.suppressTransient = false;
      for (const id of ids) {
        this.recomputeEntity(id);
        this.syncHighlightBox(id);
      }
    }
  }

  updateHighlightBoxes(): void {
    const session = this.getSession();
    if (!session || this.disposed) return;
    for (const [id, helper] of this.highlightBoxes) {
      const record = session.entities.get(id);
      const visible = Boolean(!this.suppressTransient && record && record.root.visible && folderState(record.entity, session.folders).visible);
      helper.visible = visible;
      if (record && visible) objectBox(record, helper.box);
    }
  }

  getEntityMarkerMeta(entityId: Id): { status?: string; alarmLevel?: TwinHighlightLevel } | null {
    const replay = this.replayStates.get(entityId);
    const highlight = this.highlights.get(entityId);
    const profile = this.warehouseProfiles.get(entityId);
    const warehouseTone = profile ? resolveWarehouseTone(profile) : null;
    const status = replay ?? warehouseTone?.statusLabel;
    let alarmLevel: TwinHighlightLevel | undefined = highlight && highlight !== 'none' ? highlight : undefined;
    if (!alarmLevel && replay) {
      if (replay === 'alarm') alarmLevel = 'alarm';
      else if (replay === 'warning') alarmLevel = 'warning';
    }
    if (!alarmLevel && warehouseTone?.alarmLevel) {
      alarmLevel = warehouseTone.alarmLevel;
    }
    if (!status && !alarmLevel) return null;
    return {
      ...(status ? { status } : {}),
      ...(alarmLevel ? { alarmLevel } : {})
    };
  }

  invalidateMaterials(materials: Iterable<Material>): void {
    for (const material of materials) {
      this.baseStates.delete(material);
    }
  }

  clearAll(): void {
    const ids = [...new Set([...this.warehouseProfiles.keys(), ...this.replayStates.keys(), ...this.highlights.keys()])];
    this.warehouseProfiles.clear();
    this.replayStates.clear();
    this.highlights.clear();
    for (const id of this.highlightBoxes.keys()) this.removeHighlightBox(id);
    for (const id of ids) this.recomputeEntity(id);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const id of [...this.highlightBoxes.keys()]) this.removeHighlightBox(id);
    this.warehouseProfiles.clear();
    this.replayStates.clear();
    this.highlights.clear();
  }

  private removeHighlightBox(entityId: Id): void {
    const helper = this.highlightBoxes.get(entityId);
    if (!helper) return;
    this.highlightBoxes.delete(entityId);
    helper.removeFromParent();
    helper.dispose();
  }

  private syncHighlightBox(entityId: Id): void {
    const session = this.getSession();
    const level = !this.suppressTransient ? this.highlights.get(entityId) : undefined;
    const record = session?.entities.get(entityId);
    if (!session || !record || !level || level === 'none') {
      this.removeHighlightBox(entityId);
      return;
    }
    const hex = HIGHLIGHT_STYLE[level].color;
    let helper = this.highlightBoxes.get(entityId);
    if (!helper) {
      helper = new Box3Helper(new Box3(), new Color(hex));
      this.highlightBoxes.set(entityId, helper);
      this.scene.add(helper);
    } else {
      const mat = helper.material as { color?: Color };
      mat.color?.set(hex);
    }
    const visible = record.root.visible && folderState(record.entity, session.folders).visible;
    helper.visible = visible;
    if (visible) objectBox(record, helper.box);
  }

  private captureBaseState(material: Material): BaseMaterialState {
    let base = this.baseStates.get(material);
    if (!base) {
      const tintable = material as TintableMaterial;
      base = {
        color: tintable.color instanceof Color ? tintable.color.clone() : null,
        emissive: tintable.emissive instanceof Color ? tintable.emissive.clone() : null,
        emissiveIntensity: typeof tintable.emissiveIntensity === 'number' ? tintable.emissiveIntensity : 1,
        opacity: material.opacity,
        transparent: material.transparent
      };
      this.baseStates.set(material, base);
    }
    return base;
  }

  private ensureEntityMaterials(record: EntityRecord, session: SceneSession): TintableMaterial[] {
    const result: TintableMaterial[] = [];
    const seen = new Set<Material>();
    record.object.root.traverse((object) => {
      if (!(object instanceof Mesh) || !object.material) return;
      const originalBakedMesh = session.bake?.application?.originalMeshes.get(object);
      const currentList = Array.isArray(object.material) ? object.material : [object.material];
      if (originalBakedMesh) {
        const origList = Array.isArray(originalBakedMesh.material) ? originalBakedMesh.material : [originalBakedMesh.material];
        currentList.forEach((mat, index) => {
          if (!mat || seen.has(mat)) return;
          seen.add(mat);
          const origMat = origList[index];
          if (origMat && !this.baseStates.has(mat)) {
            const origBase = this.captureBaseState(origMat);
            this.baseStates.set(mat, {
              color: origBase.color?.clone() ?? null,
              emissive: origBase.emissive?.clone() ?? null,
              emissiveIntensity: origBase.emissiveIntensity,
              opacity: origBase.opacity,
              transparent: origBase.transparent
            });
          } else {
            this.captureBaseState(mat);
          }
          result.push(mat as TintableMaterial);
        });
        return;
      }

      let replaced = false;
      const nextList = currentList.map((mat) => {
        if (!mat) return mat;
        if (record.object.isOwnedMaterial?.(mat)) {
          this.captureBaseState(mat);
          return mat;
        }
        const clone = mat.clone();
        record.object.registerOwnedMaterial?.(clone);
        this.captureBaseState(clone);
        replaced = true;
        return clone;
      });
      if (replaced) {
        object.material = Array.isArray(object.material) ? nextList : nextList[0];
      }
      for (const mat of nextList) {
        if (!mat || seen.has(mat)) continue;
        seen.add(mat);
        result.push(mat as TintableMaterial);
      }
    });
    return result;
  }

  private collectExistingOwnedMaterials(record: EntityRecord, session: SceneSession): TintableMaterial[] {
    const result: TintableMaterial[] = [];
    const seen = new Set<Material>();
    record.object.root.traverse((object) => {
      if (!(object instanceof Mesh) || !object.material) return;
      const list = Array.isArray(object.material) ? object.material : [object.material];
      for (const mat of list) {
        if (!mat || seen.has(mat)) continue;
        const isOwned = Boolean(record.object.isOwnedMaterial?.(mat) || session.bake?.application?.originalMeshes.has(object));
        if (isOwned && this.baseStates.has(mat)) {
          seen.add(mat);
          result.push(mat as TintableMaterial);
        }
      }
    });
    return result;
  }

  private recomputeEntity(entityId: Id): void {
    const session = this.getSession();
    const record = session?.entities.get(entityId);
    if (!session || !record) return;

    const profile = this.suppressTransient ? null : (this.warehouseProfiles.get(entityId) ?? null);
    const replayStatus = this.suppressTransient ? null : (this.replayStates.get(entityId) ?? null);
    const highlightLevel = this.suppressTransient ? 'none' : (this.highlights.get(entityId) ?? 'none');
    const hasActiveLayers = Boolean(profile || replayStatus || highlightLevel !== 'none');

    // Articulate server-rack_door if present (or restore base pose)
    const doorNode = findObjectByGltfName(record.object.root, 'server-rack_door');
    if (doorNode) {
      if (typeof doorNode.userData.__twinBaseDoorRotationY !== 'number') {
        doorNode.userData.__twinBaseDoorRotationY = doorNode.rotation.y;
      }
      const baseDoorY = doorNode.userData.__twinBaseDoorRotationY as number;
      if (profile?.category === 'facility-infra' && profile.subType === 'server-rack' &&
          typeof profile.doorOpenDeg === 'number' && Number.isFinite(profile.doorOpenDeg)) {
        const clampedDeg = MathUtils.clamp(profile.doorOpenDeg, 0, 110);
        doorNode.rotation.y = baseDoorY + MathUtils.degToRad(-clampedDeg);
      } else {
        doorNode.rotation.y = baseDoorY;
      }
      doorNode.updateMatrixWorld(true);
    }

    const materials = hasActiveLayers
      ? this.ensureEntityMaterials(record, session)
      : this.collectExistingOwnedMaterials(record, session);
    if (!materials.length) return;

    // 1. Restore BaseMaterialState
    for (const mat of materials) {
      const base = this.baseStates.get(mat);
      if (!base) continue;
      if (mat.color && base.color) mat.color.copy(base.color);
      if (mat.emissive && base.emissive) mat.emissive.copy(base.emissive);
      if ('emissiveIntensity' in mat) mat.emissiveIntensity = base.emissiveIntensity;
      mat.opacity = base.opacity;
      mat.transparent = base.transparent;
    }

    // 2. Apply Warehouse Profile layer
    if (profile) {
      const tone = resolveWarehouseTone(profile);
      const isServerRack = profile.category === 'facility-infra' && profile.subType === 'server-rack';
      const rackStatus = isServerRack ? (profile.status ?? 'normal') : null;
      const loadRatio = isServerRack
        ? MathUtils.clamp((profile.usedU ?? 0) / Math.max(1, profile.totalU ?? 42), 0, 1)
        : 0;

      for (const mat of materials) {
        const base = this.baseStates.get(mat);
        if (!base) continue;
        if (isServerRack && mat.name.startsWith('server-rack_led_')) {
          if (mat.emissive) {
            if (rackStatus === 'offline') {
              mat.emissiveIntensity = 0;
            } else if (rackStatus === 'alarm') {
              mat.emissive.set('#ff4d4f');
              mat.emissiveIntensity = 2.0;
            } else if (rackStatus === 'warning' || rackStatus === 'maintenance') {
              mat.emissive.set('#faad14');
              mat.emissiveIntensity = 1.4;
            } else {
              if (base.emissive) mat.emissive.copy(base.emissive);
              mat.emissiveIntensity = Math.max(effectiveBaseEmissiveIntensity(base), 0.5) * (0.4 + loadRatio * 1.0);
            }
          }
          continue;
        }
        if (tone.dimFactor !== undefined && mat.color && base.color) {
          mat.color.copy(base.color).multiplyScalar(tone.dimFactor);
        }
        if (mat.emissive) {
          if (tone.emissiveHex && tone.emissiveIntensity !== undefined) {
            mat.emissive.set(tone.emissiveHex);
            mat.emissiveIntensity = Math.max(effectiveBaseEmissiveIntensity(base), tone.emissiveIntensity);
          } else if (tone.emissiveIntensity !== undefined) {
            mat.emissiveIntensity = tone.emissiveIntensity;
          }
        }
      }
    }

    // 3. Apply Replay Visual Status layer
    if (replayStatus) {
      const style = REPLAY_STYLE[replayStatus];
      for (const mat of materials) {
        const base = this.baseStates.get(mat);
        if (style.dimFactor !== undefined && mat.color && base?.color) {
          mat.color.copy(base.color).multiplyScalar(style.dimFactor);
        }
        if (mat.emissive) {
          mat.emissive.set(style.color);
          mat.emissiveIntensity = Math.max(effectiveBaseEmissiveIntensity(base), style.emissiveIntensity);
        }
      }
    }

    // 4. Apply Explicit Highlight layer
    if (highlightLevel !== 'none') {
      const style = HIGHLIGHT_STYLE[highlightLevel];
      for (const mat of materials) {
        const base = this.baseStates.get(mat);
        if (mat.emissive) {
          mat.emissive.set(style.color);
          mat.emissiveIntensity = Math.max(effectiveBaseEmissiveIntensity(base), style.intensity);
        }
      }
    }
  }
}
