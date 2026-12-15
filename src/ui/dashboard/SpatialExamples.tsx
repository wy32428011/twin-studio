import { useState } from 'react';
import { GlassPanel, MetricCard, TrendChart } from './components';
import { DevicePropertyCard, GlobeView, PatrolTimeline, SceneViewport, SpatialLayerControl, SpatialMap, type GeoFeatureCollection, type GeoPosition, type SpatialLayer } from './extended-spatial';
import { DashboardLinkProvider, useDashboardLink } from './linkage';
import { TwinSceneCanvas, visibleSceneMarkers } from './TwinSceneCanvas';
import { createTwinSceneLinkState } from './twinSceneBridge';

const GEO: GeoFeatureCollection = { type: 'FeatureCollection', features: [
  { type: 'Feature', id: 'west', properties: { name: '西区' }, geometry: { type: 'Polygon', coordinates: [[[100, 20], [104, 20], [104, 24], [100, 24], [100, 20]]] } },
  { type: 'Feature', id: 'east', properties: { name: '东区' }, geometry: { type: 'Polygon', coordinates: [[[104, 20], [108, 20], [108, 24], [104, 24], [104, 20]]] } },
] };
const POINTS = [
  { id: 'pump-1', name: '水泵 A', position: [102, 22] as GeoPosition, value: 36 },
  { id: 'fan-1', name: '风机 B', position: [106, 22.5] as GeoPosition, value: 51 },
];
const TRACKS = [{ id: 'path', name: '巡检路线', positions: [[101, 21], [102, 22], [106, 22.5], [107, 23]] as GeoPosition[] }];
const HEAT = [{ id: 'a', position: [102, 22] as GeoPosition, value: 36, radius: 30 }, { id: 'b', position: [106, 22.5] as GeoPosition, value: 51, radius: 42 }];
const project = (position: GeoPosition): [number, number] => [(position[0] - 99) * 60, (25 - position[1]) * 60];
const DEVICES = [
  { id: 'pump-1', name: '水泵 A', status: '运行（示例）', x: 35, y: 45, properties: [{ label: '温度', value: '36 °C' }] },
  { id: 'fan-1', name: '风机 B', status: '告警（示例）', x: 72, y: 55, properties: [{ label: '温度', value: '51 °C' }] },
];

function LinkedScene() {
  const { selection, select } = useDashboardLink();
  const [twin, setTwin] = useState(() => createTwinSceneLinkState(null));
  const activeId = selection?.entityId ?? twin.selectedDeviceId ?? 'pump-1';
  const current = twin.nodes.find(device => device.id === activeId) ?? DEVICES.find(device => device.id === activeId);
  const currentState = { ...twin, selectedDeviceId: activeId };
  return <>
    <SceneViewport
      title="场景设备选择与双向联动"
      scene={
        <TwinSceneCanvas
          state={currentState}
          onSelectNode={node => {
            setTwin(prev => ({ ...prev, selectedDeviceId: node.id }));
            select({ entityId: node.id, label: node.name, source: 'scene' });
          }}
          onSelectRegion={region => setTwin(prev => ({ ...prev, activeRegionId: region.id }))}
          onPatrolPlayingChange={playing => setTwin(prev => ({ ...prev, patrolPlaying: playing }))}
        />
      }
      markers={visibleSceneMarkers(currentState)}
      layers={currentState.layers}
      selectedId={activeId}
      onSelectDevice={item => {
        setTwin(prev => ({ ...prev, selectedDeviceId: item.id }));
        select({ entityId: item.id, label: item.name, source: 'scene' });
      }}
      onLayerChange={(layerId, visible) =>
        setTwin(prev => ({
          ...prev,
          layers: prev.layers.map(l => (l.id === layerId ? { ...l, visible } : l)),
        }))
      }
    />
    <DevicePropertyCard device={current} />
    <MetricCard title="选中设备指标" value={current ? (current.id === 'pump-1' ? 36.2 : current.id === 'fan-1' ? 51.8 : 28.4) : null} unit="°C" description="点击三维模型或空间标记实时联动切换" />
    <TrendChart title="选中设备温度趋势" data={current ? (current.id === 'pump-1' ? [31, 34, 36.2] : current.id === 'fan-1' ? [42, 46, 51.8] : [29.4, 28.9, 28.4]).map((value, i) => ({ label: `${9 + i}:00`, value })) : []} unit="°C" description="跟随三维场景选择实时变化的趋势序列" />
  </>;
}

export function SpatialExample({ id }: { id: number }) {
  const [twin, setTwin] = useState(() => createTwinSceneLinkState(null));
  const [selected, setSelected] = useState<string | null>('pump-1');
  const [layers, setLayers] = useState<SpatialLayer[]>([{ id: 'building', label: '建筑', visible: true }, { id: 'device', label: '设备', visible: true }]);
  const [time, setTime] = useState(1000);
  const [playing, setPlaying] = useState(false);
  const activeState = { ...twin, selectedDeviceId: selected };
  const device = twin.nodes.find(item => item.id === selected) ?? DEVICES.find(item => item.id === selected) ?? null;
  const embeddedScene = (
    <TwinSceneCanvas
      state={activeState}
      onSelectNode={node => setSelected(node.id)}
      onSelectRegion={region => setTwin(prev => ({ ...prev, activeRegionId: region.id }))}
      onPatrolPlayingChange={nextPlaying => setTwin(prev => ({ ...prev, patrolPlaying: nextPlaying }))}
    />
  );
  switch (id) {
    case 35:
      return (
        <SceneViewport
          scene={embeddedScene}
          markers={visibleSceneMarkers(activeState)}
          layers={activeState.layers}
          selectedId={selected}
          onSelectDevice={item => setSelected(item.id)}
          onLayerChange={(layerId, visible) =>
            setTwin(prev => ({
              ...prev,
              layers: prev.layers.map(l => (l.id === layerId ? { ...l, visible } : l)),
            }))
          }
        />
      );
    case 36: return <GlassPanel title="场景图层"><SpatialLayerControl layers={layers} onChange={(layerId, visible) => setLayers(current => current.map(layer => layer.id === layerId ? { ...layer, visible } : layer))} /></GlassPanel>;
    case 37: case 38: case 39: return <SceneViewport title={id === 37 ? '设备空间标记' : id === 38 ? '场景数据标签' : '告警标记'} scene={embeddedScene} markers={(id === 39 ? DEVICES.filter(item => item.id === 'fan-1') : DEVICES).map(item => ({ ...item, ...(id === 38 ? { displayValue: item.properties[0].value } : {}), ...(id === 39 ? { alarm: true, displayValue: '温度告警' } : {}) }))} selectedId={selected} onSelectDevice={item => setSelected(item.id)} />;
    case 40: return <><SceneViewport scene={embeddedScene} markers={visibleSceneMarkers(activeState)} selectedId={selected} onSelectDevice={item => setSelected(item.id)} /><DevicePropertyCard device={device} onClose={() => setSelected(null)} /></>;
    case 41: return <SpatialMap title="园区地图" geojson={GEO} project={project} />;
    case 42: return <SpatialMap title="地图点位" geojson={GEO} project={project} points={POINTS} selectedId={selected} onSelectPoint={point => setSelected(point.id)} clusterRadius={30} onSelectCluster={points => setSelected(points[0]?.id ?? null)} />;
    case 43: return <SpatialMap title="巡检轨迹" geojson={GEO} project={project} tracks={TRACKS} />;
    case 44: return <SpatialMap title="区域热度" geojson={GEO} project={project} heat={HEAT} featureColor={feature => feature.id === 'east' ? '#467f9f' : '#31576e'} />;
    case 45: return <GlobeView title="地理地球" geojson={GEO} points={POINTS} tracks={TRACKS} onSelectPoint={point => setSelected(point.id)} />;
    case 46: return <GlassPanel title="巡检控制"><PatrolTimeline start={0} end={10000} value={time} onChange={setTime} playing={playing} onPlayingChange={setPlaying} formatTime={value => `${Math.floor(value / 1000)} 秒`} /><p>时间轴发出控制意图，联动驱动三维场景巡检漫游路线。</p></GlassPanel>;
    case 56: return <DashboardLinkProvider><LinkedScene /></DashboardLinkProvider>;
    default: return null;
  }
}
