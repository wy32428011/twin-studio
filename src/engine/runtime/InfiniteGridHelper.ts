import {
  Color,
  DoubleSide,
  Fog,
  FogExp2,
  Group,
  MathUtils,
  Matrix4,
  Mesh,
  OrthographicCamera,
  PerspectiveCamera,
  PlaneGeometry,
  ShaderMaterial,
  Vector2,
  Vector3,
  type BufferGeometry,
  type Camera,
  type ColorRepresentation,
  type Intersection,
  type Material,
  type Object3D,
  type Raycaster,
  type Scene,
  type WebGLRenderer
} from 'three';

export interface InfiniteGridOptions {
  /** 主网格线颜色（默认 #50606a） */
  majorColor?: ColorRepresentation;
  /** 次网格线颜色（默认 #34434b） */
  subColor?: ColorRepresentation;
  /** 世界 X 轴基准线（Z = 0）强调色（默认 #8a4f4f） */
  xAxisColor?: ColorRepresentation;
  /** 世界 Z 轴基准线（X = 0）强调色（默认 #48749c） */
  zAxisColor?: ColorRepresentation;
  /** 主网格线基础不透明度（默认 0.9） */
  majorAlpha?: number;
  /** 次网格线基础不透明度（默认 0.65） */
  subAlpha?: number;
  /** 世界原点基准轴不透明度（默认 0.92） */
  axisAlpha?: number;
}

export interface InfiniteGridFrameState {
  isPerspective: boolean;
  anchorX: number;
  anchorZ: number;
  planeRadius: number;
  fadeRadius: number;
  levelIndex: number;
  lodFract: number;
  steps: [number, number, number];
  phasesX: [number, number, number];
  phasesZ: [number, number, number];
  gridNear: number;
  gridFar: number;
}

const MIN_LOD_EXPONENT = -1; // 最细支持 0.1m（10cm）精细网格，常规视角以 1m / 10m 为主
const MAX_LOD_EXPONENT = 7;  // 最粗支持至 10^7m ~ 10^9m 超大尺度
const SAFE_FLOAT32_COORD = 1e20;

const VERTEX_SHADER = /* glsl */ `
uniform float uPlaneRadius;
uniform mat4 uGridProjectionMatrix;
uniform mat4 uCameraProjectionMatrix;

varying vec2 vLocalXZ;
varying vec4 vCameraClipPos;
varying float vViewDepth;

void main() {
  vLocalXZ = position.xz * uPlaneRadius;
  vec4 viewPos = modelViewMatrix * vec4(position, 1.0);
  vViewDepth = -viewPos.z;
  vCameraClipPos = uCameraProjectionMatrix * viewPos;
  gl_Position = uGridProjectionMatrix * viewPos;
}
`;

const FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uSubGridColor;
uniform vec3 uMajorGridColor;
uniform vec3 uXAxisColor;
uniform vec3 uZAxisColor;
uniform float uSubAlpha;
uniform float uMajorAlpha;
uniform float uAxisAlpha;

uniform vec3 uSteps;
uniform float uLodFract;
uniform vec2 uPhase0;
uniform vec2 uPhase1;
uniform vec2 uPhase2;
uniform vec2 uAnchorXZ;
uniform vec2 uAnchorToCamXZ;
uniform float uCameraY;
uniform float uFadeRadius;
uniform float uIsPerspective;

uniform int uFogMode;
uniform vec3 uFogColor;
uniform vec3 uFogParams;

varying vec2 vLocalXZ;
varying vec4 vCameraClipPos;
varying float vViewDepth;

float computeGridLevel(vec2 phaseXZ, vec2 localXZ, vec2 worldDeriv, float stepSize, float lineWidthPx) {
  float safeStep = max(stepSize, 1e-6);
  vec2 scaledLocal = localXZ / safeStep;
  vec2 deriv = max(worldDeriv / safeStep, vec2(1e-6));

  vec2 coord = phaseXZ + scaledLocal;
  vec2 distCells = abs(fract(coord - 0.5) - 0.5);
  vec2 distPx = distCells / deriv;

  // 奈奎斯特亚像素低通衰减：在远端斜视网格过密前按轴向独立消隐，彻底杜绝摩尔纹与远景糊成灰块
  vec2 nyquistFade = 1.0 - smoothstep(0.22, 0.55, deriv);
  float halfW = lineWidthPx * 0.5;
  vec2 aa = (1.0 - smoothstep(max(0.0, halfW - 0.5), halfW + 0.5, distPx)) * nyquistFade;
  return max(aa.x, aa.y);
}

void main() {
  // 在统一控制流顶部先求屏幕空间偏导数（带 1e-6 严格除零保护），确保所有 WebGL2 / ANGLE 后端零边缘伪影
  vec2 worldDeriv = max(fwidth(vLocalXZ), vec2(1e-6));

  // 1. 透视相机镜头背面与近裁剪面保护（正交平行投影保留完整平面以覆盖极小 zoom 斜视）
  if (uIsPerspective > 0.5 && vCameraClipPos.w <= 0.0) {
    discard;
  }
  float safeClipW = abs(vCameraClipPos.w) > 1e-7 ? vCameraClipPos.w : (vCameraClipPos.w >= 0.0 ? 1e-7 : -1e-7);
  float camNdcZ = vCameraClipPos.z / safeClipW;
  if (uIsPerspective > 0.5 && camNdcZ < -1.0) {
    discard;
  }

  // 2. 径向无硬边平滑淡出：在触及承载平面正方形边界（uPlaneRadius = 1.15 * uFadeRadius）之前精确归零
  float radialDist = length(vLocalXZ);
  float normDist = radialDist / max(uFadeRadius, 1e-3);
  if (normDist >= 1.0) {
    discard;
  }

  float distanceFade;
  if (uIsPerspective > 0.5) {
    float radialFade = 1.0 - smoothstep(0.10, 1.0, normDist);
    radialFade *= radialFade;
    vec2 camToPointXZ = uAnchorToCamXZ + vLocalXZ;
    float rayLen = length(vec3(camToPointXZ.x, uCameraY, camToPointXZ.y));
    float sinElev = abs(uCameraY) / max(rayLen, 1e-4);
    float horizonFade = smoothstep(0.0015, 0.03, sinElev);
    distanceFade = radialFade * horizonFade;
  } else {
    // 正交视图：屏幕可视跨度内（normDist <= ~0.45）保持 1.0 满幅均匀铺满，外围缓冲区平滑淡出归零
    distanceFade = 1.0 - smoothstep(0.55, 1.0, normDist);
  }

  if (distanceFade <= 1e-4) {
    discard;
  }

  // 3. 三级连续十进制自适应 LOD（颜色、不透明度、线宽在层级进位处严格解析连续无跳变）
  const float SUB_WIDTH_PX = 1.15;
  const float MAJOR_WIDTH_PX = 1.40;
  float midWidthPx = mix(MAJOR_WIDTH_PX, SUB_WIDTH_PX, uLodFract);

  float line0 = computeGridLevel(uPhase0, vLocalXZ, worldDeriv, uSteps.x, SUB_WIDTH_PX);
  float line1 = computeGridLevel(uPhase1, vLocalXZ, worldDeriv, uSteps.y, midWidthPx);
  float line2 = computeGridLevel(uPhase2, vLocalXZ, worldDeriv, uSteps.z, MAJOR_WIDTH_PX);

  vec3 col0 = uSubGridColor;
  vec3 col1 = mix(uMajorGridColor, uSubGridColor, uLodFract);
  vec3 col2 = uMajorGridColor;

  float w0 = uSubAlpha * (1.0 - uLodFract);
  float w1 = mix(uMajorAlpha, uSubAlpha, uLodFract);
  float w2 = uMajorAlpha;

  float a0 = line0 * w0;
  float a1 = line1 * w1;
  float a2 = line2 * w2;

  vec3 color = col0;
  color = mix(color, col1, line1);
  color = mix(color, col2, line2);
  float alpha = max(max(a0, a1), a2);

  // 4. 世界原点 X=0 / Z=0 基准线适度强调（与原点 AxesHelper(2) 协调）
  vec2 worldXZ = uAnchorXZ + vLocalXZ;
  float distToXAxisPx = abs(worldXZ.y) / worldDeriv.y;
  float distToZAxisPx = abs(worldXZ.x) / worldDeriv.x;
  float xAxisMask = 1.0 - smoothstep(0.25, 1.30, distToXAxisPx);
  float zAxisMask = 1.0 - smoothstep(0.25, 1.30, distToZAxisPx);

  if (xAxisMask > 1e-3 || zAxisMask > 1e-3) {
    float axisMask = max(xAxisMask, zAxisMask);
    vec3 axisColor = xAxisMask >= zAxisMask ? uXAxisColor : uZAxisColor;
    if (xAxisMask > 1e-3 && zAxisMask > 1e-3) {
      axisColor = mix(uZAxisColor, uXAxisColor, xAxisMask / (xAxisMask + zAxisMask));
    }
    color = mix(color, axisColor, axisMask * 0.85);
    alpha = max(alpha, axisMask * uAxisAlpha);
  }

  alpha *= distanceFade;

  // 5. 场景雾效柔和融合（仅对网格线像素生效，不遮蔽透明背景）
  if (uFogMode == 1) {
    float fogDepth = max(vViewDepth, 0.0);
    float fogSpan = max(uFogParams.y - uFogParams.x, 1e-4);
    float fogFactor = clamp((fogDepth - uFogParams.x) / fogSpan, 0.0, 1.0);
    color = mix(color, uFogColor, fogFactor * 0.65);
    alpha *= 1.0 - fogFactor * 0.85;
  } else if (uFogMode == 2) {
    float fogDepth = max(vViewDepth, 0.0);
    float d = uFogParams.z * fogDepth;
    float fogFactor = clamp(1.0 - exp(-d * d), 0.0, 1.0);
    color = mix(color, uFogColor, fogFactor * 0.65);
    alpha *= 1.0 - fogFactor * 0.85;
  }

  if (alpha <= 1e-3) {
    discard;
  }

  // 6. 对齐真实相机深度缓冲并施加微小正偏置（避免与 Y=0 底面及 AxesHelper 深度闪烁，同时兼容高空超远视距）
  float winDepth = camNdcZ * 0.5 + 0.5;
  gl_FragDepth = clamp(winDepth + 2.5e-5, 0.000001, 0.999999);

  gl_FragColor = vec4(color, clamp(alpha, 0.0, 1.0));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

function createUnitHorizontalPlane(): PlaneGeometry {
  const geometry = new PlaneGeometry(2, 2, 1, 1);
  geometry.rotateX(-Math.PI / 2);
  // 清除绕 X 轴旋转产生的 ~6.12e-17 浮点残差，保证承载平面严格位于局部 Y = 0
  const pos = geometry.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    pos.setY(i, 0);
  }
  pos.needsUpdate = true;
  return geometry;
}

/**
 * 在 CPU float64 双精度下计算锚点坐标相对于网格步长的归一化相位余数 [-0.5, 0.5]，
 * 使 GPU 片元着色器仅对相机局部小偏移运算，彻底消除 >10000m 乃至百万米大坐标下的 float32 网格抖动与打滑。
 */
function computeGridPhase(coord: number, step: number): number {
  if (!Number.isFinite(coord) || !Number.isFinite(step) || step <= 0) return 0;
  const remainder = coord - Math.round(coord / step) * step;
  return remainder / step;
}

/**
 * 工业级无限延伸、全视距自适应 LOD 原生 Three.js 地面网格。
 */
export class InfiniteGridHelper extends Mesh<PlaneGeometry, ShaderMaterial> {
  private readonly cameraWorldPos = new Vector3();
  private readonly cameraForward = new Vector3();
  private readonly drawingBufferSize = new Vector2(1280, 720);
  private readonly gridProjectionMatrix = new Matrix4();
  private readonly cameraProjectionMatrix = new Matrix4();
  private lastFrameState: InfiniteGridFrameState | null = null;

  constructor(options: InfiniteGridOptions = {}) {
    const geometry = createUnitHorizontalPlane();
    const gridProjectionMatrix = new Matrix4();
    const cameraProjectionMatrix = new Matrix4();

    const material = new ShaderMaterial({
      name: 'TwinInfiniteGridMaterial',
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      side: DoubleSide,
      forceSinglePass: true,
      toneMapped: false,
      fog: false,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
      uniforms: {
        uSubGridColor: { value: new Color(options.subColor ?? 0x34434b) },
        uMajorGridColor: { value: new Color(options.majorColor ?? 0x50606a) },
        uXAxisColor: { value: new Color(options.xAxisColor ?? 0x8a4f4f) },
        uZAxisColor: { value: new Color(options.zAxisColor ?? 0x48749c) },
        uSubAlpha: { value: options.subAlpha ?? 0.65 },
        uMajorAlpha: { value: options.majorAlpha ?? 0.9 },
        uAxisAlpha: { value: options.axisAlpha ?? 0.92 },
        uPlaneRadius: { value: 2000 },
        uFadeRadius: { value: 1800 },
        uSteps: { value: new Vector3(1, 10, 100) },
        uLodFract: { value: 0 },
        uPhase0: { value: new Vector2(0, 0) },
        uPhase1: { value: new Vector2(0, 0) },
        uPhase2: { value: new Vector2(0, 0) },
        uAnchorXZ: { value: new Vector2(0, 0) },
        uAnchorToCamXZ: { value: new Vector2(0, 0) },
        uCameraY: { value: 8 },
        uIsPerspective: { value: 1 },
        uGridProjectionMatrix: { value: gridProjectionMatrix },
        uCameraProjectionMatrix: { value: cameraProjectionMatrix },
        uFogMode: { value: 0 },
        uFogColor: { value: new Color(0x000000) },
        uFogParams: { value: new Vector3(1, 1000, 0.001) }
      }
    });

    super(geometry, material);
    this.name = '__twinInfiniteGrid';
    this.frustumCulled = false;
    this.castShadow = false;
    this.receiveShadow = false;
    // 在不透明场景几何体写完深度之后、普通半透明实体（renderOrder >= 0）之前绘制，确保不透明遮挡与半透明叠加顺序均正确
    this.renderOrder = -1;
    this.gridProjectionMatrix = gridProjectionMatrix;
    this.cameraProjectionMatrix = cameraProjectionMatrix;
  }

  /**
   * 覆写为空实现，确保无限地面网格绝不参与任何射线拾取或模型拖放落点计算。
   */
  override raycast(_raycaster: Raycaster, _intersects: Intersection<Object3D>[]): void {
    // 显式隔离拾取
  }

  override onBeforeRender(
    renderer: WebGLRenderer,
    scene: Scene,
    camera: Camera,
    _geometry: BufferGeometry,
    _material: Material,
    _group: Group
  ): void {
    const pixelRatio = Math.max(renderer.getPixelRatio() || 1, 1e-3);
    renderer.getDrawingBufferSize(this.drawingBufferSize);
    const cssHeight = Math.max(1, this.drawingBufferSize.y / pixelRatio);
    this.syncWithCamera(camera, scene, cssHeight);
  }

  /**
   * 根据当前相机（透视或正交）姿态、视距与视口像素高度动态同步承载平面位置、无边界范围与多级十进制 LOD。
   */
  syncWithCamera(camera: Camera, scene: Scene | null = null, viewportHeightCssPx = 720): InfiniteGridFrameState | null {
    camera.updateMatrixWorld();
    this.cameraWorldPos.setFromMatrixPosition(camera.matrixWorld);
    if (
      !Number.isFinite(this.cameraWorldPos.x) ||
      !Number.isFinite(this.cameraWorldPos.y) ||
      !Number.isFinite(this.cameraWorldPos.z)
    ) {
      return this.lastFrameState;
    }

    camera.getWorldDirection(this.cameraForward);
    const cssHeight = Math.max(1, Number.isFinite(viewportHeightCssPx) ? viewportHeightCssPx : 720);
    const isOrtho = (camera as OrthographicCamera).isOrthographicCamera === true || camera instanceof OrthographicCamera;

    let anchorX = this.cameraWorldPos.x;
    let anchorZ = this.cameraWorldPos.z;
    let fadeRadius: number;
    let planeRadius: number;
    let targetMinStep: number;
    let gridNear: number;
    let gridFar: number;

    if (isOrtho) {
      const ortho = camera as OrthographicCamera;
      const zoom = Math.max(Number.isFinite(ortho.zoom) && ortho.zoom > 0 ? ortho.zoom : 1, 1e-6);
      const worldWidth = Math.abs(ortho.right - ortho.left) / zoom;
      const worldHeight = Math.abs(ortho.top - ortho.bottom) / zoom;
      const worldDiag = Math.max(Math.hypot(worldWidth, worldHeight), 1e-3);

      // 将正交承载平面锚定在屏幕中心视线与 Y = 0 地面的交点，确保高空斜视下视口中心始终处于网格核心覆盖区
      const fy = this.cameraForward.y;
      const absFy = Math.abs(fy);
      let centerRayDist = Math.abs(this.cameraWorldPos.y);
      if (absFy >= 0.035) {
        const tCenter = -this.cameraWorldPos.y / fy;
        const maxShift = Math.max(worldDiag * 30, Math.abs(this.cameraWorldPos.y) * 30);
        const clampedT = MathUtils.clamp(tCenter, -maxShift, maxShift);
        anchorX += this.cameraForward.x * clampedT;
        anchorZ += this.cameraForward.z * clampedT;
        centerRayDist = Math.abs(clampedT);
      }

      const groundHalfSpan = (worldDiag * 0.5) / Math.max(absFy, 0.035);
      fadeRadius = Math.max(groundHalfSpan * 2.4, 20);
      planeRadius = fadeRadius * 1.15;

      const metersPerPixel = Math.max(worldHeight, 1e-4) / cssHeight;
      targetMinStep = metersPerPixel * 65;

      const orthoNear = Number.isFinite(ortho.near) ? ortho.near : 0.1;
      const orthoFar = Number.isFinite(ortho.far) && ortho.far > orthoNear ? ortho.far : orthoNear + 2000;
      const extentDepth = centerRayDist + planeRadius * Math.SQRT2 + worldDiag + 100;
      gridNear = Math.min(orthoNear, -extentDepth);
      gridFar = Math.max(orthoFar, extentDepth);
    } else {
      const persp = camera as PerspectiveCamera;
      const absCamY = Math.abs(this.cameraWorldPos.y);
      const rawFov = typeof persp.getEffectiveFOV === 'function' ? persp.getEffectiveFOV() : (persp.fov || 50);
      const effectiveFovRad = MathUtils.degToRad(MathUtils.clamp(Number.isFinite(rawFov) ? rawFov : 50, 1, 175));
      const aspect = Number.isFinite(persp.aspect) && persp.aspect > 0 ? persp.aspect : 1;
      const tanHalfV = Math.tan(effectiveFovRad * 0.5);
      const tanHalfDiag = tanHalfV * Math.hypot(1, aspect);

      const cameraNear = Number.isFinite(persp.near) && persp.near > 0 ? persp.near : 0.1;
      const cameraFar = Number.isFinite(persp.far) && persp.far > cameraNear ? persp.far : 2000;

      // 综合相机高度 |camera.position.y| 与 camera.far：
      // 常规高度下在 camera.far * 0.9 内完全平滑淡出归零；高空拉远超过 camera.far 时随高度自适应扩展至新地平线
      const farBasedRadius = cameraFar * 0.9;
      const heightBasedRadius = Math.max(absCamY, 1) * Math.max(12, 10 * tanHalfDiag);
      fadeRadius = Math.max(farBasedRadius, heightBasedRadius, 50);
      planeRadius = fadeRadius * 1.15;

      const characteristicDist = Math.max(absCamY * 1.35, 0.5);
      const metersPerPixel = (2 * characteristicDist * tanHalfV) / cssHeight;
      targetMinStep = metersPerPixel * 65;

      const maxCornerDist = Math.hypot(absCamY, planeRadius * Math.SQRT2) * 1.2 + 50;
      gridFar = Math.max(cameraFar, maxCornerDist);
      gridNear = absCamY > cameraNear * 20
        ? Math.max(cameraNear, Math.min(absCamY * 0.05, gridFar * 1e-5))
        : cameraNear;
    }

    // 计算连续十进制对数 LOD 层级与三级步长
    const rawLod = MathUtils.clamp(
      Math.log10(Math.max(targetMinStep, Math.pow(10, MIN_LOD_EXPONENT))),
      MIN_LOD_EXPONENT,
      MAX_LOD_EXPONENT
    );
    const levelIndex = Math.min(Math.floor(rawLod), MAX_LOD_EXPONENT - 1);
    const lodFract = MathUtils.clamp(rawLod - levelIndex, 0, 1);

    const step0 = Math.pow(10, levelIndex);
    const step1 = Math.pow(10, levelIndex + 1);
    const step2 = Math.pow(10, levelIndex + 2);

    const phase0X = computeGridPhase(anchorX, step0);
    const phase0Z = computeGridPhase(anchorZ, step0);
    const phase1X = computeGridPhase(anchorX, step1);
    const phase1Z = computeGridPhase(anchorZ, step1);
    const phase2X = computeGridPhase(anchorX, step2);
    const phase2Z = computeGridPhase(anchorZ, step2);

    // 同步承载平面世界矩阵（在 WebGLRenderer 计算 modelViewMatrix 前生效，使大坐标平移在 CPU float64 下精确相消）
    this.position.set(anchorX, 0, anchorZ);
    this.rotation.set(0, 0, 0);
    this.scale.set(planeRadius, 1, planeRadius);
    this.updateMatrixWorld(true);

    // 构造网格专用投影矩阵：完全保留原相机 XY 投影与 zoom/offset，仅扩展 Z 裁剪范围
    this.cameraProjectionMatrix.copy(camera.projectionMatrix);
    this.gridProjectionMatrix.copy(camera.projectionMatrix);
    const te = this.gridProjectionMatrix.elements;
    const depthSpan = Math.max(gridFar - gridNear, 1e-3);
    if (isOrtho) {
      te[10] = -2 / depthSpan;
      te[14] = -(gridFar + gridNear) / depthSpan;
    } else {
      te[10] = -(gridFar + gridNear) / depthSpan;
      te[14] = (-2 * gridFar * gridNear) / depthSpan;
    }

    // 同步 Uniforms
    const uniforms = this.material.uniforms;
    uniforms.uPlaneRadius.value = planeRadius;
    uniforms.uFadeRadius.value = fadeRadius;
    (uniforms.uSteps.value as Vector3).set(step0, step1, step2);
    uniforms.uLodFract.value = lodFract;
    (uniforms.uPhase0.value as Vector2).set(phase0X, phase0Z);
    (uniforms.uPhase1.value as Vector2).set(phase1X, phase1Z);
    (uniforms.uPhase2.value as Vector2).set(phase2X, phase2Z);
    (uniforms.uAnchorXZ.value as Vector2).set(
      MathUtils.clamp(anchorX, -SAFE_FLOAT32_COORD, SAFE_FLOAT32_COORD),
      MathUtils.clamp(anchorZ, -SAFE_FLOAT32_COORD, SAFE_FLOAT32_COORD)
    );
    (uniforms.uAnchorToCamXZ.value as Vector2).set(
      anchorX - this.cameraWorldPos.x,
      anchorZ - this.cameraWorldPos.z
    );
    uniforms.uCameraY.value = this.cameraWorldPos.y;
    uniforms.uIsPerspective.value = isOrtho ? 0 : 1;

    // 同步场景雾效参数（零 Shader 重编译）
    const fog = scene?.fog ?? null;
    if (fog instanceof Fog) {
      uniforms.uFogMode.value = 1;
      (uniforms.uFogColor.value as Color).copy(fog.color);
      (uniforms.uFogParams.value as Vector3).set(fog.near, fog.far, 0);
    } else if (fog instanceof FogExp2) {
      uniforms.uFogMode.value = 2;
      (uniforms.uFogColor.value as Color).copy(fog.color);
      (uniforms.uFogParams.value as Vector3).set(0, 0, fog.density);
    } else {
      uniforms.uFogMode.value = 0;
    }

    const state: InfiniteGridFrameState = {
      isPerspective: !isOrtho,
      anchorX,
      anchorZ,
      planeRadius,
      fadeRadius,
      levelIndex,
      lodFract,
      steps: [step0, step1, step2],
      phasesX: [phase0X, phase1X, phase2X],
      phasesZ: [phase0Z, phase1Z, phase2Z],
      gridNear,
      gridFar
    };
    this.lastFrameState = state;
    return state;
  }

  getLastFrameState(): InfiniteGridFrameState | null {
    return this.lastFrameState;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}
