import type { ProjectAsset } from './types';
import type { WarehouseCategory, WarehouseProfile } from './warehouse';

export interface BuiltinModelFile {
  path: string;
  size: number;
  sha256: string;
}

export interface BuiltinModel {
  key: string;
  revision: number;
  name: string;
  category: '工厂设备' | '仓储物流' | '工业园区' | '数据机房';
  warehouseCategory: WarehouseCategory;
  defaultWarehouseProfile: WarehouseProfile;
  description: string;
  tags: string[];
  author: string;
  license: string;
  sourceUrl: string;
  entry: string;
  files: BuiltinModelFile[];
}

const factoryRoot = 'https://github.com/sakkaku-dev/godot-prototyping/tree/aec877cb1e7b5f0ccc99daa6def82c1eddc573c6/assets/Conveyor%20Kit';
const campusRoot = 'https://github.com/AetherRadar/operation-steel-tide/tree/d6a33b932e00fb9016dea407eca3f909aeaf2dcb/assets/models/kenney_city_kit_industrial';
const factoryTexture: BuiltinModelFile = { path: 'factory/Textures/colormap.png', size: 7529, sha256: '66fd49be148f32e88f6c8cace67120250d1943a7856601158ad0ff24651db0b0' };
const factoryLicense: BuiltinModelFile = { path: 'factory/License.txt', size: 688, sha256: '3727ac60ac9848ae4c280c4ca06d93b578d793118f41f0814ce72edc4a6d01d7' };
const campusTexture: BuiltinModelFile = { path: 'campus/Textures/colormap.png', size: 11107, sha256: '4a912ef8e95fbec4ac0cacc295b9221a4b66c482d4f90bec4e2277689c21a623' };
const campusLicense: BuiltinModelFile = { path: 'campus/License.txt', size: 678, sha256: 'd59e6c7db13571aa721173febcdf4777f6f9d2e23a5f7e774237059fb977114c' };

export const BUILTIN_MODEL_LICENSE_URL = 'https://creativecommons.org/publicdomain/zero/1.0/';
export const BUILTIN_MODEL_DRAG_TYPE = 'application/x-twin-studio-builtin-model';
export const BUILTIN_MODEL_CATEGORIES = ['工厂设备', '仓储物流', '工业园区', '数据机房'] as const;

export const BUILTIN_MODELS: readonly BuiltinModel[] = [
  {
    key: 'industrial-robot', revision: 1, name: '工业机械臂', category: '工厂设备',
    warehouseCategory: 'robot-agv',
    defaultWarehouseProfile: {
      category: 'robot-agv',
      code: 'ARM-01',
      stationCode: 'ST-A01',
      mode: 'articulated-arm',
      payloadKg: 50,
      cycleSec: 6,
      status: 'running',
      batteryPct: 100,
      maxSpeedMps: 2.5,
      workRadiusM: 2.2
    },
    description: '用于装配、分拣工位的低多边形机械臂，静态模型。', tags: ['机器人', '机械手', 'robot', 'arm'],
    author: 'Kenney', license: 'CC0-1.0', sourceUrl: factoryRoot, entry: 'factory/robot-arm-a.glb',
    files: [{ path: 'factory/robot-arm-a.glb', size: 50632, sha256: '0e99c260b67e9a7b406dfa5d11985b61e7d81aa0c8167724291665cc0e97fccb' }, factoryTexture, factoryLicense]
  },
  {
    key: 'belt-conveyor', revision: 1, name: '直线输送带', category: '工厂设备',
    warehouseCategory: 'conveyor-sorter',
    defaultWarehouseProfile: {
      category: 'conveyor-sorter',
      code: 'CONV-01',
      speedMps: 1.2,
      direction: 'forward',
      widthMm: 800,
      loadPct: 45,
      status: 'running'
    },
    description: '可复制排列的直线输送模块，适合生产线和仓储传送。', tags: ['流水线', '传送带', 'conveyor'],
    author: 'Kenney', license: 'CC0-1.0', sourceUrl: factoryRoot, entry: 'factory/conveyor.glb',
    files: [{ path: 'factory/conveyor.glb', size: 8956, sha256: 'd54f7d624377d34a5b0b15a47838b46dfdc89771eb30abe0a3fc7e3b6b46a7b0' }, factoryTexture, factoryLicense]
  },
  {
    key: 'cargo-scanner', revision: 1, name: '货物扫描门', category: '仓储物流',
    warehouseCategory: 'sensor-gate',
    defaultWarehouseProfile: {
      category: 'sensor-gate',
      code: 'GATE-01',
      gateType: 'barcode',
      direction: 'inbound',
      itemsPerMin: 60,
      alarmThreshold: 90,
      status: 'online'
    },
    description: '用于输送线出入库扫描工位的门式设备。', tags: ['安检', '检测', '仓库', 'scanner'],
    author: 'Kenney', license: 'CC0-1.0', sourceUrl: factoryRoot, entry: 'factory/scanner-high.glb',
    files: [{ path: 'factory/scanner-high.glb', size: 10144, sha256: '88e2ebf8da71da2ecdedffa199ff026da09a97b25c36812c233ce82564253439' }, factoryTexture, factoryLicense]
  },
  {
    key: 'cargo-box', revision: 1, name: '仓储货箱', category: '仓储物流',
    warehouseCategory: 'cargo-unit',
    defaultWarehouseProfile: {
      category: 'cargo-unit',
      sku: 'SKU-STD-01',
      cargoName: '标准仓储货箱',
      weightKg: 25,
      quantity: 1,
      storageType: 'carton',
      flowStatus: 'stored'
    },
    description: '可复制、阵列或作为模型生成器模板的货物箱。', tags: ['货物', '箱子', '仓库', 'box', 'cargo'],
    author: 'Kenney', license: 'CC0-1.0', sourceUrl: factoryRoot, entry: 'factory/box-large.glb',
    files: [{ path: 'factory/box-large.glb', size: 4032, sha256: 'c13f24db98bdb69e44f520ee22656ff746a33ece4011d0c55be7088f55a533c8' }, factoryTexture, factoryLicense]
  },
  {
    key: 'industrial-building-a', revision: 1, name: '工业厂房 A', category: '工业园区',
    warehouseCategory: 'facility-infra',
    defaultWarehouseProfile: {
      category: 'facility-infra',
      subType: 'building',
      code: 'BLDG-A',
      status: 'normal',
      zone: '主力仓储库房 A',
      area: 4800,
      fireRating: 'class-b',
      targetTemp: 22
    },
    description: '用于工业园区场景搭建的独立低多边形建筑。', tags: ['工厂', '建筑', '厂区', 'building', 'factory'],
    author: 'Kenney', license: 'CC0-1.0', sourceUrl: campusRoot, entry: 'campus/building-a.glb',
    files: [{ path: 'campus/building-a.glb', size: 176884, sha256: '62b0b9ffbcea8dd914a899cacd10b54629bf7013db7bd221f2708c7ba8b054ea' }, campusTexture, campusLicense]
  },
  {
    key: 'industrial-building-d', revision: 1, name: '工业厂房 B', category: '工业园区',
    warehouseCategory: 'facility-infra',
    defaultWarehouseProfile: {
      category: 'facility-infra',
      subType: 'building',
      code: 'BLDG-D',
      status: 'normal',
      zone: '分拣作业库房 B',
      area: 3200,
      fireRating: 'class-b',
      targetTemp: 20
    },
    description: '用于组合厂区建筑群的另一种独立工业建筑。', tags: ['工厂', '建筑', '厂区', 'building', 'factory'],
    author: 'Kenney', license: 'CC0-1.0', sourceUrl: campusRoot, entry: 'campus/building-d.glb',
    files: [{ path: 'campus/building-d.glb', size: 100336, sha256: '32874b4da6aac35ae04f1f033a99c9f0533268919486471654847601692b12d1' }, campusTexture, campusLicense]
  },
  {
    key: 'storage-tank', revision: 1, name: '工业储罐', category: '工业园区',
    warehouseCategory: 'facility-infra',
    defaultWarehouseProfile: {
      category: 'facility-infra',
      subType: 'tank',
      code: 'TANK-01',
      status: 'normal',
      medium: '工业冷却水',
      capacityM3: 50,
      levelPct: 65,
      pressureLimit: 0.8
    },
    description: '园区设施和工业设备区域的卧式储罐。', tags: ['容器', '罐体', 'tank', 'storage'],
    author: 'Kenney', license: 'CC0-1.0', sourceUrl: campusRoot, entry: 'campus/detail-tank.glb',
    files: [{ path: 'campus/detail-tank.glb', size: 23456, sha256: 'b1edc2953c590c16f1d8280dfeb9073af6c710ac3d587f3dba144f69363d799b' }, campusTexture, campusLicense]
  },
  {
    key: 'industrial-chimney', revision: 1, name: '工业烟囱', category: '工业园区',
    warehouseCategory: 'facility-infra',
    defaultWarehouseProfile: {
      category: 'facility-infra',
      subType: 'chimney',
      code: 'STACK-01',
      status: 'normal',
      medium: '洁净排风',
      emissionType: 'HVAC 排风',
      stackHeightM: 28,
      temperatureC: 45
    },
    description: '用于厂区轮廓和能源设施场景的高烟囱。', tags: ['排气', '能源', 'chimney'],
    author: 'Kenney', license: 'CC0-1.0', sourceUrl: campusRoot, entry: 'campus/chimney-large.glb',
    files: [{ path: 'campus/chimney-large.glb', size: 21408, sha256: 'c9929b82a913d0372ee8849440ee9ecd79a9609aac46fb091074fdeafb731126' }, campusTexture, campusLicense]
  },
  {
    key: 'server-rack', revision: 1, name: '42U 服务器机柜', category: '数据机房',
    warehouseCategory: 'facility-infra',
    defaultWarehouseProfile: {
      category: 'facility-infra',
      subType: 'server-rack',
      code: 'RACK-01',
      status: 'normal',
      rackCode: 'DC-A01',
      totalU: 42,
      usedU: 24,
      powerKw: 8.5,
      doorOpenDeg: 0
    },
    description: '含服务器、交换机、门板与内嵌 PBR 贴图的轻量机柜。', tags: ['机房', '数据中心', '服务器', 'rack', 'server'],
    author: 'Grab3D', license: 'CC0-1.0', sourceUrl: 'https://grab3d.com/models/electronics/server-rack/', entry: 'datacenter/server-rack-light.glb',
    files: [
      { path: 'datacenter/server-rack-light.glb', size: 977100, sha256: '246602b854778930ea71fd612e91de6b71b809f8d31de9d261c44a94223c2139' },
      { path: 'datacenter/LICENSE.txt', size: 760, sha256: '01908a56d6cada52704b20c5094c2aa16c9d8be6f124349c986764067abfd921' }
    ]
  }
];

export function findBuiltinModel(key: string): BuiltinModel | undefined {
  return BUILTIN_MODELS.find((model) => model.key === key);
}

export function builtinPackagePath(file: string): string {
  return file.slice(file.indexOf('/') + 1);
}

export function matchesBuiltinModel(asset: ProjectAsset, model: BuiltinModel): boolean {
  const prefix = `assets/packages/${asset.assetId}/`;
  return asset.kind === 'model' && asset.sourceUnit === 'm' && asset.metadata.builtinKey === model.key && asset.metadata.builtinRevision === model.revision &&
    asset.entry === `${prefix}${builtinPackagePath(model.entry)}` && asset.files.length === model.files.length &&
    model.files.every((expected) => asset.files.some((file) => file.path === `${prefix}${builtinPackagePath(expected.path)}` && file.sha256 === expected.sha256 && file.size === expected.size));
}

export function builtinModelForAsset(asset: ProjectAsset): BuiltinModel | undefined {
  const model = typeof asset.metadata.builtinKey === 'string' ? findBuiltinModel(asset.metadata.builtinKey) : undefined;
  return model && matchesBuiltinModel(asset, model) ? model : undefined;
}

export function builtinThumbnailUrl(model: BuiltinModel): string {
  return `./default-model-thumbnails/${model.key}.png`;
}
