import type { PrototypeState, FlowNode, FlowEdge, Scene, Device } from './types';

export const PROJECT_ID = 'project-north';
export const SCENE_ID = 'scene-pump';
export const nowISO = () => new Date().toISOString();
export const makeId = (prefix = 'item') => `${prefix}-${crypto.randomUUID().slice(0, 8)}`;

export function createSeed(): PrototypeState {
  const now = Date.now();
  const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  const devices: Device[] = Array.from({ length: 12 }, (_, index) => ({
    id: `device-${index + 1}`,
    projectId: index < 8 ? PROJECT_ID : index < 10 ? 'project-water' : 'project-energy',
    name: index < 8 ? `${index < 4 ? '循环泵' : '监测点'} ${String(index + 1).padStart(2, '0')}` : index < 10 ? `供水泵 ${index - 7}` : `储能单元 ${index - 9}`,
    code: `PUMP-${String(index + 1).padStart(3, '0')}`,
    type: index < 4 ? '离心泵' : index < 8 ? '温振传感器' : index < 10 ? '供水设备' : '储能设备',
    status: index === 2 ? 'warning' : index === 6 ? 'offline' : 'online',
    topic: `v1/devices/pump-${String(index + 1).padStart(3, '0')}/telemetry`,
    intervalMs: 5,
    qos: 1,
    lastSeen: ago(index === 6 ? 18 : 0),
    sourceId: index < 8 ? 'source-mqtt' : undefined,
    values: { temperature: index === 2 ? 83.4 : +(34.6 + index * 1.7).toFixed(1), vibration: index === 2 ? 5.8 : +(1.2 + index * 0.21).toFixed(2), rpm: index === 6 ? 0 : 1450 + index * 8 },
  }));
  const nodes: FlowNode[] = [
    { id: 'node-source', type: 'source', label: '泵站 MQTT 数据源', x: 35, y: 125, config: { sourceId: 'source-mqtt' } },
    { id: 'node-map', type: 'map', label: '字段标准化', x: 260, y: 125, config: { mappings: [{ from: 'temperature', to: 'temperature', type: 'number' }, { from: 'vibration', to: 'vibration', type: 'number' }, { from: 'rpm', to: 'rpm', type: 'number' }] } },
    { id: 'node-filter', type: 'filter', label: '数据质量过滤', x: 485, y: 125, config: { field: 'temperature', operator: 'gte', value: 0 } },
    { id: 'node-dataset', type: 'dataset', label: '设备状态结果集', x: 485, y: 250, config: { name: '泵站设备最新状态' } },
  ];
  const edges: FlowEdge[] = nodes.slice(1).map((node, i) => ({ id: `edge-${i}`, source: nodes[i].id, target: node.id }));
  const scene: Scene = {
    id: SCENE_ID, projectId: PROJECT_ID, name: '循环水泵房', revision: 12, updatedAt: ago(24),
    entities: [
      { id: 'entity-pump-1', name: '循环泵 A-01', assetId: 'asset-pump', position: [-3, 0, -1.5], rotation: [0, 0, 0], scale: [1, 1, 1], visible: true },
      { id: 'entity-pump-2', name: '循环泵 A-02', assetId: 'asset-pump', position: [0, 0, -1.5], rotation: [0, 0, 0], scale: [1, 1, 1], visible: true },
      { id: 'entity-pump-3', name: '循环泵 A-03', assetId: 'asset-pump', position: [3, 0, -1.5], rotation: [0, 0, 0], scale: [1, 1, 1], visible: true },
      { id: 'entity-tank-1', name: '缓冲水箱 B-01', assetId: 'asset-tank', position: [-3.5, 0, 2.2], rotation: [0, 0, 0], scale: [1, 1, 1], visible: true },
      { id: 'entity-tank-2', name: '缓冲水箱 B-02', assetId: 'asset-tank', position: [0, 0, 2.2], rotation: [0, 0, 0], scale: [1, 1, 1], visible: true },
      { id: 'entity-panel', name: '配电监测柜', assetId: 'asset-cabinet', position: [4.1, 0, 2.1], rotation: [0, 0, 0], scale: [1, 1, 1], visible: true },
    ],
    bindings: [0, 1, 2].map(i => ({ id: `binding-${i}`, entityId: `entity-pump-${i + 1}`, deviceId: `device-${i + 1}`, field: 'temperature', target: 'temperature', ttlMs: 5000 })),
  };
  const rows = devices.filter(d => d.projectId === PROJECT_ID).map(d => ({ deviceId: d.code, name: d.name, temperature: d.values.temperature, vibration: d.values.vibration, rpm: d.values.rpm, status: d.status, time: ago(0) }));
  return {
    version: 2, selectedProjectId: PROJECT_ID, selectedSceneId: SCENE_ID, role: 'admin',
    projects: [
      { id: PROJECT_ID, name: '北区智能制造园', code: 'NORTH-FACTORY', description: '从设备遥测到三维运行，串联循环水泵房与生产设施。', owner: '平台管理员', status: 'active', category: 'factory', updatedAt: ago(8), tags: ['工业园区', '设备联动'] },
      { id: 'project-water', name: '城市供水调度中心', code: 'CITY-WATER', description: '供水泵站、实时状态与故障追踪的全流程示例。', owner: '运营团队', status: 'draft', category: 'water', updatedAt: ago(72), tags: ['市政供水', '建设中'] },
      { id: 'project-energy', name: '分布式储能站', code: 'ENERGY-PARK', description: '储能设备与运行指标可视化示例。', owner: '能源团队', status: 'active', category: 'energy', updatedAt: ago(210), tags: ['能源', '运行监测'] },
    ],
    devices,
    sources: [
      { id: 'source-mqtt', projectId: PROJECT_ID, name: '泵站 MQTT 采集', protocol: 'MQTT', endpoint: 'mqtts://broker.example.invalid:8883', topic: 'v1/devices/+/telemetry', qos: 1, status: 'enabled', createdAt: ago(720), sample: { deviceId: 'PUMP-001', bootId: 'demo-boot', sequence: '105408', eventTimeUtcMs: now, temperature: 36.8, vibration: 1.7, rpm: 1480 }, mappings: [{ from: 'temperature', to: 'temperature', type: 'number' }, { from: 'vibration', to: 'vibration', type: 'number' }, { from: 'rpm', to: 'rpm', type: 'number' }] },
      { id: 'source-http', projectId: PROJECT_ID, name: '设备资产台账', protocol: 'HTTP', endpoint: 'https://api.example.invalid/devices', topic: '', qos: 1, status: 'checked', createdAt: ago(300), sample: { deviceId: 'PUMP-001', name: '循环泵 A-01', location: '北区泵房', model: 'CP-180' }, mappings: [{ from: 'deviceId', to: 'deviceId', type: 'string' }, { from: 'name', to: 'name', type: 'string' }] },
    ],
    flows: [{ id: 'flow-pump', projectId: PROJECT_ID, name: '泵站遥测标准化', description: '接收原始设备消息，完成字段映射、质量过滤并输出结果集。', status: 'published', version: 2, nodes, edges, lastRunAt: ago(3), schedule: { enabled: true, intervalSeconds: 60 }, versions: [
      { version: 1, at: ago(1440), note: '初始采集与结果集流程', nodes: structuredClone(nodes), edges: structuredClone(edges) },
      { version: 2, at: ago(180), note: '补充振动字段与质量过滤', nodes: structuredClone(nodes), edges: structuredClone(edges) },
    ] }],
    datasets: [{ id: 'dataset-pump', projectId: PROJECT_ID, name: '泵站设备最新状态', sourceFlowId: 'flow-pump', columns: ['deviceId', 'name', 'temperature', 'vibration', 'rpm', 'status', 'time'], rows, status: 'ready', version: 7, updatedAt: ago(3) }],
    assets: [
      { id: 'asset-pump', name: '工业离心泵', kind: 'model', format: 'GLB', size: '2.4 MB', color: '#4c83a8', shape: 'pump', tags: ['设备', '泵机'] },
      { id: 'asset-tank', name: '立式缓冲水箱', kind: 'model', format: 'GLB', size: '1.8 MB', color: '#86a6b8', shape: 'tank', tags: ['容器', '水箱'] },
      { id: 'asset-cabinet', name: '智能配电柜', kind: 'model', format: 'GLB', size: '860 KB', color: '#526e8b', shape: 'building', tags: ['电气', '设备'] },
      { id: 'asset-robot', name: '六轴工业机械臂', kind: 'model', format: 'GLB', size: '3.6 MB', color: '#bf8d56', shape: 'robot', tags: ['生产', '机械臂'] },
      { id: 'asset-conveyor', name: '模块化输送带', kind: 'model', format: 'GLB', size: '1.2 MB', color: '#668792', shape: 'conveyor', tags: ['生产', '输送'] },
      { id: 'asset-building', name: '标准厂房单元', kind: 'model', format: 'GLB', size: '4.8 MB', color: '#a0b3c2', shape: 'building', tags: ['建筑', '厂房'] },
    ],
    scenes: [scene,
      { id: 'scene-water', projectId: 'project-water', name: '东部供水站', revision: 1, entities: [], bindings: [], updatedAt: ago(72) },
      { id: 'scene-energy', projectId: 'project-energy', name: '储能站总览', revision: 3, entities: [{ id: 'energy-unit-1', name: '储能机组', assetId: 'asset-cabinet', position: [0, 0, 0], rotation: [0, 0, 0], scale: [1.5, 1.5, 1.5], visible: true }], bindings: [], updatedAt: ago(210) },
    ],
    publications: [{ id: 'publish-pump', projectId: PROJECT_ID, sceneId: SCENE_ID, name: '北区泵房运行视图', version: 3, revision: 12, access: 'project', status: 'published', createdAt: ago(60), description: '泵房场景与三个设备绑定的演示发布快照。', sceneSnapshot: structuredClone(scene) }],
    history: Array.from({ length: 36 }, (_, i) => ({ id: `history-${i}`, projectId: PROJECT_ID, deviceId: 'device-3', time: now - (35 - i) * 20_000, temperature: +(43 + i * 0.9 + Math.sin(i / 3) * 4).toFixed(1), vibration: +(1.8 + Math.sin(i / 4) * 0.6 + i * 0.08).toFixed(2), rpm: 1470 + Math.round(Math.sin(i / 3) * 40), event: i === 19 || i === 20 ? 'gap' : i > 28 ? 'warning' : 'sample', message: i === 19 || i === 20 ? '演示连接中断：该区间无确认采集记录' : i > 28 ? '演示温度超过预警阈值' : '演示遥测采样', quality: i === 19 || i === 20 ? 'gap' : 'simulated' })),
    alerts: [
      { id: 'alert-temp', projectId: PROJECT_ID, deviceId: 'device-3', severity: 'critical', title: '循环泵 03 温度偏高', description: '示例温度 83.4°C，超过示例阈值 80°C；请检查设备状态与关联流程。', time: ago(3), status: 'open', owner: '运营值班组', notes: [] },
      { id: 'alert-offline', projectId: PROJECT_ID, deviceId: 'device-7', severity: 'warning', title: '监测点 07 遥测中断', description: '18 分钟未更新的演示设备，最新态应标为过期，不应继续作为实时事实展示。', time: ago(18), status: 'open', owner: '设备维护组', notes: [] },
      { id: 'alert-quality', projectId: PROJECT_ID, deviceId: 'device-2', severity: 'warning', title: '字段类型校验异常', description: '演示消息中 vibration 字段出现字符串，已在流程中模拟隔离。', time: ago(84), status: 'resolved', owner: '平台管理员', notes: ['已调整字段映射，完成演示恢复。'] },
    ],
    logs: [
      { id: 'run-success', projectId: PROJECT_ID, flowId: 'flow-pump', flowName: '泵站遥测标准化', status: 'success', time: ago(3), durationMs: 126, inputCount: 8, outputCount: 8, message: '原型演示运行，未连接后端或执行真实采集。', steps: nodes.map((n, i) => ({ nodeId: n.id, name: n.label, status: 'success', rows: 8, durationMs: [28, 46, 20, 32][i] })) },
      { id: 'run-failed', projectId: PROJECT_ID, flowId: 'flow-pump', flowName: '泵站遥测标准化', status: 'failed', time: ago(84), durationMs: 72, inputCount: 8, outputCount: 0, message: '演示异常：vibration 字段无法转换为 number。', steps: nodes.slice(0, 2).map((n, i) => ({ nodeId: n.id, name: n.label, status: i === 0 ? 'success' : 'failed', rows: i === 0 ? 8 : 0, durationMs: 36 })) },
    ],
    members: [
      { id: 'member-admin', name: '平台管理员', email: 'admin@example.invalid', role: 'admin', status: 'active' },
      { id: 'member-editor', name: '场景设计师', email: 'designer@example.invalid', role: 'editor', status: 'active' },
      { id: 'member-viewer', name: '运行观察员', email: 'viewer@example.invalid', role: 'viewer', status: 'active' },
    ],
    audit: [{ id: 'audit-seed', time: ago(60), actor: '平台管理员', action: '发布运行视图（演示）', target: '北区泵房运行视图 v3' }],
    settings: { theme: 'light', targetDevices: 5000, reportIntervalMs: 5, payloadBytes: 256, rawRetentionDays: 1, archiveRetentionDays: 30, displayFps: 20, qos: 1, recoveryMinutes: 30, requireTLS: true },
  };
}
