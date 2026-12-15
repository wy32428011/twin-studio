import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AmbientLight,
  BoxGeometry,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DirectionalLight,
  GridHelper,
  Group,
  Line,
  LineBasicMaterial,
  type Material,
  Mesh,
  MeshPhongMaterial,
  MeshStandardMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Quaternion,
  Raycaster,
  RingGeometry,
  Scene,
  SphereGeometry,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { TwinHighlightLevel, TwinProjectedMarker } from '../../shared/types';
import type { SceneMarker, SpatialDevice, SpatialLayer } from './extended-spatial';

export interface TwinChartSeriesPoint {
  label: string;
  value: number | null;
}

export interface TwinAlarmRecord {
  id: string;
  deviceId: string;
  title: string;
  time: string;
  status: 'error' | 'warning' | 'info' | 'success' | 'offline';
  source: string;
  description: string;
}

function disposeGroupChildren(group: Group): void {
  for (const child of group.children) {
    const obj = child as { geometry?: BufferGeometry; material?: Material | Material[] };
    obj.geometry?.dispose();
    if (Array.isArray(obj.material)) {
      obj.material.forEach(m => m.dispose());
    } else {
      obj.material?.dispose();
    }
  }
  group.clear();
}

export interface TwinSceneNode extends SpatialDevice {
  entityId?: string;
  kind: 'box' | 'sphere' | 'cylinder' | 'plane' | 'poi' | 'device';
  position: readonly [number, number, number];
  rotationQuaternion?: readonly [number, number, number, number];
  scale?: readonly [number, number, number];
  layerId?: string | null;
  color?: string;
  alarm?: boolean;
  highlightLevel?: TwinHighlightLevel;
  displayValue?: string | number;
  screenX?: number;
  screenY?: number;
}

export interface TwinRegionView {
  id: string;
  name: string;
  position: readonly [number, number, number];
  target: readonly [number, number, number];
  fov?: number;
}

export interface TwinPatrolWaypoint {
  position: readonly [number, number, number];
  target: readonly [number, number, number];
}

export interface TwinSceneLinkState {
  title?: string;
  isDemoFallback?: boolean;
  selectedDeviceId: string | null;
  activeRegionId: string | null;
  highlightedEntityId?: string | null;
  highlightLevel?: TwinHighlightLevel;
  patrolProgress: number;
  patrolPlaying: boolean;
  currentTimeUtcMs?: number | null;
  timeRange?: { startUtcMs: number; endUtcMsExclusive: number } | null;
  layers: SpatialLayer[];
  nodes: TwinSceneNode[];
  regions: TwinRegionView[];
  patrolRoute: TwinPatrolWaypoint[];
  projectedMarkers?: readonly TwinProjectedMarker[];
  alarms?: readonly TwinAlarmRecord[];
  seriesByDevice?: Readonly<Record<string, readonly TwinChartSeriesPoint[]>>;
  telemetryNoticeByDevice?: Readonly<Record<string, string>>;
}

export interface TwinSceneCanvasProps {
  state: TwinSceneLinkState;
  interactive?: boolean;
  onSelectNode?: (node: TwinSceneNode, marker: SceneMarker) => void;
  onSelectRegion?: (region: TwinRegionView) => void;
  onLayerChange?: (layerId: string, visible: boolean) => void;
  onPatrolPlayingChange?: (playing: boolean) => void;
  onPatrolProgressChange?: (progress: number) => void;
}

export const DEFAULT_TWIN_LAYERS: readonly SpatialLayer[] = [
  { id: 'layer-building', label: '园区厂房', visible: true },
  { id: 'layer-equipment', label: '核心设备', visible: true },
  { id: 'layer-pipeline', label: '管网与巡检', visible: true },
  { id: 'layer-alarm', label: '告警感知', visible: true },
];

export const DEFAULT_TWIN_REGIONS: readonly TwinRegionView[] = [
  { id: 'overview', name: '全域鸟瞰', position: [12, 10, 14], target: [0, 0.8, 0], fov: 45 },
  { id: 'pump-station', name: '一号泵房', position: [-3.5, 4.2, 6.5], target: [-3.2, 1.0, 0.5], fov: 40 },
  { id: 'energy-hub', name: '二号动力站', position: [6.8, 4.5, 6.2], target: [3.2, 1.2, -0.5], fov: 40 },
  { id: 'cooling-zone', name: '冷却塔作业区', position: [0.5, 5.2, -7.8], target: [0, 1.0, -3.2], fov: 42 },
];

export const DEFAULT_TWIN_PATROL_ROUTE: readonly TwinPatrolWaypoint[] = [
  { position: [11, 8.5, 13], target: [0, 0.8, 0] },
  { position: [-4.5, 3.8, 5.8], target: [-3.2, 1.0, 0.5] },
  { position: [5.5, 4.0, 5.5], target: [3.2, 1.2, -0.5] },
  { position: [1.2, 4.6, -6.5], target: [0, 1.0, -3.2] },
  { position: [11, 8.5, 13], target: [0, 0.8, 0] },
];

export const DEFAULT_TWIN_NODES: readonly TwinSceneNode[] = [
  {
    id: 'pump-1',
    name: '一号循环主泵',
    kind: 'cylinder',
    layerId: 'layer-equipment',
    position: [-3.2, 1.1, 0.5],
    scale: [1.1, 1.8, 1.1],
    color: '#38bdf8',
    status: '运行中',
    displayValue: '36.2 °C',
    screenX: 28,
    screenY: 52,
    properties: [
      { label: '设备编码', value: 'EQ-PUMP-01' },
      { label: '出水温度', value: '36.2 °C' },
      { label: '管网压力', value: '0.68 MPa' },
      { label: '实时流量', value: '142 m³/h' },
    ],
  },
  {
    id: 'fan-1',
    name: '二号变频排风机',
    kind: 'box',
    layerId: 'layer-alarm',
    position: [3.2, 1.2, -0.5],
    scale: [1.6, 2.0, 1.4],
    color: '#f97316',
    alarm: true,
    status: '高温告警',
    displayValue: '51.8 °C',
    screenX: 68,
    screenY: 46,
    properties: [
      { label: '设备编码', value: 'EQ-FAN-02' },
      { label: '轴承温度', value: '51.8 °C' },
      { label: '振动速度', value: '4.7 mm/s' },
      { label: '电机转速', value: '1480 rpm' },
    ],
  },
  {
    id: 'tower-1',
    name: '三号闭式冷却塔',
    kind: 'cylinder',
    layerId: 'layer-equipment',
    position: [0, 1.4, -3.2],
    scale: [1.5, 2.4, 1.5],
    color: '#22c55e',
    status: '运行中',
    displayValue: '28.4 °C',
    screenX: 50,
    screenY: 32,
    properties: [
      { label: '设备编码', value: 'EQ-TOWER-03' },
      { label: '回水温度', value: '28.4 °C' },
      { label: '补水液位', value: '86 %' },
      { label: '风机功率', value: '22.5 kW' },
    ],
  },
  {
    id: 'sensor-1',
    name: '总管网智能流量计',
    kind: 'sphere',
    layerId: 'layer-pipeline',
    position: [0.2, 0.9, 2.4],
    scale: [0.95, 0.95, 0.95],
    color: '#a855f7',
    status: '在线监测',
    displayValue: '310 m³/h',
    screenX: 51,
    screenY: 68,
    properties: [
      { label: '设备编码', value: 'SN-FLOW-04' },
      { label: '瞬时流量', value: '310 m³/h' },
      { label: '累计流量', value: '12,840 m³' },
      { label: '通讯延迟', value: '14 ms' },
    ],
  },
  {
    id: 'building-main',
    name: '联合动力厂房基座',
    kind: 'box',
    layerId: 'layer-building',
    position: [0, 0.15, -0.4],
    scale: [11.5, 0.3, 9.5],
    color: '#1e3a52',
    status: '结构正常',
    screenX: 50,
    screenY: 82,
    properties: [
      { label: '区域编号', value: 'ZONE-A01' },
      { label: '建筑面积', value: '4,200 ㎡' },
      { label: '环境湿度', value: '52 %RH' },
    ],
  },
];

export function nodeToSceneMarker(node: TwinSceneNode): SceneMarker {
  const x =
    typeof node.screenX === 'number' && Number.isFinite(node.screenX)
      ? Math.max(8, Math.min(92, node.screenX))
      : Math.max(8, Math.min(92, Math.round(50 + node.position[0] * 5.5)));
  const y =
    typeof node.screenY === 'number' && Number.isFinite(node.screenY)
      ? Math.max(10, Math.min(90, node.screenY))
      : Math.max(10, Math.min(90, Math.round(52 + node.position[2] * 5.5)));
  return {
    id: node.id,
    name: node.name,
    status: node.status,
    properties: node.properties,
    x,
    y,
    displayValue: node.displayValue,
    alarm: node.alarm,
  };
}

export function visibleSceneMarkers(state: TwinSceneLinkState): SceneMarker[] {
  const visibleLayers = new Map(state.layers.map(layer => [layer.id, layer.visible]));
  if (state.projectedMarkers !== undefined) {
    const nodeByKey = new Map<string, TwinSceneNode>();
    for (const node of state.nodes) {
      nodeByKey.set(node.id, node);
      if (node.entityId) nodeByKey.set(node.entityId, node);
    }
    const result: SceneMarker[] = [];
    for (const marker of state.projectedMarkers) {
      if (!marker.visible) continue;
      if (!Number.isFinite(marker.screenX) || !Number.isFinite(marker.screenY)) continue;
      if (marker.screenX < 0 || marker.screenX > 100 || marker.screenY < 0 || marker.screenY > 100) continue;
      const matched = nodeByKey.get(marker.entityId) ?? (marker.deviceId ? nodeByKey.get(marker.deviceId) : undefined);
      if (matched?.layerId && visibleLayers.get(matched.layerId) === false) continue;
      result.push({
        id: marker.deviceId || marker.entityId,
        name: marker.label,
        status: marker.status ?? matched?.status,
        properties: matched?.properties,
        x: marker.screenX,
        y: marker.screenY,
        displayValue: marker.status ?? matched?.displayValue,
        alarm: marker.alarmLevel === 'warning' || marker.alarmLevel === 'alarm',
      });
    }
    return result;
  }
  return state.nodes
    .filter(node => {
      if (node.id === 'building-main') return false;
      if (!node.layerId) return true;
      return visibleLayers.get(node.layerId) !== false;
    })
    .map(nodeToSceneMarker);
}

export function interpolatePatrolPose(
  route: readonly TwinPatrolWaypoint[],
  progress: number,
): { position: [number, number, number]; target: [number, number, number] } {
  if (!route.length) {
    return { position: [12, 10, 14], target: [0, 0.8, 0] };
  }
  if (route.length === 1) {
    return {
      position: [...route[0].position] as [number, number, number],
      target: [...route[0].target] as [number, number, number],
    };
  }
  const clamped = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));
  const scaled = clamped * (route.length - 1);
  const segIndex = Math.min(route.length - 2, Math.floor(scaled));
  const t = scaled - segIndex;
  const a = route[segIndex];
  const b = route[segIndex + 1];
  const lerp = (u: number, v: number) => Number((u + (v - u) * t).toFixed(4));
  return {
    position: [
      lerp(a.position[0], b.position[0]),
      lerp(a.position[1], b.position[1]),
      lerp(a.position[2], b.position[2]),
    ],
    target: [lerp(a.target[0], b.target[0]), lerp(a.target[1], b.target[1]), lerp(a.target[2], b.target[2])],
  };
}

/**
 * 嵌入式三维数字孪生画布：
 * - 支持直接渲染 Three.js 场景节点（或者从宿主 SceneDocument 转换来的三维节点）
 * - 支持鼠标点击拾取（Raycaster）三维设备实体并触发大屏 selectDevice 联动
 * - 支持响应大屏 selectedDeviceId 高亮环与相机平滑聚焦
 * - 支持响应图层显隐（layerChange）、区域预设视角切换（regionViews）与巡检漫游路线动画（patrolRoute）
 */
export function TwinSceneCanvas({
  state,
  interactive = true,
  onSelectNode,
  onSelectRegion,
  onLayerChange,
  onPatrolPlayingChange,
}: TwinSceneCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [webglError, setWebglError] = useState<string | null>(null);
  const callbacksRef = useRef({ onSelectNode, onSelectRegion, onLayerChange, onPatrolPlayingChange });
  callbacksRef.current = { onSelectNode, onSelectRegion, onLayerChange, onPatrolPlayingChange };
  const stateRef = useRef(state);
  stateRef.current = state;
  const prevSelectedDeviceIdRef = useRef<string | null>(state.selectedDeviceId);
  const prevRegionIdRef = useRef<string | null>(state.activeRegionId);
  const prevPatrolProgressRef = useRef<number>(state.patrolProgress);

  const sceneRefs = useRef<{
    renderer: WebGLRenderer;
    scene: Scene;
    camera: PerspectiveCamera;
    controls: OrbitControls;
    nodeGroup: Group;
    routeGroup: Group;
    highlightRing: Mesh;
    patrolDrone: Mesh;
    meshMap: Map<string, Mesh>;
    render: () => void;
  } | null>(null);

  const selectedNode = useMemo(
    () =>
      state.nodes.find(
        item => item.id === state.selectedDeviceId || (item.entityId !== undefined && item.entityId === state.selectedDeviceId),
      ) ?? null,
    [state.nodes, state.selectedDeviceId],
  );

  // 初始化 WebGLRenderer 与基础场景
  useEffect(() => {
    const host = containerRef.current;
    if (!host) return;
    let renderer: WebGLRenderer;
    try {
      renderer = new WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      setWebglError('当前运行环境未启用 WebGL，已切换为三维孪生拓扑互动视图');
      return;
    }
    setWebglError(null);

    const scene = new Scene();
    const camera = new PerspectiveCamera(42, 1, 0.1, 200);
    camera.position.set(12, 10, 14);

    const ambient = new AmbientLight(0xffffff, 1.25);
    const dirLight = new DirectionalLight(0xffffff, 2.1);
    dirLight.position.set(10, 18, 12);
    const backLight = new DirectionalLight(0x76d5f7, 0.85);
    backLight.position.set(-10, 8, -10);
    scene.add(ambient, dirLight, backLight);

    const grid = new GridHelper(20, 20, new Color('#3b82f6'), new Color('#1e3a5f'));
    grid.position.y = -0.02;
    scene.add(grid);

    const nodeGroup = new Group();
    const routeGroup = new Group();
    scene.add(nodeGroup, routeGroup);

    // 选中设备底部高亮光环
    const ringGeo = new RingGeometry(0.95, 1.28, 32);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new MeshPhongMaterial({
      color: new Color('#38bdf8'),
      emissive: new Color('#0284c7'),
      side: 2,
      transparent: true,
      opacity: 0.9,
    });
    const highlightRing = new Mesh(ringGeo, ringMat);
    highlightRing.visible = false;
    scene.add(highlightRing);

    // 巡检漫游信标球
    const droneGeo = new SphereGeometry(0.32, 20, 16);
    const droneMat = new MeshPhongMaterial({
      color: new Color('#facc15'),
      emissive: new Color('#eab308'),
    });
    const patrolDrone = new Mesh(droneGeo, droneMat);
    patrolDrone.visible = false;
    scene.add(patrolDrone);

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    host.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 0.8, 0);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 2.5;
    controls.maxDistance = 42;
    controls.update();

    const render = () => {
      renderer.render(scene, camera);
    };
    controls.addEventListener('change', render);

    const meshMap = new Map<string, Mesh>();
    sceneRefs.current = {
      renderer,
      scene,
      camera,
      controls,
      nodeGroup,
      routeGroup,
      highlightRing,
      patrolDrone,
      meshMap,
      render,
    };

    const resize = () => {
      const width = host.clientWidth;
      const height = host.clientHeight;
      if (!width || !height) return;
      renderer.setSize(width, height);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      render();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();

    const raycaster = new Raycaster();
    let pointerDownPos: { x: number; y: number } | null = null;

    const onPointerDown = (event: PointerEvent) => {
      pointerDownPos = { x: event.clientX, y: event.clientY };
    };
    const onPointerUp = (event: PointerEvent) => {
      if (!pointerDownPos || Math.hypot(event.clientX - pointerDownPos.x, event.clientY - pointerDownPos.y) > 5) {
        pointerDownPos = null;
        return;
      }
      pointerDownPos = null;
      const rect = renderer.domElement.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const ndc = new Vector2(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1,
      );
      raycaster.setFromCamera(ndc, camera);
      const pickables = Array.from(meshMap.values()).filter(m => m.visible);
      const hits = raycaster.intersectObjects(pickables, false);
      const hit = hits.find(item => item.object.userData?.nodeId && item.object.userData.nodeId !== 'building-main');
      if (!hit) return;
      const node = stateRef.current.nodes.find(item => item.id === hit.object.userData.nodeId);
      if (node) {
        callbacksRef.current.onSelectNode?.(node, nodeToSceneMarker(node));
      }
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);

    return () => {
      sceneRefs.current = null;
      observer.disconnect();
      controls.removeEventListener('change', render);
      controls.dispose();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      ringGeo.dispose();
      ringMat.dispose();
      droneGeo.dispose();
      droneMat.dispose();
      grid.dispose();
      disposeGroupChildren(routeGroup);
      meshMap.forEach(mesh => {
        mesh.geometry.dispose();
        if (Array.isArray(mesh.material)) mesh.material.forEach(m => m.dispose());
        else mesh.material.dispose();
      });
      meshMap.clear();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);

  // 同步三维节点、图层显隐与巡检轨迹线
  useEffect(() => {
    const refs = sceneRefs.current;
    if (!refs) return;
    const { nodeGroup, routeGroup, meshMap, highlightRing, render } = refs;

    // 清理旧网格
    meshMap.forEach(mesh => {
      mesh.geometry.dispose();
      if (Array.isArray(mesh.material)) mesh.material.forEach(m => m.dispose());
      else mesh.material.dispose();
    });
    meshMap.clear();
    nodeGroup.clear();
    disposeGroupChildren(routeGroup);

    const layerVisibility = new Map(state.layers.map(layer => [layer.id, layer.visible]));

    for (const node of state.nodes) {
      const isVisible = !node.layerId || layerVisibility.get(node.layerId) !== false;
      const [sx, sy, sz] = node.scale ?? [1, 1, 1];
      let geometry: BufferGeometry;
      if (node.kind === 'cylinder') {
        geometry = new CylinderGeometry(0.55 * sx, 0.65 * sx, 1.0 * sy, 24);
      } else if (node.kind === 'sphere' || node.kind === 'poi') {
        geometry = new SphereGeometry(0.65 * Math.max(sx, sy, sz), 24, 18);
      } else if (node.kind === 'plane') {
        geometry = new PlaneGeometry(1.4 * sx, 1.4 * sz);
        geometry.rotateX(-Math.PI / 2);
      } else {
        geometry = new BoxGeometry(1.0 * sx, 1.0 * sy, 1.0 * sz);
      }

      const isSelected =
        state.selectedDeviceId === node.id || (node.entityId !== undefined && state.selectedDeviceId === node.entityId);
      const isHighlighted =
        state.highlightedEntityId != null &&
        state.highlightLevel !== 'none' &&
        (state.highlightedEntityId === node.id || state.highlightedEntityId === node.entityId);
      const highlightEmissive =
        state.highlightLevel === 'alarm'
          ? '#ef4444'
          : state.highlightLevel === 'warning'
            ? '#f59e0b'
            : state.highlightLevel === 'info'
              ? '#38bdf8'
              : '#38bdf8';
      const baseColor = node.alarm ? '#ef4444' : node.color ?? '#38bdf8';
      const material = new MeshStandardMaterial({
        color: new Color(baseColor),
        roughness: node.id === 'building-main' ? 0.85 : 0.35,
        metalness: node.id === 'building-main' ? 0.15 : 0.45,
        emissive: new Color(
          isHighlighted ? highlightEmissive : isSelected ? '#38bdf8' : node.alarm ? '#7f1d1d' : '#000000',
        ),
        emissiveIntensity: isHighlighted ? 0.65 : isSelected ? 0.55 : node.alarm ? 0.4 : 0,
      });

      const mesh = new Mesh(geometry, material);
      mesh.position.set(node.position[0], node.position[1], node.position[2]);
      if (node.rotationQuaternion) {
        mesh.quaternion.copy(new Quaternion(...node.rotationQuaternion));
      }
      mesh.visible = isVisible;
      mesh.userData = { nodeId: node.id };
      nodeGroup.add(mesh);
      meshMap.set(node.id, mesh);
    }

    // 绘制巡检路线折线
    const pipelineVisible = layerVisibility.get('layer-pipeline') !== false;
    if (state.patrolRoute.length > 1 && pipelineVisible) {
      const points = state.patrolRoute.map(wp => new Vector3(wp.position[0], Math.max(0.35, wp.position[1] * 0.25), wp.position[2]));
      const lineGeo = new BufferGeometry().setFromPoints(points);
      const lineMat = new LineBasicMaterial({ color: '#facc15' });
      const routeLine = new Line(lineGeo, lineMat);
      routeGroup.add(routeLine);
    }

    // 更新选中高亮环
    const currentSelected = state.nodes.find(
      n => n.id === state.selectedDeviceId || (n.entityId !== undefined && n.entityId === state.selectedDeviceId),
    );
    const currentLayerVisible =
      currentSelected && (!currentSelected.layerId || layerVisibility.get(currentSelected.layerId) !== false);
    if (currentSelected && currentLayerVisible) {
      highlightRing.position.set(currentSelected.position[0], 0.05, currentSelected.position[2]);
      highlightRing.visible = true;
    } else {
      highlightRing.visible = false;
    }

    render();
  }, [state.nodes, state.layers, state.selectedDeviceId, state.highlightedEntityId, state.highlightLevel, state.patrolRoute]);

  // 仅在 selectedDeviceId 真实变更时平滑聚焦三维相机，避免实时遥测更新 nodes 时打断用户的相机操控
  useEffect(() => {
    const prevId = prevSelectedDeviceIdRef.current;
    prevSelectedDeviceIdRef.current = state.selectedDeviceId;
    if (state.selectedDeviceId === prevId) return;
    const refs = sceneRefs.current;
    if (!refs || !state.selectedDeviceId) return;
    const targetNode = stateRef.current.nodes.find(
      n => n.id === state.selectedDeviceId || (n.entityId !== undefined && n.entityId === state.selectedDeviceId),
    );
    if (!targetNode || targetNode.id === 'building-main') return;
    const [nx, ny, nz] = targetNode.position;
    refs.controls.target.set(nx, ny, nz);
    refs.camera.position.set(nx + 4.2, ny + 3.4, nz + 5.2);
    refs.controls.update();
    refs.render();
  }, [state.selectedDeviceId]);

  // 仅在 activeRegionId 真实变更时恢复对应区域相机位姿
  useEffect(() => {
    const prevRegion = prevRegionIdRef.current;
    prevRegionIdRef.current = state.activeRegionId;
    if (state.activeRegionId === prevRegion) return;
    const refs = sceneRefs.current;
    if (!refs || !state.activeRegionId) return;
    const region = stateRef.current.regions.find(r => r.id === state.activeRegionId);
    if (!region) return;
    refs.camera.position.set(region.position[0], region.position[1], region.position[2]);
    refs.controls.target.set(region.target[0], region.target[1], region.target[2]);
    if (region.fov) {
      refs.camera.fov = region.fov;
      refs.camera.updateProjectionMatrix();
    }
    refs.controls.update();
    refs.render();
  }, [state.activeRegionId]);

  // 巡检漫游进度或播放状态变化时更新巡检信标，仅在主动巡检或拖动巡检条时驱动相机
  useEffect(() => {
    const prevProgress = prevPatrolProgressRef.current;
    prevPatrolProgressRef.current = state.patrolProgress;
    const refs = sceneRefs.current;
    if (!refs) return;
    const hasRoute = state.patrolRoute.length > 1;
    const pose = interpolatePatrolPose(state.patrolRoute, state.patrolProgress);
    const activePatrol = hasRoute && (state.patrolPlaying || state.patrolProgress > 0);
    refs.patrolDrone.visible = activePatrol;
    if (hasRoute) {
      refs.patrolDrone.position.set(
        pose.target[0] + (pose.position[0] - pose.target[0]) * 0.35,
        Math.max(0.8, pose.target[1] + 0.6),
        pose.target[2] + (pose.position[2] - pose.target[2]) * 0.35,
      );
    }
    if (hasRoute && (state.patrolPlaying || state.patrolProgress !== prevProgress)) {
      refs.camera.position.set(pose.position[0], pose.position[1], pose.position[2]);
      refs.controls.target.set(pose.target[0], pose.target[1], pose.target[2]);
      refs.controls.update();
    }
    refs.render();
  }, [state.patrolProgress, state.patrolPlaying, state.patrolRoute]);

  const visibleFallbackNodes = useMemo(
    () =>
      state.nodes.filter(node => {
        if (node.id === 'building-main') return false;
        if (!node.layerId) return true;
        const layer = state.layers.find(l => l.id === node.layerId);
        return layer ? layer.visible : true;
      }),
    [state.nodes, state.layers],
  );

  return (
    <div className="td-twin-scene-host" data-testid="twin-scene-canvas" data-selected-device={state.selectedDeviceId ?? ''}>
      {/* 顶部三维状态与视角快捷控制栏 */}
      <div className="td-twin-hud-top">
        <div className="td-twin-hud-regions" role="group" aria-label="三维区域视角切换">
          {state.regions.map(region => (
            <button
              key={region.id}
              type="button"
              className={`td-twin-hud-chip${state.activeRegionId === region.id ? ' is-active' : ''}`}
              disabled={!interactive}
              onClick={event => {
                event.stopPropagation();
                onSelectRegion?.(region);
              }}
            >
              {region.name}
            </button>
          ))}
        </div>
        <div className="td-twin-hud-actions">
          <button
            type="button"
            className={`td-twin-hud-chip${state.patrolPlaying ? ' is-active' : ''}`}
            disabled={!interactive || state.patrolRoute.length < 2}
            onClick={event => {
              event.stopPropagation();
              onPatrolPlayingChange?.(!state.patrolPlaying);
            }}
          >
            {state.patrolPlaying ? '⏸ 暂停巡检' : '▶ 自动巡检'}
          </button>
        </div>
      </div>

      {/* Three.js WebGL 渲染容器 或 无 WebGL 时的三维等轴测交互回退视图 */}
      {webglError ? (
        <div className="td-twin-fallback" role="region" aria-label="三维数字孪生交互视口">
          {visibleFallbackNodes.length === 0 ? (
            <div className="td-spatial-empty">当前场景暂无可联动设备实体</div>
          ) : (
            <div className="td-twin-fallback-grid">
              {visibleFallbackNodes.map(node => {
                const isSelected =
                  state.selectedDeviceId === node.id ||
                  (node.entityId !== undefined && state.selectedDeviceId === node.entityId);
                return (
                  <button
                    key={node.id}
                    type="button"
                    data-testid={`twin-node-${node.id}`}
                    className={`td-twin-node-pill${isSelected ? ' is-selected' : ''}${node.alarm ? ' is-alarm' : ''}`}
                    disabled={!interactive}
                    onClick={event => {
                      event.stopPropagation();
                      onSelectNode?.(node, nodeToSceneMarker(node));
                    }}
                  >
                    <span className="td-twin-node-icon">{node.alarm ? '⚠' : '◈'}</span>
                    <span className="td-twin-node-info">
                      <strong>{node.name}</strong>
                      <small>{node.displayValue ?? node.status ?? node.kind}</small>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <div className="td-twin-webgl-canvas" ref={containerRef} />
      )}

      {/* 底部选中实体状态条 */}
      <div className="td-twin-hud-bottom" role="status">
        <span>
          {selectedNode
            ? `已聚焦设备：${selectedNode.name}${selectedNode.status ? `（${selectedNode.status}）` : ''}`
            : '点击三维模型或空间标记可联动大屏图表与属性卡'}
        </span>
        <span>
          {state.patrolPlaying
            ? `巡检漫游中 · ${Math.round(state.patrolProgress * 100)}%`
            : `预设视角：${state.regions.find(r => r.id === state.activeRegionId)?.name ?? '自由视角'}`}
        </span>
      </div>
    </div>
  );
}
