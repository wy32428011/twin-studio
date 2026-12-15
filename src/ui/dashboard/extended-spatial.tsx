import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AmbientLight, BufferGeometry, Color, DirectionalLight, Group, Line, LineBasicMaterial, Mesh, MeshBasicMaterial, MeshPhongMaterial, PerspectiveCamera, Raycaster, Scene, SphereGeometry, Vector2, Vector3, WebGLRenderer, WireframeGeometry, LineSegments } from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GlassPanel } from './components';
import { useTwinSceneHost } from './linkage';
import './extended-spatial.css';

export interface ViewportRectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * 将相对整个 3D 视口的全局投影百分比坐标精准换算为 `scene-viewport` 槽位内的局部百分比坐标。
 * 落在 `[0, 100]` 槽位窗口之外的标记返回 `null`（隐藏）；若缺少任一有效矩形则平稳回退原坐标。
 */
export function mapGlobalMarkerToLocalSlot(
  marker: SceneMarker,
  viewportRect: ViewportRectLike | null | undefined,
  slotRect: ViewportRectLike | null | undefined,
): SceneMarker | null {
  if (!Number.isFinite(marker.x) || !Number.isFinite(marker.y) || marker.x < 0 || marker.x > 100 || marker.y < 0 || marker.y > 100) {
    return null;
  }
  if (
    !viewportRect ||
    !slotRect ||
    !Number.isFinite(viewportRect.left) ||
    !Number.isFinite(viewportRect.top) ||
    !Number.isFinite(viewportRect.width) ||
    !Number.isFinite(viewportRect.height) ||
    !Number.isFinite(slotRect.left) ||
    !Number.isFinite(slotRect.top) ||
    !Number.isFinite(slotRect.width) ||
    !Number.isFinite(slotRect.height) ||
    viewportRect.width <= 0 ||
    viewportRect.height <= 0 ||
    slotRect.width <= 0 ||
    slotRect.height <= 0
  ) {
    return marker;
  }
  const clientX = viewportRect.left + (marker.x / 100) * viewportRect.width;
  const clientY = viewportRect.top + (marker.y / 100) * viewportRect.height;
  const localX = ((clientX - slotRect.left) / slotRect.width) * 100;
  const localY = ((clientY - slotRect.top) / slotRect.height) * 100;
  if (!Number.isFinite(localX) || !Number.isFinite(localY)) return null;
  if (localX < 0 || localX > 100 || localY < 0 || localY > 100) return null;
  return { ...marker, x: localX, y: localY };
}

function copyRectLike(rect: DOMRect | ViewportRectLike | null | undefined): ViewportRectLike | null {
  if (!rect || !Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0) {
    return null;
  }
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

function sameRectLike(a: ViewportRectLike | null, b: ViewportRectLike | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    Math.abs(a.left - b.left) < 0.25 &&
    Math.abs(a.top - b.top) < 0.25 &&
    Math.abs(a.width - b.width) < 0.25 &&
    Math.abs(a.height - b.height) < 0.25
  );
}

/** 宿主负责场景、投影及数据生命周期；组件不会释放或更改宿主资源。 */
export interface SpatialDevice {
  id: string;
  name: string;
  status?: string;
  properties?: ReadonlyArray<{ label: string; value: ReactNode }>;
}
export interface SceneMarker extends SpatialDevice {
  /** 相对于场景视窗左上角的百分比，由宿主实时投影；不可见点应省略。 */
  x: number;
  y: number;
  displayValue?: ReactNode;
  alarm?: boolean;
}
export interface SpatialLayer { id: string; label: string; visible: boolean; disabled?: boolean }
export interface SceneViewportProps {
  title?: string;
  scene?: ReactNode;
  markers?: readonly SceneMarker[];
  selectedId?: string | null;
  onSelectDevice?: (device: SceneMarker) => void;
  layers?: readonly SpatialLayer[];
  onLayerChange?: (id: string, visible: boolean) => void;
  controls?: ReactNode;
  passthrough?: boolean;
  /** 可选：显式传入底层 3D 视口矩形获取函数；未传入且处于 passthrough 时自动读取 TwinSceneHostContext。 */
  getHostViewportRect?: () => DOMRect | null;
}
export function SceneViewport({ title = '三维场景', scene, markers = [], selectedId, onSelectDevice, layers = [], onLayerChange, controls, passthrough = false, getHostViewportRect }: SceneViewportProps) {
  const hostAdapter = useTwinSceneHost();
  const resolveViewportRect = getHostViewportRect ?? hostAdapter?.getViewportRect;
  const viewportSlotRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<(() => void) | null>(null);
  const [slotMetrics, setSlotMetrics] = useState<{ viewport: ViewportRectLike | null; slot: ViewportRectLike | null }>({
    viewport: null,
    slot: null,
  });

  useLayoutEffect(() => {
    if (!passthrough || !resolveViewportRect) {
      measureRef.current = null;
      setSlotMetrics(prev => (prev.viewport === null && prev.slot === null ? prev : { viewport: null, slot: null }));
      return;
    }
    const slotEl = viewportSlotRef.current;
    if (!slotEl) return;

    const measure = () => {
      const nextViewport = copyRectLike(resolveViewportRect());
      const nextSlot = copyRectLike(slotEl.getBoundingClientRect());
      setSlotMetrics(prev =>
        sameRectLike(prev.viewport, nextViewport) && sameRectLike(prev.slot, nextSlot)
          ? prev
          : { viewport: nextViewport, slot: nextSlot },
      );
    };

    measureRef.current = measure;
    measure();
    const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    resizeObserver?.observe(slotEl);
    const canvasViewportEl = slotEl.closest('.dw-canvas-viewport');
    if (canvasViewportEl) resizeObserver?.observe(canvasViewportEl);

    const mutationObserver = typeof MutationObserver !== 'undefined' ? new MutationObserver(measure) : null;
    const widgetEl = slotEl.closest('.dw-widget');
    const canvasEl = slotEl.closest('.dw-canvas');
    if (widgetEl) mutationObserver?.observe(widgetEl, { attributes: true, attributeFilter: ['style', 'class'] });
    if (canvasEl) mutationObserver?.observe(canvasEl, { attributes: true, attributeFilter: ['style', 'class'] });

    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      measureRef.current = null;
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [passthrough, resolveViewportRect]);

  useLayoutEffect(() => {
    measureRef.current?.();
  }, [markers]);

  const projectedMarkers = useMemo(() => {
    const validMarkers: SceneMarker[] = [];
    const useLocalProjection = passthrough && Boolean(resolveViewportRect) && slotMetrics.viewport !== null && slotMetrics.slot !== null;
    for (const marker of markers) {
      if (useLocalProjection) {
        const mapped = mapGlobalMarkerToLocalSlot(marker, slotMetrics.viewport, slotMetrics.slot);
        if (mapped) validMarkers.push(mapped);
      } else if (Number.isFinite(marker.x) && Number.isFinite(marker.y) && marker.x >= 0 && marker.x <= 100 && marker.y >= 0 && marker.y <= 100) {
        validMarkers.push(marker);
      }
    }
    return validMarkers;
  }, [markers, passthrough, resolveViewportRect, slotMetrics.viewport, slotMetrics.slot]);

  return <GlassPanel title={title} className={`td-spatial-panel${passthrough ? ' is-host-passthrough' : ''}`}>
    <div ref={viewportSlotRef} className={`td-spatial-viewport${passthrough ? ' is-host-passthrough' : ''}`}>
      {scene ?? (passthrough ? <div className="td-scene-passthrough-slot" data-testid="twin-scene-passthrough-slot" /> : <div className="td-spatial-empty">尚未提供三维场景</div>)}
      <div className="td-spatial-markers">{projectedMarkers.map(marker => <button key={marker.id} type="button" className="td-spatial-marker" data-alarm={marker.alarm ? 'true' : undefined} style={{ left: `${marker.x}%`, top: `${marker.y}%` }} aria-label={`${marker.alarm ? '告警，' : ''}选择设备 ${marker.name}${typeof marker.displayValue === 'string' || typeof marker.displayValue === 'number' ? `，${marker.displayValue}` : ''}`} aria-pressed={selectedId === marker.id} disabled={!onSelectDevice} onClick={() => onSelectDevice?.(marker)}><span aria-hidden="true">{marker.alarm ? '!' : '●'}</span><span>{marker.name}{marker.displayValue != null ? <> · {marker.displayValue}</> : null}</span></button>)}</div>
    </div>
    {controls ? <div className="td-spatial-controls">{controls}</div> : null}
    {layers.length ? <SpatialLayerControl layers={layers} onChange={onLayerChange} /> : null}
  </GlassPanel>;
}
export function SpatialLayerControl({ layers, onChange }: { layers: readonly SpatialLayer[]; onChange?: (id: string, visible: boolean) => void }) {
  return <fieldset className="td-spatial-layers"><legend>图层</legend>{layers.length ? layers.map(layer => <label key={layer.id}><input type="checkbox" checked={layer.visible} disabled={layer.disabled || !onChange} onChange={event => onChange?.(layer.id, event.target.checked)} />{layer.label}</label>) : <span>暂无图层</span>}</fieldset>;
}
export function DevicePropertyCard({ device, onClose }: { device?: SpatialDevice | null; onClose?: () => void }) {
  return <GlassPanel title="设备属性" extra={onClose ? <button type="button" className="td-spatial-button" onClick={onClose}>关闭</button> : null}>
    {device ? <div className="td-spatial-device"><strong>{device.name}</strong>{device.status ? <span>{device.status}</span> : null}{device.properties?.length ? <dl>{device.properties.map((property, index) => <div key={`${property.label}-${index}`}><dt>{property.label}</dt><dd>{property.value ?? '—'}</dd></div>)}</dl> : <p>暂无设备属性</p>}</div> : <div className="td-spatial-empty">请选择设备</div>}
  </GlassPanel>;
}

export interface PatrolTimelineProps {
  start: number;
  end: number;
  value: number;
  onChange?: (timestamp: number) => void;
  playing?: boolean;
  onPlayingChange?: (playing: boolean) => void;
  formatTime?: (timestamp: number) => string;
}
/** 时间轴只发出意图，不假定巡检引擎支持定位或历史回放。时间单位为毫秒。 */
export function PatrolTimeline({ start, end, value, onChange, playing = false, onPlayingChange, formatTime = time => new Date(time).toLocaleString('zh-CN') }: PatrolTimelineProps) {
  const valid = Number.isFinite(start) && Number.isFinite(end) && end > start && Number.isFinite(value);
  const current = valid ? Math.max(start, Math.min(end, value)) : 0;
  return <div className="td-spatial-timeline" role="group" aria-label="巡检时间控制">
    <button type="button" className="td-spatial-button" disabled={!valid || !onPlayingChange} onClick={() => onPlayingChange?.(!playing)}>{playing ? '暂停' : '播放'}</button>
    <input aria-label="巡检时间" type="range" min={valid ? start : 0} max={valid ? end : 1} step="1" value={current} disabled={!valid || !onChange} onChange={event => onChange?.(Number(event.target.value))} />
    <output>{valid ? formatTime(current) : '暂无有效巡检时间'}</output>
  </div>;
}

export type GeoPosition = readonly [number, number, ...number[]];
export type GeoGeometry =
  | { type: 'Point'; coordinates: GeoPosition }
  | { type: 'MultiPoint' | 'LineString'; coordinates: readonly GeoPosition[] }
  | { type: 'MultiLineString' | 'Polygon'; coordinates: readonly (readonly GeoPosition[])[] }
  | { type: 'MultiPolygon'; coordinates: readonly (readonly (readonly GeoPosition[])[])[] }
  | { type: 'GeometryCollection'; geometries: readonly GeoGeometry[] };
export interface GeoFeature { type: 'Feature'; id?: string | number; geometry: GeoGeometry | null; properties?: Record<string, unknown> | null }
export interface GeoFeatureCollection { type: 'FeatureCollection'; features: readonly GeoFeature[] }
export type GeoProjection = (position: GeoPosition) => readonly [number, number] | null;
export interface MapPoint { id: string; name: string; position: GeoPosition; value?: number }
export interface MapTrack { id: string; name: string; positions: readonly GeoPosition[] }
export interface MapHeatPoint { id: string; position: GeoPosition; value: number; radius?: number }
export interface SpatialMapProps {
  title?: string;
  geojson?: GeoFeatureCollection;
  /** 投影返回 SVG viewBox 坐标，返回 null 表示该点不可投影。 */
  project?: GeoProjection;
  viewBox?: readonly [number, number, number, number];
  points?: readonly MapPoint[];
  tracks?: readonly MapTrack[];
  heat?: readonly MapHeatPoint[];
  selectedId?: string | null;
  onSelectPoint?: (point: MapPoint) => void;
  onSelectFeature?: (feature: GeoFeature) => void;
  /** 区域色值由调用方依据真实数据计算。 */
  featureColor?: (feature: GeoFeature) => string | undefined;
  /** 投影坐标中的聚合半径；设置后选中聚合组将返回其原始点位。 */
  clusterRadius?: number;
  onSelectCluster?: (points: readonly MapPoint[]) => void;
}
function projected(position: GeoPosition, project: GeoProjection): readonly [number, number] | null {
  if (!Number.isFinite(position[0]) || !Number.isFinite(position[1])) return null;
  const p = project(position);
  return p && Number.isFinite(p[0]) && Number.isFinite(p[1]) ? p : null;
}
function linePath(points: readonly GeoPosition[], project: GeoProjection, closed = false): string {
  let active = false;
  let result = '';
  for (const point of points) {
    const p = projected(point, project);
    if (!p) { if (closed) return ''; active = false; continue; }
    result += `${active ? 'L' : 'M'}${p[0]},${p[1]} `;
    active = true;
  }
  return result + (closed && active ? 'Z' : '');
}
function polygonPath(rings: readonly (readonly GeoPosition[])[], project: GeoProjection): string {
  const paths = rings.map(ring => linePath(ring, project, true));
  // 内环不可投影时也跳过整个多边形，避免填充本应留空的区域。
  return paths.length && paths.every(Boolean) ? paths.join(' ') : '';
}
function geometryPath(geometry: GeoGeometry, project: GeoProjection): string {
  switch (geometry.type) {
    case 'Point': { const p = projected(geometry.coordinates, project); return p ? `M${p[0]},${p[1]} h0.01` : ''; }
    case 'MultiPoint': return geometry.coordinates.map(p => geometryPath({ type: 'Point', coordinates: p }, project)).join(' ');
    case 'LineString': return linePath(geometry.coordinates, project);
    case 'MultiLineString': return geometry.coordinates.map(line => linePath(line, project)).join(' ');
    case 'Polygon': return polygonPath(geometry.coordinates, project);
    case 'MultiPolygon': return geometry.coordinates.map(polygon => polygonPath(polygon, project)).join(' ');
    case 'GeometryCollection': return geometry.geometries.map(item => geometryPath(item, project)).join(' ');
  }
}
export function SpatialMap({ title = '二维地图', geojson, project, viewBox = [0, 0, 600, 360], points = [], tracks = [], heat = [], selectedId, onSelectPoint, onSelectFeature, featureColor, clusterRadius, onSelectCluster }: SpatialMapProps) {
  const [dataOpen, setDataOpen] = useState(false);
  const clusters = useMemo(() => {
    const result: Array<{ x: number; y: number; points: MapPoint[] }> = [];
    if (!project) return result;
    const radius = Number.isFinite(clusterRadius) && clusterRadius! > 0 ? clusterRadius! : 0;
    for (const point of points) {
      const p = projected(point.position, project);
      if (!p) continue;
      const group = radius ? result.find(item => Math.hypot(item.x - p[0], item.y - p[1]) <= radius) : undefined;
      if (group) { group.points.push(point); group.x += (p[0] - group.x) / group.points.length; group.y += (p[1] - group.y) / group.points.length; }
      else result.push({ x: p[0], y: p[1], points: [point] });
    }
    return result;
  }, [points, project, clusterRadius]);
  const regionPaths = useMemo(() => {
    if (!project || !geojson?.features.length) return [];
    return geojson.features.map((feature, index) => ({
      feature,
      index,
      d: feature.geometry ? geometryPath(feature.geometry, project) : ''
    }));
  }, [geojson, project]);
  const trackPaths = useMemo(() => {
    if (!project || !tracks.length) return [];
    return tracks.map(track => ({ track, d: linePath(track.positions, project) }));
  }, [tracks, project]);
  const maxHeat = useMemo(() => Math.max(0, ...heat.map(item => Number.isFinite(item.value) ? item.value : 0)), [heat]);
  const heatItems = useMemo(() => {
    if (!project || maxHeat <= 0 || !heat.length) return [];
    return heat.flatMap(item => {
      const p = projected(item.position, project);
      return p && Number.isFinite(item.value) && item.value > 0
        ? [{ id: item.id, x: p[0], y: p[1], r: Number.isFinite(item.radius) && item.radius! > 0 ? item.radius : 18, value: item.value, opacity: Math.min(.65, .1 + item.value / maxHeat * .55) }]
        : [];
    });
  }, [heat, project, maxHeat]);
  const hasData = !!(geojson?.features.length || points.length || tracks.length || heat.length);
  return <GlassPanel title={title} className="td-spatial-panel">
    {!project ? <div className="td-spatial-empty">请提供地图投影函数</div> : !hasData ? <div className="td-spatial-empty">暂无地图数据</div> : <>
      <svg className="td-spatial-map" viewBox={viewBox.join(' ')} role="group" aria-label={`${title}，地图点位可通过键盘选择`}>
        {regionPaths.map(({ feature, index, d }) => feature.geometry ? <path key={feature.id ?? index} className="td-spatial-region" style={{ fill: featureColor?.(feature) }} d={d} fillRule="evenodd" tabIndex={onSelectFeature ? 0 : undefined} role={onSelectFeature ? 'button' : undefined} aria-label={onSelectFeature ? String(feature.properties?.name ?? `区域 ${index + 1}`) : undefined} onClick={() => onSelectFeature?.(feature)} onKeyDown={event => { if (onSelectFeature && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); onSelectFeature(feature); } }} /> : null)}
        {heatItems.map(item => <circle key={item.id} className="td-spatial-heat" cx={item.x} cy={item.y} r={item.r} opacity={item.opacity}><title>热度：{item.value}</title></circle>)}
        {trackPaths.map(({ track, d }) => <path key={track.id} className="td-spatial-track" d={d}><title>{track.name}</title></path>)}
        {clusters.map(group => { const point = group.points[0]; const multiple = group.points.length > 1; const interactive = multiple ? !!onSelectCluster : !!onSelectPoint; const select = () => { if (multiple) onSelectCluster?.(group.points); else onSelectPoint?.(point); }; return <g key={point.id} className="td-spatial-map-point" role={interactive ? 'button' : 'img'} tabIndex={interactive ? 0 : undefined} aria-label={multiple ? `聚合点，${group.points.length} 个设备` : `${point.name}${point.value !== undefined ? `：${point.value}` : ''}`} aria-pressed={interactive ? group.points.some(item => selectedId === item.id) : undefined} onClick={select} onKeyDown={event => { if (interactive && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); select(); } }}><circle className="td-spatial-point-target" cx={group.x} cy={group.y} r="14" /><circle className="td-spatial-point-dot" cx={group.x} cy={group.y} r={multiple ? 10 : 4} />{multiple ? <text className="td-spatial-cluster-label" x={group.x} y={group.y}>{group.points.length}</text> : null}<title>{multiple ? group.points.map(item => item.name).join('、') : point.name}</title></g>; })}
      </svg>
      <details className="td-spatial-data" onToggle={event => setDataOpen(event.currentTarget.open)}><summary>查看地图数据</summary>{dataOpen ? <ul>{points.map(point => <li key={point.id}>{point.name}：{point.position[0]}, {point.position[1]}{point.value !== undefined ? `，${point.value}` : ''}</li>)}{tracks.map(track => <li key={track.id}>{track.name}：{track.positions.length} 个轨迹点</li>)}{heat.map(item => <li key={item.id}>热度 {item.id}：{item.value}（{item.position[0]}, {item.position[1]}）</li>)}</ul> : null}</details>
    </>}
  </GlassPanel>;
}

export interface GlobeViewProps {
  title?: string;
  geojson?: GeoFeatureCollection;
  points?: readonly MapPoint[];
  tracks?: readonly MapTrack[];
  onSelectPoint?: (point: MapPoint) => void;
  onSelectFeature?: (feature: GeoFeature) => void;
}
const EMPTY_POINTS: readonly MapPoint[] = [];
const EMPTY_TRACKS: readonly MapTrack[] = [];
function globePosition(position: GeoPosition, radius = 1): Vector3 | null {
  const [longitude, latitude] = position;
  if (!Number.isFinite(longitude) || !Number.isFinite(latitude) || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
  const lat = latitude * Math.PI / 180, lon = longitude * Math.PI / 180;
  return new Vector3(radius * Math.cos(lat) * Math.sin(lon), radius * Math.sin(lat), radius * Math.cos(lat) * Math.cos(lon));
}
function geometryLines(geometry: GeoGeometry): readonly (readonly GeoPosition[])[] {
  switch (geometry.type) {
    case 'LineString': return [geometry.coordinates];
    case 'MultiLineString': case 'Polygon': return geometry.coordinates;
    case 'MultiPolygon': return geometry.coordinates.flatMap(polygon => polygon);
    case 'GeometryCollection': return geometry.geometries.flatMap(geometryLines);
    default: return [];
  }
}
/** 使用传入的 WGS84 经纬度数据，不加载外部底图或 GIS 服务。 */
export function GlobeView({ title = '三维地球', geojson, points = EMPTY_POINTS, tracks = EMPTY_TRACKS, onSelectPoint, onSelectFeature }: GlobeViewProps) {
  const container = useRef<HTMLDivElement>(null);
  const callbacks = useRef({ onSelectPoint, onSelectFeature });
  callbacks.current = { onSelectPoint, onSelectFeature };
  const dataRef = useRef({ geojson, points, tracks });
  dataRef.current = { geojson, points, tracks };
  const updateOverlayRef = useRef<(() => void) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dataOpen, setDataOpen] = useState(false);

  useEffect(() => {
    const host = container.current;
    if (!host) return;
    let renderer: WebGLRenderer;
    try { renderer = new WebGLRenderer({ antialias: true, alpha: true }); } catch { setError('无法初始化 WebGL 三维视图'); return; }
    setError(null);
    const scene = new Scene();
    const camera = new PerspectiveCamera(38, 1, .1, 100);
    camera.position.z = 4;
    const geometry = new SphereGeometry(1, 48, 32);
    const material = new MeshPhongMaterial({ color: new Color('#256789'), shininess: 35 });
    const sphere = new Mesh(geometry, material);
    scene.add(sphere, new AmbientLight(0xffffff, 1.1));
    const light = new DirectionalLight(0xffffff, 2); light.position.set(3, 3, 5); scene.add(light);
    const wireGeometry = new WireframeGeometry(geometry);
    const wireMaterial = new LineBasicMaterial({ color: '#8edaff', transparent: true, opacity: .1 });
    scene.add(new LineSegments(wireGeometry, wireMaterial));
    const overlay = new Group(); scene.add(overlay);
    const markerGeometry = new SphereGeometry(.018, 12, 8);
    const markerMaterial = new MeshBasicMaterial({ color: '#ffcf80' });
    const borderMaterial = new LineBasicMaterial({ color: '#94e4ff' });
    const trackMaterial = new LineBasicMaterial({ color: '#ffc782' });
    let lineGeometries: BufferGeometry[] = [];
    let pickable: Array<Mesh | Line> = [];
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2)); host.appendChild(renderer.domElement);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enablePan = false; controls.minDistance = 1.4; controls.maxDistance = 10;
    const render = () => renderer.render(scene, camera);
    controls.addEventListener('change', render);
    const updateOverlay = () => {
      overlay.clear();
      lineGeometries.forEach(item => item.dispose());
      lineGeometries = [];
      pickable = [];
      const current = dataRef.current;
      const addLines = (positions: readonly GeoPosition[], lineMaterial: LineBasicMaterial, feature?: GeoFeature) => {
        let segment: Vector3[] = [];
        const flush = () => {
          if (segment.length > 1) {
            const lineGeometry = new BufferGeometry().setFromPoints(segment); lineGeometries.push(lineGeometry);
            const line = new Line(lineGeometry, lineMaterial); if (feature) { line.userData.feature = feature; pickable.push(line); } overlay.add(line);
          }
          segment = [];
        };
        for (const position of positions) {
          const p = globePosition(position, 1.005);
          if (!p) { flush(); continue; }
          const previous = segment[segment.length - 1];
          if (previous) {
            const angle = previous.angleTo(p);
            const steps = Math.ceil(angle / (Math.PI / 90));
            // 细分球面弧线，避免长边穿过球体内部。
            for (let i = 1; i < steps; i++) {
              const t = i / steps, sin = Math.sin(angle);
              if (Math.abs(sin) > 1e-6) segment.push(previous.clone().multiplyScalar(Math.sin((1 - t) * angle) / sin).addScaledVector(p, Math.sin(t * angle) / sin));
            }
          }
          segment.push(p);
        }
        flush();
      };
      current.geojson?.features.forEach(feature => { if (feature.geometry) geometryLines(feature.geometry).forEach(line => addLines(line, borderMaterial, feature)); });
      current.tracks.forEach(track => addLines(track.positions, trackMaterial));
      current.points.forEach(point => { const p = globePosition(point.position, 1.02); if (!p) return; const marker = new Mesh(markerGeometry, markerMaterial); marker.position.copy(p); marker.userData.point = point; overlay.add(marker); pickable.push(marker); });
      render();
    };
    updateOverlayRef.current = updateOverlay;
    updateOverlay();
    const resize = () => { const width = host.clientWidth, height = host.clientHeight; if (!width || !height) return; renderer.setSize(width, height); camera.aspect = width / height; camera.updateProjectionMatrix(); render(); };
    const observer = new ResizeObserver(resize); observer.observe(host); resize();
    const raycaster = new Raycaster(); raycaster.params.Line = { threshold: .025 };
    let down: { x: number; y: number } | null = null;
    const pointerDown = (event: PointerEvent) => { down = { x: event.clientX, y: event.clientY }; };
    const pointerUp = (event: PointerEvent) => {
      if (!down || Math.hypot(event.clientX - down.x, event.clientY - down.y) > 5) { down = null; return; }
      down = null;
      const rect = renderer.domElement.getBoundingClientRect(); if (!rect.width || !rect.height) return;
      raycaster.setFromCamera(new Vector2((event.clientX - rect.left) / rect.width * 2 - 1, -(event.clientY - rect.top) / rect.height * 2 + 1), camera);
      const hits = raycaster.intersectObjects([...pickable, sphere]);
      const hit = hits[0]; if (!hit || hit.object === sphere) return;
      if (hit.object.userData.point) callbacks.current.onSelectPoint?.(hit.object.userData.point as MapPoint);
      else if (hit.object.userData.feature) callbacks.current.onSelectFeature?.(hit.object.userData.feature as GeoFeature);
    };
    renderer.domElement.addEventListener('pointerdown', pointerDown); renderer.domElement.addEventListener('pointerup', pointerUp);
    return () => { updateOverlayRef.current = null; observer.disconnect(); controls.removeEventListener('change', render); controls.dispose(); renderer.domElement.removeEventListener('pointerdown', pointerDown); renderer.domElement.removeEventListener('pointerup', pointerUp); geometry.dispose(); material.dispose(); wireGeometry.dispose(); wireMaterial.dispose(); markerGeometry.dispose(); markerMaterial.dispose(); borderMaterial.dispose(); trackMaterial.dispose(); lineGeometries.forEach(item => item.dispose()); renderer.dispose(); renderer.domElement.remove(); };
  }, []);

  useEffect(() => {
    updateOverlayRef.current?.();
  }, [geojson, points, tracks]);

  const hasData = useMemo(() => !!(geojson?.features.some(feature => feature.geometry && geometryLines(feature.geometry).some(line => line.some(position => globePosition(position)))) || points.some(point => globePosition(point.position)) || tracks.some(track => track.positions.some(position => globePosition(position)))), [geojson, points, tracks]);
  return <GlassPanel title={title}><div className="td-spatial-globe" ref={container} role="img" aria-label="三维地球，可用鼠标旋转缩放；点位和区域可在下方列表选择">{error ? <div className="td-spatial-empty" role="alert">{error}</div> : null}</div><p className="td-spatial-note">{hasData ? '显示传入的经纬度边界、点位和路线；无外部底图。' : '暂无有效地理数据，请传入经纬度边界、点位或路线。'}</p>{points.length || geojson?.features.length ? <details className="td-spatial-data" onToggle={event => setDataOpen(event.currentTarget.open)}><summary>选择地球数据</summary>{dataOpen ? <ul>{points.filter(point => globePosition(point.position)).map(point => <li key={point.id}><button type="button" className="td-spatial-button" disabled={!onSelectPoint} onClick={() => onSelectPoint?.(point)}>{point.name}</button></li>)}{geojson?.features.filter(feature => feature.geometry && geometryLines(feature.geometry).length).map((feature, index) => <li key={feature.id ?? index}><button type="button" className="td-spatial-button" disabled={!onSelectFeature} onClick={() => onSelectFeature?.(feature)}>{String(feature.properties?.name ?? `区域 ${index + 1}`)}</button></li>)}</ul> : null}</details> : null}</GlassPanel>;
}
