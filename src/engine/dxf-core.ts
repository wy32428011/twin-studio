import { config, denormalise, parseString, toPolylines } from '@linkiez/dxf-renew';
import type { Entity, InsertEntity } from '@linkiez/dxf-renew';
import type { DxfData, DxfLayerData } from './DxfReference';

const maxEntities = 50000;
const maxSegments = 1000000;
const unsafeName = /^(?:__proto__|prototype|constructor)$/i;

function decode(bytes: ArrayBuffer): string {
  const sample = new TextDecoder('windows-1252').decode(bytes.slice(0, Math.min(bytes.byteLength, 4 * 1024 * 1024)));
  const code = /(?:^|[\r\n])\s*9\s*[\r\n]+\s*\$DWGCODEPAGE\s*[\r\n]+\s*3\s*[\r\n]+\s*([^\r\n]+)/i.exec(sample)?.[1].trim().toUpperCase();
  const encodings: Record<string, string> = {
    'UTF-8': 'utf-8', 'ANSI_65001': 'utf-8', 'ANSI_936': 'gbk', 'ANSI_950': 'big5',
    'ANSI_932': 'shift_jis', 'ANSI_949': 'euc-kr', 'ANSI_1252': 'windows-1252'
  };
  if (code && !Object.hasOwn(encodings, code)) throw new Error(`不支持 DXF 声明的字符编码 ${code}，请先转换为 UTF-8。`);
  try { return new TextDecoder(code ? encodings[code] : 'utf-8', { fatal: true }).decode(bytes); }
  catch { throw new Error('DXF 文本编码无效或未声明，请转换为 UTF-8 后重试。'); }
}

function checkName(name: string): string {
  if (!name || name.length > 300 || unsafeName.test(name) || /[\u0000-\u001f]/.test(name)) throw new Error('DXF 图层或块名称无效。');
  return name;
}

function checkExpansion(entities: Entity[], blocks: Map<string, Entity[]>, stack: Set<string>, depth: number): number {
  if (depth > 16) throw new Error('DXF 块嵌套过深。');
  let total = 0;
  for (const entity of entities) {
    if (entity.type !== 'INSERT') total += 1;
    else {
      if (!('block' in entity) || typeof entity.block !== 'string') throw new Error('DXF 块引用无效。');
      const insert = entity as InsertEntity;
      const name = checkName(insert.block);
      const children = blocks.get(name);
      if (!children) throw new Error(`DXF 引用了不存在的块：${name}`);
      const insertionLayer = entity.layer || '0';
      if (children.some((child) => child.layer && child.layer !== '0' && child.layer !== insertionLayer)) {
        throw new Error(`DXF 块 ${name} 包含不同于插入图层的子图层，当前解析器无法准确保留其归属。`);
      }
      if (stack.has(name)) throw new Error(`DXF 块存在循环引用：${name}`);
      const rows = insert.rowCount ?? 1;
      const columns = insert.columnCount ?? 1;
      if (!Number.isSafeInteger(rows) || !Number.isSafeInteger(columns) || rows < 1 || columns < 1 || rows * columns > maxEntities) {
        throw new Error('DXF 块阵列数量无效或过大。');
      }
      const next = new Set(stack);
      next.add(name);
      total += rows * columns * checkExpansion(children, blocks, next, depth + 1);
    }
    if (total > maxEntities) throw new Error(`DXF 展开后的图元超过 ${maxEntities} 个。`);
  }
  return total;
}

export function parseDxf(bytes: ArrayBuffer): DxfData {
  const warnings = new Set<string>();
  const warn = console.warn;
  const error = console.error;
  const previousVerbose = config.verbose;
  const capture = (...values: unknown[]) => {
    if (warnings.size >= 20) return;
    const text = values.map((value) => String(value)).join(' ').slice(0, 240);
    if (text.startsWith('unsupported entity for converting to polyline:')) return;
    if (text.startsWith('unsupported type in ENTITIES section:')) warnings.add(`解析器不支持的图元已跳过：${text.slice(text.indexOf(':') + 1).trim()}`);
    else if (text.startsWith('table row without name:')) warnings.add('DXF 表格中存在无法识别的记录，部分配置可能未加载。');
    else warnings.add(`DXF 解析提示：${text}`);
  };
  try {
    config.verbose = true;
    console.warn = capture;
    console.error = capture;
    const parsed = parseString(decode(bytes));
    if (parsed.entities.length > maxEntities || parsed.blocks.length > maxEntities) throw new Error('DXF 的图元或块数量过多。');
    const blocks = new Map<string, Entity[]>();
    for (const block of parsed.blocks) {
      const name = checkName(block.name);
      if (blocks.has(name)) throw new Error(`DXF 块名称重复：${name}`);
      blocks.set(name, block.entities);
    }
    checkExpansion(parsed.entities, blocks, new Set(), 0);
    const expanded = denormalise(parsed);
    const result = toPolylines(parsed);
    if (expanded.length !== result.polylines.length) throw new Error('DXF 图元与线框结果不一致。');
    const layers = new Map<string, { defaultVisible: boolean; positions: number[] }>();
    for (const [rawName, layer] of Object.entries(parsed.tables.layers)) {
      const name = checkName(rawName);
      layers.set(name, { defaultVisible: !layer.frozen && (layer.colorNumber === undefined || layer.colorNumber >= 0), positions: [] });
    }
    let segments = 0;
    const unsupported = new Set<string>();
    for (let index = 0; index < result.polylines.length; index += 1) {
      const entity = expanded[index];
      const name = checkName(entity.layer || '0');
      let layer = layers.get(name);
      if (!layer) { layer = { defaultVisible: true, positions: [] }; layers.set(name, layer); }
      const points = result.polylines[index].vertices;
      if (points.length < 2) { unsupported.add(entity.type); continue; }
      for (let point = 1; point < points.length; point += 1) {
        if (++segments > maxSegments) throw new Error(`DXF 线段超过 ${maxSegments} 条。`);
        const a = points[point - 1];
        const b = points[point];
        if (![a[0], a[1], b[0], b[1]].every((value) => Number.isFinite(value) && Math.abs(value) <= 1e30)) {
          throw new Error('DXF 包含无效或过大的坐标。');
        }
        layer.positions.push(a[0], 0, -a[1], b[0], 0, -b[1]);
      }
    }
    if (unsupported.size) warnings.add(`以下图元没有生成线框：${[...unsupported].sort().join('、')}`);
    if (!segments) throw new Error('DXF 没有可显示的二维线框；文字或不支持的图元不会被当作已显示。');
    const output: DxfLayerData[] = [...layers.entries()].map(([name, layer]) => ({ name, defaultVisible: layer.defaultVisible, positions: new Float32Array(layer.positions) }));
    output.sort((a, b) => a.name.localeCompare(b.name));
    return { layers: output, warnings: [...warnings] };
  } finally {
    config.verbose = previousVerbose;
    console.warn = warn;
    console.error = error;
  }
}
