import { z } from 'zod';

export const WAREHOUSE_CATEGORIES = [
  'rack-storage',
  'conveyor-sorter',
  'robot-agv',
  'sensor-gate',
  'cargo-unit',
  'facility-infra'
] as const;

export type WarehouseCategory = (typeof WAREHOUSE_CATEGORIES)[number];

export const WAREHOUSE_CATEGORY_LABELS: Record<WarehouseCategory, string> = {
  'rack-storage': '立体货架存储',
  'conveyor-sorter': '输送与分拣设备',
  'robot-agv': '机器人 / AGV 运载',
  'sensor-gate': '传感识别门禁',
  'cargo-unit': '货物单元 / SKU',
  'facility-infra': '园区与机房设施'
};

export const FACILITY_INFRA_SUBTYPES = ['building', 'tank', 'chimney', 'server-rack'] as const;

export type FacilityInfraSubType = (typeof FACILITY_INFRA_SUBTYPES)[number];

export const FACILITY_INFRA_SUBTYPE_LABELS: Record<FacilityInfraSubType, string> = {
  building: '工业厂房建筑',
  tank: '工业储罐',
  chimney: '排风 / 工业烟囱',
  'server-rack': '服务器机柜'
};

const finite = z.number().finite();
const shortCode = z.string().min(1).max(64).refine((s) => s.trim().length > 0, '编码不能为空');
const shortLabel = z.string().min(1).max(120).refine((s) => s.trim().length > 0, '标签不能为空');

export const RackStorageProfileSchema = z.object({
  category: z.literal('rack-storage'),
  code: shortCode,
  rows: z.number().int().min(1).max(200),
  bays: z.number().int().min(1).max(200),
  levels: z.number().int().min(1).max(32),
  maxLoadKg: finite.min(0).max(1_000_000),
  occupancyPct: finite.min(0).max(100),
  tempZone: z.enum(['ambient', 'chilled', 'frozen', 'controlled']),
  status: z.enum(['active', 'maintenance', 'full', 'offline']),
  zoneCode: shortCode.optional(),
  aisleCode: shortCode.optional()
}).strict();

export const ConveyorSorterProfileSchema = z.object({
  category: z.literal('conveyor-sorter'),
  code: shortCode.optional(),
  speedMps: finite.min(0).max(20),
  direction: z.enum(['forward', 'reverse', 'bidirectional']),
  widthMm: finite.min(100).max(10_000),
  loadPct: finite.min(0).max(100),
  status: z.enum(['running', 'idle', 'jammed', 'maintenance'])
}).strict();

export const RobotAgvProfileSchema = z.object({
  category: z.literal('robot-agv'),
  code: shortCode.optional(),
  stationCode: shortCode,
  mode: z.enum(['articulated-arm', 'amr-nav', 'agv-track', 'gantry', 'palletizer']),
  payloadKg: finite.min(0).max(50_000),
  cycleSec: finite.min(0.1).max(3600),
  status: z.enum(['running', 'idle', 'charging', 'fault', 'offline']),
  batteryPct: finite.min(0).max(100).optional(),
  maxSpeedMps: finite.min(0).max(20).optional(),
  workRadiusM: finite.min(0.1).max(100).optional()
}).strict();

export const SensorGateProfileSchema = z.object({
  category: z.literal('sensor-gate'),
  code: shortCode.optional(),
  gateType: z.enum(['barcode', 'rfid-uhf', 'vision-ocr', 'weight-dimension', 'security']),
  direction: z.enum(['inbound', 'outbound', 'bidirectional']),
  itemsPerMin: finite.min(0).max(10_000),
  alarmThreshold: finite.min(0).max(100_000),
  status: z.enum(['online', 'triggered', 'bypassed', 'offline'])
}).strict();

export const CargoUnitProfileSchema = z.object({
  category: z.literal('cargo-unit'),
  sku: shortCode,
  cargoName: shortLabel,
  weightKg: finite.min(0).max(100_000),
  quantity: z.number().int().min(1).max(1_000_000),
  storageType: z.enum(['pallet', 'carton', 'tote', 'container', 'cold-chain', 'hazmat']),
  flowStatus: z.enum(['inbound', 'stored', 'picking', 'outbound', 'hold'])
}).strict();

export const FacilityInfraProfileSchema = z.object({
  category: z.literal('facility-infra'),
  subType: z.enum(FACILITY_INFRA_SUBTYPES),
  code: shortCode.optional(),
  status: z.enum(['normal', 'warning', 'alarm', 'maintenance', 'offline']).optional(),
  zone: shortLabel.optional(),
  area: finite.min(0).max(10_000_000).optional(),
  fireRating: z.enum(['class-a', 'class-b', 'class-c', 'class-d', 'class-e']).optional(),
  targetTemp: finite.min(-80).max(100).optional(),
  medium: shortLabel.optional(),
  capacityM3: finite.min(0).max(1_000_000).optional(),
  levelPct: finite.min(0).max(100).optional(),
  pressureLimit: finite.min(0).max(100_000).optional(),
  emissionType: shortLabel.optional(),
  stackHeightM: finite.min(0).max(1000).optional(),
  temperatureC: finite.min(-100).max(1500).optional(),
  rackCode: shortCode.optional(),
  totalU: z.number().int().min(1).max(128).optional(),
  usedU: z.number().int().min(0).max(128).optional(),
  powerKw: finite.min(0).max(100_000).optional(),
  doorOpenDeg: finite.min(0).max(180).optional()
}).strict().superRefine((profile, context) => {
  if (profile.usedU !== undefined && profile.totalU !== undefined && profile.usedU > profile.totalU) {
    context.addIssue({ code: 'custom', path: ['usedU'], message: '已用机位不能超过总机位' });
  }
});

export const WarehouseProfileSchema = z.discriminatedUnion('category', [
  RackStorageProfileSchema,
  ConveyorSorterProfileSchema,
  RobotAgvProfileSchema,
  SensorGateProfileSchema,
  CargoUnitProfileSchema,
  FacilityInfraProfileSchema
]);

export type RackStorageProfile = z.infer<typeof RackStorageProfileSchema>;
export type ConveyorSorterProfile = z.infer<typeof ConveyorSorterProfileSchema>;
export type RobotAgvProfile = z.infer<typeof RobotAgvProfileSchema>;
export type SensorGateProfile = z.infer<typeof SensorGateProfileSchema>;
export type CargoUnitProfile = z.infer<typeof CargoUnitProfileSchema>;
export type FacilityInfraProfile = z.infer<typeof FacilityInfraProfileSchema>;
export type WarehouseProfile = z.infer<typeof WarehouseProfileSchema>;

export function createDefaultWarehouseProfile(
  category: WarehouseCategory,
  subType: FacilityInfraSubType = 'building'
): WarehouseProfile {
  switch (category) {
    case 'rack-storage':
      return {
        category: 'rack-storage',
        code: 'RACK-A01',
        rows: 2,
        bays: 6,
        levels: 4,
        maxLoadKg: 1200,
        occupancyPct: 58,
        tempZone: 'ambient',
        status: 'active',
        zoneCode: 'ZONE-A',
        aisleCode: 'AISLE-01'
      };
    case 'conveyor-sorter':
      return {
        category: 'conveyor-sorter',
        code: 'CONV-01',
        speedMps: 1.2,
        direction: 'forward',
        widthMm: 800,
        loadPct: 45,
        status: 'running'
      };
    case 'robot-agv':
      return {
        category: 'robot-agv',
        code: 'ARM-01',
        stationCode: 'ST-A01',
        mode: 'articulated-arm',
        payloadKg: 50,
        cycleSec: 6,
        status: 'running',
        batteryPct: 92,
        maxSpeedMps: 2.5,
        workRadiusM: 2.2
      };
    case 'sensor-gate':
      return {
        category: 'sensor-gate',
        code: 'GATE-01',
        gateType: 'barcode',
        direction: 'inbound',
        itemsPerMin: 60,
        alarmThreshold: 90,
        status: 'online'
      };
    case 'cargo-unit':
      return {
        category: 'cargo-unit',
        sku: 'SKU-STD-01',
        cargoName: '标准仓储货箱',
        weightKg: 25,
        quantity: 1,
        storageType: 'carton',
        flowStatus: 'stored'
      };
    case 'facility-infra':
      switch (subType) {
        case 'building':
          return {
            category: 'facility-infra',
            subType: 'building',
            code: 'BLDG-A',
            status: 'normal',
            zone: '主仓储区 A',
            area: 4800,
            fireRating: 'class-b',
            targetTemp: 22
          };
        case 'tank':
          return {
            category: 'facility-infra',
            subType: 'tank',
            code: 'TANK-01',
            status: 'normal',
            medium: '工业冷却水',
            capacityM3: 50,
            levelPct: 65,
            pressureLimit: 0.8
          };
        case 'chimney':
          return {
            category: 'facility-infra',
            subType: 'chimney',
            code: 'STACK-01',
            status: 'normal',
            medium: '洁净排风',
            emissionType: 'HVAC 排风',
            stackHeightM: 28,
            temperatureC: 45
          };
        case 'server-rack':
          return {
            category: 'facility-infra',
            subType: 'server-rack',
            code: 'RACK-01',
            status: 'normal',
            rackCode: 'DC-A01',
            totalU: 42,
            usedU: 24,
            powerKw: 8.5,
            doorOpenDeg: 0
          };
      }
  }
}
