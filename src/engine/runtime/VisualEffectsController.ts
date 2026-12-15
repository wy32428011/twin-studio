import {
  ACESFilmicToneMapping, AgXToneMapping, AxesHelper, Box3, CanvasTexture, DirectionalLight, Fog, FogExp2,
  Group, HemisphereLight, Mesh, MeshStandardMaterial, NeutralToneMapping, PCFShadowMap, PlaneGeometry,
  PointLight, RepeatWrapping, ShadowMaterial, Sphere, SpotLight, SRGBColorSpace, Vector3,
  type PMREMGenerator, type Scene, type WebGLRenderer, type WebGLRenderTarget
} from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { PresentationMode } from '../../shared/engine';
import { resolveEnvironmentFogSettings, resolveLightingVisualSettings } from '../../shared/schema';
import type { GroundStyle, LightingPreset, SceneEnvironmentSettings, ToneMappingMode } from '../../shared/types';
import { compileLighting } from '../capabilities';
import { InfiniteGridHelper } from './InfiniteGridHelper';
import { folderState, type SceneSession } from './types';

interface RigPresetConfig {
  iblIntensity: number;
  keyColor: string;
  keyIntensity: number;
  keyDirection: [number, number, number];
  fillColor: string;
  fillIntensity: number;
  fillDirection: [number, number, number];
  hemiSky: string;
  hemiGround: string;
  hemiIntensity: number;
}

const RIG_PRESETS: Record<LightingPreset, RigPresetConfig> = {
  default: {
    iblIntensity: 0.75,
    keyColor: '#fff8ef', keyIntensity: 1.85, keyDirection: [0.6, 1.0, 0.5],
    fillColor: '#cde2ff', fillIntensity: 0.55, fillDirection: [-0.7, 0.45, -0.5],
    hemiSky: '#d9ecff', hemiGround: '#2f3742', hemiIntensity: 0.45
  },
  soft: {
    iblIntensity: 0.85,
    keyColor: '#fffaf3', keyIntensity: 1.25, keyDirection: [0.45, 1.0, 0.55],
    fillColor: '#dbe9ff', fillIntensity: 0.65, fillDirection: [-0.6, 0.55, -0.5],
    hemiSky: '#e8f1fb', hemiGround: '#404854', hemiIntensity: 0.55
  },
  bright: {
    iblIntensity: 1.0,
    keyColor: '#ffffff', keyIntensity: 2.25, keyDirection: [0.55, 1.1, 0.45],
    fillColor: '#e2f0ff', fillIntensity: 0.85, fillDirection: [-0.65, 0.5, -0.55],
    hemiSky: '#f0f7ff', hemiGround: '#485463', hemiIntensity: 0.65
  },
  studio: {
    iblIntensity: 1.05,
    keyColor: '#fff6ea', keyIntensity: 2.1, keyDirection: [0.7, 0.95, 0.6],
    fillColor: '#c9dcff', fillIntensity: 0.9, fillDirection: [-0.8, 0.5, -0.4],
    hemiSky: '#eef4ff', hemiGround: '#303744', hemiIntensity: 0.5
  },
  daylight: {
    iblIntensity: 0.9,
    keyColor: '#fff2d8', keyIntensity: 2.5, keyDirection: [0.65, 1.05, 0.4],
    fillColor: '#b7d7ff', fillIntensity: 0.6, fillDirection: [-0.55, 0.5, -0.6],
    hemiSky: '#b7dcff', hemiGround: '#4e554d', hemiIntensity: 0.6
  },
  'warehouse-indoor': {
    iblIntensity: 0.85,
    keyColor: '#f5f9ff', keyIntensity: 1.95, keyDirection: [0.25, 1.2, 0.35],
    fillColor: '#b8d0eb', fillIntensity: 0.75, fillDirection: [-0.45, 0.75, -0.45],
    hemiSky: '#d2e2f2', hemiGround: '#293038', hemiIntensity: 0.55
  },
  'cyber-night': {
    iblIntensity: 0.45,
    keyColor: '#67d4ff', keyIntensity: 1.45, keyDirection: [0.65, 0.85, 0.65],
    fillColor: '#5b6cff', fillIntensity: 0.75, fillDirection: [-0.7, 0.4, -0.6],
    hemiSky: '#2e5984', hemiGround: '#0f141c', hemiIntensity: 0.35
  },
  custom: {
    iblIntensity: 0.75,
    keyColor: '#fff8ef', keyIntensity: 1.85, keyDirection: [0.6, 1.0, 0.5],
    fillColor: '#cde2ff', fillIntensity: 0.55, fillDirection: [-0.7, 0.45, -0.5],
    hemiSky: '#d9ecff', hemiGround: '#2f3742', hemiIntensity: 0.45
  }
};

const SHADOW_MAP_SIZES = { low: 512, medium: 1024, high: 2048 } as const;

function mapToneMapping(mode: ToneMappingMode) {
  switch (mode) {
    case 'agx': return AgXToneMapping;
    case 'neutral': return NeutralToneMapping;
    case 'aces':
    default: return ACESFilmicToneMapping;
  }
}

function hasExplicitDirectionalOrHemiLight(session: SceneSession): boolean {
  for (const record of session.entities.values()) {
    if (record.entity.kind === 'directional-light' || record.entity.kind === 'hemisphere-light') return true;
  }
  return false;
}

function computeVisibleSceneBounds(session: SceneSession): Box3 {
  session.root.updateMatrixWorld(true);
  const bounds = new Box3();
  const itemBox = new Box3();
  for (const part of session.environment.lightingMeshes) {
    if (!session.environment.root.visible) break;
    itemBox.setFromObject(part.mesh);
    if (!itemBox.isEmpty()) bounds.union(itemBox);
  }
  for (const record of session.entities.values()) {
    if (!record.root.visible || !folderState(record.entity, session.folders).visible) continue;
    if (!['model', 'box', 'sphere', 'plane', 'cylinder'].includes(record.entity.kind)) continue;
    itemBox.setFromObject(record.root);
    if (!itemBox.isEmpty()) bounds.union(itemBox);
  }
  return bounds;
}

function createConcreteTexture(): CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#3c434c';
  ctx.fillRect(0, 0, 512, 512);

  // Subtle deterministic industrial concrete aggregate variation
  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 6000; i++) {
    const x = Math.floor(rand() * 512);
    const y = Math.floor(rand() * 512);
    const size = 1 + Math.floor(rand() * 2);
    const delta = Math.floor((rand() - 0.5) * 20);
    const v = 60 + delta;
    ctx.fillStyle = `rgb(${v}, ${v + 5}, ${v + 12})`;
    ctx.fillRect(x, y, size, size);
  }

  // Subtle expansion joint seams
  ctx.strokeStyle = 'rgba(22, 26, 32, 0.42)';
  ctx.lineWidth = 2;
  for (const pos of [0, 256]) {
    ctx.beginPath();
    ctx.moveTo(pos, 0);
    ctx.lineTo(pos, 512);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, pos);
    ctx.lineTo(512, pos);
    ctx.stroke();
  }

  const texture = new CanvasTexture(canvas);
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.repeat.set(40, 40);
  texture.colorSpace = SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

export class VisualEffectsController {
  private readonly rigGroup = new Group();
  private readonly keyLight = new DirectionalLight(0xffffff, 1.85);
  private readonly fillLight = new DirectionalLight(0xcde2ff, 0.55);
  private readonly hemiLight = new HemisphereLight(0xd9ecff, 0x2f3742, 0.45);
  private readonly groundGroup = new Group();
  private readonly grid = new InfiniteGridHelper({ majorColor: 0x50606a, subColor: 0x34434b });
  private readonly axes = new AxesHelper(2);
  private readonly matteGeometry = new PlaneGeometry(400, 400);
  private readonly matteMaterial = new ShadowMaterial({ color: 0x000000, opacity: 0.35 });
  private readonly mattePlane: Mesh;
  private readonly concreteGeometry = new PlaneGeometry(400, 400);
  private readonly concreteTexture: CanvasTexture | null;
  private readonly concreteMaterial: MeshStandardMaterial;
  private readonly concretePlane: Mesh;
  private fallbackIblTarget: WebGLRenderTarget | null = null;
  private disposed = false;

  constructor(
    private readonly scene: Scene,
    private readonly renderer: WebGLRenderer,
    private readonly pmrem: PMREMGenerator,
    initialPresentationMode: PresentationMode
  ) {
    this.rigGroup.name = '__twinRuntimeLightingRig';
    this.rigGroup.visible = false;
    this.rigGroup.add(this.keyLight, this.keyLight.target, this.fillLight, this.fillLight.target, this.hemiLight);

    this.groundGroup.name = '__twinRuntimeGround';
    this.matteGeometry.rotateX(-Math.PI / 2);
    this.mattePlane = new Mesh(this.matteGeometry, this.matteMaterial);
    this.mattePlane.position.y = -0.002;
    this.mattePlane.receiveShadow = true;

    this.concreteGeometry.rotateX(-Math.PI / 2);
    this.concreteTexture = createConcreteTexture();
    this.concreteMaterial = new MeshStandardMaterial({
      color: this.concreteTexture ? 0xffffff : 0x3c434c,
      map: this.concreteTexture,
      roughness: 0.92,
      metalness: 0.04
    });
    this.concretePlane = new Mesh(this.concreteGeometry, this.concreteMaterial);
    this.concretePlane.position.y = -0.002;
    this.concretePlane.receiveShadow = true;

    this.groundGroup.add(this.grid, this.axes, this.mattePlane, this.concretePlane);
    this.scene.add(this.rigGroup, this.groundGroup);
    this.syncGround('grid', initialPresentationMode);
  }

  sync(session: SceneSession | null, presentationMode: PresentationMode): void {
    if (this.disposed) return;
    if (!session) {
      this.rigGroup.visible = false;
      this.scene.fog = null;
      this.scene.environment = null;
      this.syncGround('grid', presentationMode);
      return;
    }
    const resolved = resolveLightingVisualSettings(session.lighting);
    this.renderer.toneMapping = mapToneMapping(resolved.toneMapping);
    this.renderer.toneMappingExposure = session.lighting.exposure;
    this.renderer.shadowMap.enabled = session.lighting.shadows;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.syncEnvironmentIbl(session);
    this.syncFog(session.environmentSettings);
    this.syncShadowsAndRig(session);
    this.syncGround(resolved.groundStyle, presentationMode);
  }

  syncEnvironmentIbl(session: SceneSession | null): void {
    if (this.disposed) return;
    if (!session) {
      this.scene.environment = null;
      return;
    }
    const resolved = resolveLightingVisualSettings(session.lighting);
    const bakeReady = session.bake?.status.state === 'ready' && Boolean(session.bake.application);
    const useFallback = resolved.defaultIbl !== false && session.environmentSettings.illumination.kind === 'off' && !bakeReady;
    if (useFallback) {
      if (!this.fallbackIblTarget && !this.renderer.getContext().isContextLost()) {
        const room = new RoomEnvironment();
        try {
          this.fallbackIblTarget = this.pmrem.fromScene(room, 0.04);
        } finally {
          room.dispose();
        }
      }
      if (this.fallbackIblTarget) {
        const presetCfg = RIG_PRESETS[session.lighting.preset];
        this.scene.environment = this.fallbackIblTarget.texture;
        this.scene.environmentIntensity = presetCfg.iblIntensity;
        this.scene.environmentRotation.set(0, 0, 0);
      }
    } else if (session.environmentSettings.illumination.kind !== 'off') {
      this.scene.environment = session.environment.environment;
      this.scene.environmentIntensity = session.environment.environmentIntensity;
      this.scene.environmentRotation.set(0, session.environment.environmentRotation, 0);
    } else {
      this.scene.environment = null;
      this.scene.environmentIntensity = 1;
      this.scene.environmentRotation.set(0, 0, 0);
    }
  }

  syncFog(environmentSettings: SceneEnvironmentSettings | null): void {
    if (this.disposed) return;
    if (!environmentSettings) {
      this.scene.fog = null;
      return;
    }
    const fog = resolveEnvironmentFogSettings(environmentSettings);
    if (!fog.enabled) {
      this.scene.fog = null;
      return;
    }
    if (fog.kind === 'linear') {
      if (this.scene.fog instanceof Fog) {
        this.scene.fog.color.set(fog.color);
        this.scene.fog.near = fog.near;
        this.scene.fog.far = fog.far;
      } else {
        this.scene.fog = new Fog(fog.color, fog.near, fog.far);
      }
    } else if (this.scene.fog instanceof FogExp2) {
      this.scene.fog.color.set(fog.color);
      this.scene.fog.density = fog.density;
    } else {
      this.scene.fog = new FogExp2(fog.color, fog.density);
    }
  }

  syncShadowsAndRig(session: SceneSession | null): void {
    if (this.disposed || !session) {
      this.rigGroup.visible = false;
      return;
    }
    const lighting = session.lighting;
    const resolved = resolveLightingVisualSettings(lighting);
    const mapSize = SHADOW_MAP_SIZES[resolved.shadowQuality];
    const bounds = computeVisibleSceneBounds(session);
    const sphere = new Sphere();
    const center = new Vector3(0, 0, 0);
    let halfExtent = 40;
    if (!bounds.isEmpty()) {
      bounds.getBoundingSphere(sphere);
      if (Number.isFinite(sphere.radius) && sphere.center.toArray().every(Number.isFinite)) {
        center.copy(sphere.center);
        halfExtent = Math.min(Math.max(40, sphere.radius * 1.2), 500);
      }
    }

    const useRig = lighting.preset !== 'custom' && lighting.sceneLightsEnabled !== false && !hasExplicitDirectionalOrHemiLight(session);
    this.rigGroup.visible = useRig;
    const presetCfg = RIG_PRESETS[lighting.preset];
    if (useRig) {
      this.keyLight.color.set(presetCfg.keyColor);
      this.keyLight.intensity = presetCfg.keyIntensity;
      const keyDir = new Vector3(...presetCfg.keyDirection).normalize();
      this.keyLight.target.position.copy(center);
      this.keyLight.position.copy(center).addScaledVector(keyDir, halfExtent * 2.5);
      this.keyLight.target.updateMatrixWorld(true);
      this.keyLight.updateMatrixWorld(true);

      this.fillLight.color.set(presetCfg.fillColor);
      this.fillLight.intensity = presetCfg.fillIntensity;
      const fillDir = new Vector3(...presetCfg.fillDirection).normalize();
      this.fillLight.target.position.copy(center);
      this.fillLight.position.copy(center).addScaledVector(fillDir, halfExtent * 2);
      this.fillLight.castShadow = false;

      this.hemiLight.color.set(presetCfg.hemiSky);
      this.hemiLight.groundColor.set(presetCfg.hemiGround);
      this.hemiLight.intensity = presetCfg.hemiIntensity;
    }

    this.configureShadowLight(this.keyLight, mapSize, useRig && lighting.shadows, halfExtent);

    const resolve = compileLighting(lighting);
    for (const record of session.entities.values()) {
      if (!['directional-light', 'point-light', 'spot-light'].includes(record.entity.kind)) continue;
      const subject = { entityId: record.entity.entityId, name: record.entity.name, kind: record.entity.kind };
      const castsShadow = lighting.shadows && record.entity.parameters.castShadow !== false && resolve(subject).category !== 'excluded';
      record.object.root.traverse((object) => {
        if (object instanceof DirectionalLight || object instanceof PointLight || object instanceof SpotLight) {
          this.configureShadowLight(object, mapSize, castsShadow, halfExtent);
        }
      });
    }
  }

  private configureShadowLight(
    light: DirectionalLight | PointLight | SpotLight,
    mapSize: number,
    castShadow: boolean,
    halfExtent: number
  ): void {
    light.castShadow = castShadow;
    light.shadow.bias = -0.0005;
    light.shadow.normalBias = 0.02;
    if (light.shadow.mapSize.x !== mapSize || light.shadow.mapSize.y !== mapSize) {
      light.shadow.mapSize.set(mapSize, mapSize);
      light.shadow.map?.dispose();
      light.shadow.map = null;
    }
    if (light instanceof DirectionalLight) {
      light.shadow.camera.left = -halfExtent;
      light.shadow.camera.right = halfExtent;
      light.shadow.camera.top = halfExtent;
      light.shadow.camera.bottom = -halfExtent;
      light.shadow.camera.near = 0.5;
      light.shadow.camera.far = Math.max(200, halfExtent * 6);
      light.shadow.camera.updateProjectionMatrix();
    }
  }

  syncGround(groundStyle: GroundStyle, presentationMode: PresentationMode): void {
    if (this.disposed) return;
    this.axes.visible = presentationMode === 'editor';
    this.grid.visible = groundStyle === 'grid' && presentationMode === 'editor';
    this.mattePlane.visible = groundStyle === 'matte-shadow';
    this.concretePlane.visible = groundStyle === 'concrete';
  }

  onContextLost(): void {
    this.fallbackIblTarget?.dispose();
    this.fallbackIblTarget = null;
  }

  onContextRestored(session: SceneSession | null, presentationMode: PresentationMode): void {
    this.fallbackIblTarget?.dispose();
    this.fallbackIblTarget = null;
    this.sync(session, presentationMode);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.scene.fog = null;
    this.fallbackIblTarget?.dispose();
    this.fallbackIblTarget = null;
    this.rigGroup.removeFromParent();
    this.keyLight.dispose();
    this.fillLight.dispose();
    this.hemiLight.dispose();
    this.groundGroup.removeFromParent();
    this.grid.dispose();
    this.axes.dispose();
    this.matteGeometry.dispose();
    this.matteMaterial.dispose();
    this.concreteGeometry.dispose();
    this.concreteMaterial.dispose();
    this.concreteTexture?.dispose();
  }
}
