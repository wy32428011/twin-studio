export type PageId = 'login' | 'overview' | 'projects' | 'assets' | 'scripts' | 'devices' | 'sources' | 'flows' | 'datasets' | 'editor' | 'screens' | 'publish' | 'live' | 'history' | 'alerts' | 'logs' | 'cleanup' | 'storage' | 'access' | 'settings';
export type Role = 'admin' | 'editor' | 'viewer';
export type Tone = 'success' | 'warning' | 'danger' | 'neutral' | 'info';
export type Vector3 = [number, number, number];

export interface Project {
  id: string;
  name: string;
  code: string;
  description: string;
  owner: string;
  status: 'active' | 'draft' | 'archived';
  category: 'factory' | 'water' | 'energy';
  updatedAt: string;
  tags: string[];
}
export interface Device {
  id: string;
  projectId: string;
  name: string;
  code: string;
  type: string;
  status: 'online' | 'offline' | 'warning';
  topic: string;
  intervalMs: number;
  qos: 0 | 1 | 2;
  lastSeen: string;
  sourceId?: string;
  values: { temperature: number; vibration: number; rpm: number };
}
export interface FieldMapping { from: string; to: string; type: 'string' | 'number' | 'boolean' }
export interface DataSource {
  id: string;
  projectId: string;
  name: string;
  protocol: 'MQTT' | 'HTTP';
  endpoint: string;
  topic: string;
  qos: 0 | 1 | 2;
  status: 'draft' | 'checked' | 'enabled' | 'disabled';
  sample: Record<string, unknown>;
  mappings: FieldMapping[];
  createdAt: string;
}
export type FlowNodeType = 'source' | 'map' | 'filter' | 'dataset' | 'output';
export interface FlowNode { id: string; type: FlowNodeType; label: string; x: number; y: number; config: Record<string, unknown> }
export interface FlowEdge { id: string; source: string; target: string }
export interface FlowVersion { version: number; at: string; note: string; nodes: FlowNode[]; edges: FlowEdge[] }
export interface Flow {
  id: string;
  projectId: string;
  name: string;
  description: string;
  status: 'draft' | 'published';
  version: number;
  nodes: FlowNode[];
  edges: FlowEdge[];
  versions: FlowVersion[];
  lastRunAt: string | null;
  schedule: { enabled: boolean; intervalSeconds: number };
}
export interface Dataset {
  id: string;
  projectId: string;
  name: string;
  sourceFlowId?: string;
  columns: string[];
  rows: Record<string, unknown>[];
  status: 'ready' | 'empty';
  version: number;
  updatedAt: string;
}
export interface Asset {
  id: string;
  name: string;
  kind: 'model' | 'image' | 'environment';
  format: string;
  size: string;
  color: string;
  shape: 'pump' | 'tank' | 'conveyor' | 'robot' | 'building';
  tags: string[];
}
export interface Entity {
  id: string;
  name: string;
  assetId: string;
  position: Vector3;
  rotation: Vector3;
  scale: Vector3;
  visible: boolean;
}
export interface Binding {
  id: string;
  entityId: string;
  deviceId: string;
  field: string;
  target: 'temperature' | 'status' | 'position' | 'rotation';
  ttlMs: number;
}
export interface Scene {
  id: string;
  projectId: string;
  name: string;
  revision: number;
  entities: Entity[];
  bindings: Binding[];
  updatedAt: string;
}
export interface Publication {
  id: string;
  projectId: string;
  sceneId: string;
  name: string;
  version: number;
  revision: number;
  access: 'project' | 'private';
  status: 'published' | 'withdrawn';
  createdAt: string;
  description: string;
  sceneSnapshot: Scene;
}
export interface HistoryRecord {
  id: string;
  projectId: string;
  deviceId: string;
  time: number;
  temperature: number;
  vibration: number;
  rpm: number;
  event: 'sample' | 'warning' | 'gap';
  message: string;
  quality: 'simulated' | 'gap';
}
export interface AlertItem {
  id: string;
  projectId: string;
  deviceId: string;
  severity: 'warning' | 'critical';
  title: string;
  description: string;
  time: string;
  status: 'open' | 'acknowledged' | 'resolved';
  owner?: string;
  notes: string[];
}
export interface RunStep { nodeId: string; name: string; status: 'success' | 'failed'; rows: number; durationMs: number }
export interface RunLog {
  id: string;
  projectId: string;
  flowId: string;
  flowName: string;
  status: 'success' | 'failed';
  time: string;
  durationMs: number;
  inputCount: number;
  outputCount: number;
  message: string;
  steps: RunStep[];
}
export interface Member { id: string; name: string; email: string; role: Role; status: 'active' | 'invited' }
export interface AuditEvent { id: string; time: string; actor: string; action: string; target: string }
export interface PrototypeSettings {
  theme: 'light' | 'dark';
  targetDevices: number;
  reportIntervalMs: number;
  payloadBytes: number;
  rawRetentionDays: number;
  archiveRetentionDays: number;
  displayFps: number;
  qos: 0 | 1 | 2;
  recoveryMinutes: number;
  requireTLS: boolean;
}
export interface PrototypeState {
  version: 2;
  selectedProjectId: string;
  selectedSceneId: string;
  projects: Project[];
  devices: Device[];
  sources: DataSource[];
  flows: Flow[];
  datasets: Dataset[];
  assets: Asset[];
  scenes: Scene[];
  publications: Publication[];
  history: HistoryRecord[];
  alerts: AlertItem[];
  logs: RunLog[];
  members: Member[];
  audit: AuditEvent[];
  settings: PrototypeSettings;
  role: Role;
}
export interface SceneCanvasProps {
  scene: Scene;
  assets: Asset[];
  selectedEntityId?: string | null;
  onSelect?: (id: string | null) => void;
  onDropAsset?: (assetId: string, position: Vector3) => void;
  onTransformEnd?: (id: string, transform: Pick<Entity, 'position' | 'rotation' | 'scale'>) => void;
  transformMode?: 'translate' | 'rotate' | 'scale';
  mode?: 'editor' | 'live' | 'history' | 'thumbnail';
  playing?: boolean;
}
export interface ChartPoint { label: string; primary: number; secondary?: number }
export type Focus = { projectId?: string; sceneId?: string; deviceId?: string; sourceId?: string; flowId?: string; datasetId?: string; publicationId?: string; alertId?: string };
