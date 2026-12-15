import {
  Color, Group, MathUtils, PMREMGenerator, Scene, Vector3,
  type Camera, type Mesh, type Texture, type WebGLRenderTarget
} from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import type { LightingPartInfo } from '../shared/engine';
import type { ProjectAsset, SceneEnvironmentSettings } from '../shared/types';
import { AssetResources, type Lease } from './AssetResources';
import { assetById, createModelObject, type RuntimeObject } from './SceneObjects';

export interface PreparedEnvironment {
  root: Group;
  background: Color | Texture | null;
  backgroundIntensity: number;
  backgroundBlurriness: number;
  backgroundRotation: number;
  environment: Texture | null;
  environmentIntensity: number;
  environmentRotation: number;
  lightingParts: LightingPartInfo[];
  lightingMeshes: Array<{ mesh: Mesh; info: LightingPartInfo }>;
  hasModelAnimations: boolean;
  update(camera: Camera, deltaSeconds: number, playAnimations: boolean): void;
  setShadows(enabled: boolean, partEnabled?: (part: LightingPartInfo) => boolean): void;
  dispose(): void;
}

function createSky(background: Extract<SceneEnvironmentSettings['background'], { kind: 'procedural' }>): Sky {
  const sky = new Sky();
  const uniforms = sky.material.uniforms;
  uniforms.turbidity.value = background.turbidity;
  uniforms.rayleigh.value = background.rayleigh;
  uniforms.mieCoefficient.value = background.mieCoefficient;
  uniforms.mieDirectionalG.value = background.mieDirectionalG;
  uniforms.sunPosition.value.copy(new Vector3().setFromSphericalCoords(
    1,
    MathUtils.degToRad(90 - background.sunElevationDegrees),
    MathUtils.degToRad(background.sunAzimuthDegrees)
  ));
  sky.frustumCulled = false;
  sky.renderOrder = -1000;
  return sky;
}

function inferLayout(asset: ProjectAsset): 'cubemap' | 'equirectangular' {
  return asset.metadata.projection === 'cubemap' || asset.metadata.faces ? 'cubemap' : 'equirectangular';
}

/** 先准备完整环境，调用者在成功后一次性提交；失败不会修改当前 Scene。 */
export async function prepareEnvironment(
  settings: SceneEnvironmentSettings,
  assets: ProjectAsset[],
  resources: AssetResources,
  pmrem: PMREMGenerator,
  checkCurrent: () => void = () => {}
): Promise<PreparedEnvironment> {
  if (!Number.isFinite(settings.modelOpacity) || settings.modelOpacity < 0 || settings.modelOpacity > 1) {
    throw new Error('环境模型透明度无效');
  }
  const root = new Group();
  root.name = 'Scene environment';
  const leases: Lease<Texture>[] = [];
  let model: RuntimeObject | undefined;
  let sky: Sky | undefined;
  let target: WebGLRenderTarget | undefined;
  let background: Color | Texture | null = null;
  let environment: Texture | null = null;
  let backgroundIntensity = 1;
  let backgroundBlurriness = 0;
  let backgroundRotation = 0;
  let environmentIntensity = 1;
  let environmentRotation = 0;

  const cleanup = () => {
    root.removeFromParent();
    if (sky) {
      sky.removeFromParent();
      sky.geometry.dispose();
      sky.material.dispose();
      sky = undefined;
    }
    target?.dispose();
    target = undefined;
    model?.dispose();
    model = undefined;
    for (const lease of leases.splice(0)) lease.release();
    root.clear();
  };

  try {
    if (settings.modelAssetId) {
      model = await createModelObject(resources, assetById(assets, settings.modelAssetId), settings.modelTransform, settings.modelOpacity, undefined, settings.modelVariant);
      checkCurrent();
      model.root.visible = settings.modelVisible;
      root.add(model.root);
    }

    const source = settings.background;
    let backgroundTexture: Texture | null = null;
    switch (source.kind) {
      case 'none':
        break;
      case 'color':
        if (!/^#[0-9a-f]{6}$/i.test(source.color)) throw new Error('天空背景颜色无效');
        if (source.visible) background = new Color(source.color);
        break;
      case 'equirectangular':
      case 'cubemap': {
        const lease = await resources.acquireTexture(assetById(assets, source.assetId), source.kind);
        leases.push(lease);
        checkCurrent();
        backgroundTexture = lease.value;
        background = source.visible ? backgroundTexture : null;
        backgroundIntensity = source.intensity;
        backgroundBlurriness = source.blurriness;
        backgroundRotation = MathUtils.degToRad(source.rotationYDegrees);
        break;
      }
      case 'procedural':
        checkCurrent();
        sky = createSky(source);
        if (settings.illumination.kind === 'background') {
          // PMREM 只采集天空，绝不把编辑辅助对象或场景物体烘焙进去。
          const temporary = new Scene();
          sky.scale.setScalar(500);
          temporary.add(sky);
          try {
            target = pmrem.fromScene(temporary, 0, 0.1, 1000);
            backgroundTexture = target.texture;
          } finally {
            temporary.remove(sky);
          }
        }
        if (source.visible) root.add(sky);
        break;
      default:
        throw new Error('不支持的天空背景类型');
    }

    const lighting = settings.illumination;
    if (lighting.kind === 'background') {
      if (!backgroundTexture) throw new Error('环境照明不能引用空背景或纯色背景');
      environment = backgroundTexture;
      environmentIntensity = lighting.intensity;
      environmentRotation = MathUtils.degToRad(lighting.rotationYDegrees);
    } else if (lighting.kind === 'asset') {
      const asset = assetById(assets, lighting.assetId);
      const lease = await resources.acquireTexture(asset, inferLayout(asset));
      leases.push(lease);
      checkCurrent();
      environment = lease.value;
      environmentIntensity = lighting.intensity;
      environmentRotation = MathUtils.degToRad(lighting.rotationYDegrees);
    } else if (lighting.kind !== 'off') {
      throw new Error('不支持的环境照明类型');
    }

    let disposed = false;
    return {
      root, background, backgroundIntensity, backgroundBlurriness, backgroundRotation,
      environment, environmentIntensity, environmentRotation, lightingParts: model?.lightingParts ?? [],
      lightingMeshes: model?.lightingMeshes ?? [], hasModelAnimations: Boolean(model?.animations?.length),
      update: (camera, deltaSeconds, playAnimations) => {
        model?.update(deltaSeconds, playAnimations);
        if (sky?.parent === root) {
          sky.position.copy(camera.position);
          // 官方天空顶点着色器把深度固定到远裁剪面，包围当前相机即可。
          sky.scale.setScalar(1000);
        }
      },
      setShadows: (enabled, partEnabled) => model?.setShadows(enabled, partEnabled),
      dispose: () => {
        if (disposed) return;
        disposed = true;
        cleanup();
      }
    };
  } catch (error) {
    cleanup();
    throw error;
  }
}

export function applyEnvironment(scene: Scene, prepared: PreparedEnvironment): void {
  scene.background = prepared.background;
  scene.backgroundIntensity = prepared.backgroundIntensity;
  scene.backgroundBlurriness = prepared.backgroundBlurriness;
  scene.backgroundRotation.set(0, prepared.backgroundRotation, 0);
  scene.environment = prepared.environment;
  scene.environmentIntensity = prepared.environmentIntensity;
  scene.environmentRotation.set(0, prepared.environmentRotation, 0);
}
