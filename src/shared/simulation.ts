import { z } from 'zod';
import type { Id, JsonValue, Quat, Vec3 } from './types';

const uuid = z.string().uuid();
const finite = z.number().finite();
const vec3 = z.tuple([finite, finite, finite]);
const label = z.string().min(1).max(200).refine((s) => s.trim().length > 0, '名称不能为空');
const deviceId = z.string().min(1).max(300).refine((s) => s.trim().length > 0, '设备标识不能为空');

export const AgvPathRuleSchema = z.object({
  ruleId: uuid,
  name: label,
  enabled: z.boolean(),
  kind: z.literal('agv-path'),
  entityId: uuid,
  deviceId,
  routeEntityId: uuid.optional(),
  waypoints: z.array(vec3).min(2).max(256).optional(),
  speedMps: finite.positive().max(100),
  loop: z.boolean(),
  batteryDrainPerMeter: finite.min(0).max(10).optional()
}).strict();

export const ConveyorFlowRuleSchema = z.object({
  ruleId: uuid,
  name: label,
  enabled: z.boolean(),
  kind: z.literal('conveyor-flow'),
  entityId: uuid,
  deviceId,
  generatorEntityId: uuid.optional(),
  speedMps: finite.positive().max(50),
  spawnIntervalMs: z.number().int().min(100).max(300_000),
  maxItems: z.number().int().min(1).max(200),
  direction: vec3.optional(),
  lengthMeters: finite.positive().max(1000).optional()
}).strict();

export const ScannerGateRuleSchema = z.object({
  ruleId: uuid,
  name: label,
  enabled: z.boolean(),
  kind: z.literal('scanner-gate'),
  entityId: uuid,
  deviceId,
  conveyorRuleId: uuid.optional(),
  throughputPerMin: finite.min(0).max(10_000),
  rejectRate: finite.min(0).max(1)
}).strict();

export const TankLevelRuleSchema = z.object({
  ruleId: uuid,
  name: label,
  enabled: z.boolean(),
  kind: z.literal('tank-level'),
  entityId: uuid,
  deviceId,
  initialLevelPct: finite.min(0).max(100),
  inflowPctPerSec: finite.min(-100).max(100),
  outflowPctPerSec: finite.min(-100).max(100),
  highAlarmPct: finite.min(0).max(100).optional(),
  lowAlarmPct: finite.min(0).max(100).optional()
}).strict().superRefine((rule, context) => {
  if (rule.lowAlarmPct !== undefined && rule.highAlarmPct !== undefined && rule.lowAlarmPct >= rule.highAlarmPct) {
    context.addIssue({ code: 'custom', path: ['lowAlarmPct'], message: '储罐低液位告警阈值必须低于高液位告警阈值' });
  }
});

export const RackOccupancyRuleSchema = z.object({
  ruleId: uuid,
  name: label,
  enabled: z.boolean(),
  kind: z.literal('rack-occupancy'),
  entityId: uuid,
  deviceId,
  totalSlots: z.number().int().min(1).max(10_000),
  initialOccupiedSlots: z.number().int().min(0).max(10_000),
  turnoverPerMin: finite.min(0).max(1000),
  highOccupancyAlarmPct: finite.min(0).max(100).optional()
}).strict().superRefine((rule, context) => {
  if (rule.initialOccupiedSlots > rule.totalSlots) {
    context.addIssue({ code: 'custom', path: ['initialOccupiedSlots'], message: '初始占用货位数不能超过总货位数' });
  }
});

export const ServerRackLoadRuleSchema = z.object({
  ruleId: uuid,
  name: label,
  enabled: z.boolean(),
  kind: z.literal('server-rack-load'),
  entityId: uuid,
  deviceId,
  baseCpuPct: finite.min(0).max(100),
  baseTempC: finite.min(-50).max(200),
  powerKw: finite.min(0).max(500),
  thermalAlarmC: finite.min(0).max(200).optional(),
  doorOpenOnAlarm: z.boolean().optional()
}).strict();

export const SimulationRuleSchema = z.discriminatedUnion('kind', [
  AgvPathRuleSchema,
  ConveyorFlowRuleSchema,
  ScannerGateRuleSchema,
  TankLevelRuleSchema,
  RackOccupancyRuleSchema,
  ServerRackLoadRuleSchema
]);

export const SimulationFaultTriggerSchema = z.object({
  faultId: uuid,
  name: label,
  enabled: z.boolean(),
  targetRuleId: uuid.optional(),
  targetEntityId: uuid.optional(),
  faultType: z.enum(['jam', 'overheat', 'offline', 'overload', 'sensor-drift', 'custom']),
  severity: z.enum(['warning', 'error']),
  code: z.string().min(1).max(100).refine((s) => s.trim().length > 0, '故障代码不能为空'),
  message: z.string().min(1).max(500).refine((s) => s.trim().length > 0, '故障描述不能为空'),
  autoTriggerAtSec: finite.min(0).max(86_400).optional(),
  durationSec: finite.positive().max(86_400).optional()
}).strict();

export const SimulationScenarioSchema = z.object({
  enabled: z.boolean(),
  autoStart: z.boolean().optional(),
  speed: finite.min(0.1).max(100),
  tickIntervalMs: z.number().int().min(50).max(60_000),
  autoRecord: z.boolean(),
  rules: z.array(SimulationRuleSchema).max(200),
  faults: z.array(SimulationFaultTriggerSchema).max(100)
}).strict().superRefine((scenario, context) => {
  const ruleIds = new Set<string>();
  for (const [index, rule] of scenario.rules.entries()) {
    const id = rule.ruleId.toLowerCase();
    if (ruleIds.has(id)) {
      context.addIssue({ code: 'custom', path: ['rules', index, 'ruleId'], message: '仿真规则 ID 不能重复' });
    }
    ruleIds.add(id);
  }
  const faultIds = new Set<string>();
  for (const [index, fault] of scenario.faults.entries()) {
    const id = fault.faultId.toLowerCase();
    if (faultIds.has(id)) {
      context.addIssue({ code: 'custom', path: ['faults', index, 'faultId'], message: '仿真故障触发器 ID 不能重复' });
    }
    faultIds.add(id);
    if (fault.targetRuleId && !ruleIds.has(fault.targetRuleId.toLowerCase())) {
      context.addIssue({ code: 'custom', path: ['faults', index, 'targetRuleId'], message: '仿真故障触发器引用了不存在的规则' });
    }
  }
  for (const [index, rule] of scenario.rules.entries()) {
    if (rule.kind === 'scanner-gate' && rule.conveyorRuleId && !ruleIds.has(rule.conveyorRuleId.toLowerCase())) {
      context.addIssue({ code: 'custom', path: ['rules', index, 'conveyorRuleId'], message: '扫描门规则引用了不存在的输送线规则' });
    }
  }
});

export type AgvPathRule = z.infer<typeof AgvPathRuleSchema>;
export type ConveyorFlowRule = z.infer<typeof ConveyorFlowRuleSchema>;
export type ScannerGateRule = z.infer<typeof ScannerGateRuleSchema>;
export type TankLevelRule = z.infer<typeof TankLevelRuleSchema>;
export type RackOccupancyRule = z.infer<typeof RackOccupancyRuleSchema>;
export type ServerRackLoadRule = z.infer<typeof ServerRackLoadRuleSchema>;
export type SimulationRule = z.infer<typeof SimulationRuleSchema>;
export type SimulationFaultTrigger = z.infer<typeof SimulationFaultTriggerSchema>;
export type SimulationScenario = z.infer<typeof SimulationScenarioSchema>;

export type SimulationPlaybackState = 'idle' | 'running' | 'paused' | 'error';

export interface SimulationActiveFault {
  faultId: Id;
  targetRuleId: Id | null;
  targetEntityId: Id | null;
  faultType: SimulationFaultTrigger['faultType'];
  severity: SimulationFaultTrigger['severity'];
  code: string;
  message: string;
  activatedAtSimMs: number;
}

export interface SimulationRuntimeStatus {
  projectId: Id;
  sceneId: Id;
  sessionId: Id | null;
  playback: SimulationPlaybackState;
  speed: number;
  simTimeMs: number;
  startedAtUtcMs: number | null;
  tickCount: number;
  autoRecord: boolean;
  recordingActive: boolean;
  activeFaultIds: Id[];
  activeFaults: SimulationActiveFault[];
  message?: string;
}

export interface SimulationEntityDelta {
  entityId: Id;
  deviceId: string;
  state?: JsonValue;
  position?: Vec3;
  rotationQuaternion?: Quat;
  alarm?: {
    active: boolean;
    severity: 'warning' | 'error';
    code: string;
    message?: string;
  };
}

export interface SimulationStepResult {
  status: SimulationRuntimeStatus;
  simTimeUtcMs: number;
  deltas: SimulationEntityDelta[];
}

export interface BatchImportOptions {
  defaultUnit?: 'm' | 'cm' | 'mm';
  applyUnitToAll?: boolean;
}

export function createDefaultSimulationScenario(): SimulationScenario {
  return {
    enabled: false,
    speed: 1,
    tickIntervalMs: 250,
    autoRecord: false,
    rules: [],
    faults: []
  };
}
