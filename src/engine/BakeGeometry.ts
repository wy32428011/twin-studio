import { sha256 } from '@noble/hashes/sha2';
import { BufferAttribute, BufferGeometry, InterleavedBufferAttribute, Mesh, MeshStandardMaterial, Texture } from 'three';
import type { BakeGeometryDescriptor } from '../shared/engine';

const encoder = new TextEncoder();

function geometryHash(geometry: BufferGeometry): string {
  const hash = sha256.create();
  const addText = (value: unknown): void => { hash.update(encoder.encode(`${JSON.stringify(value)}\n`)); };
  const addAttribute = (name: string, attribute: BufferAttribute | InterleavedBufferAttribute): void => {
    const interleaved = attribute instanceof InterleavedBufferAttribute;
    const array = interleaved ? attribute.data.array : attribute.array;
    addText([name, attribute.itemSize, attribute.count, attribute.normalized, array.constructor.name,
      interleaved ? attribute.data.stride : null, interleaved ? attribute.offset : null]);
    hash.update(new Uint8Array(array.buffer, array.byteOffset, array.byteLength));
  };
  addText([geometry.drawRange.start, Number.isFinite(geometry.drawRange.count) ? geometry.drawRange.count : null, geometry.groups]);
  if (geometry.index) addAttribute('index', geometry.index);
  for (const name of Object.keys(geometry.attributes).sort()) addAttribute(name, geometry.attributes[name]);
  return [...hash.digest()].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function inspectGeometry(mesh: Mesh, maxExpandedBytes: number): { cornerCount: number; uvChannel: 1 | 2 | 3; expandedBytes: number; needsFlatNormals: boolean } {
  const flags = mesh as Mesh & { isInstancedMesh?: boolean; isSkinnedMesh?: boolean };
  const geometry = mesh.geometry;
  if (flags.isInstancedMesh || flags.isSkinnedMesh || Object.values(geometry.morphAttributes).some((attributes) => attributes.length)) {
    throw new Error('实例化、蒙皮或形变网格尚不能用于静态烘焙。');
  }
  const position = geometry.getAttribute('position');
  const cornerCount = geometry.index?.count ?? position?.count;
  if (!position || position.itemSize !== 3 || cornerCount === undefined || !Number.isSafeInteger(cornerCount) || cornerCount <= 0 || cornerCount % 3 !== 0 || cornerCount > 0xffffffff) {
    throw new Error('烘焙网格缺少有效的三角形位置数据。');
  }
  if (!Number.isSafeInteger(maxExpandedBytes) || maxExpandedBytes <= 0) throw new Error('烘焙几何内存预算无效。');
  if (geometry.drawRange.start !== 0 || (Number.isFinite(geometry.drawRange.count) && geometry.drawRange.count < cornerCount)) {
    throw new Error('烘焙网格使用了部分绘制范围，尚不能安全映射角点。');
  }
  if (geometry.index) {
    for (let i = 0; i < cornerCount; i++) {
      const index = geometry.index.getX(i);
      if (!Number.isSafeInteger(index) || index < 0 || index >= position.count) throw new Error('烘焙网格包含无效的顶点索引。');
    }
  }
  for (const attribute of Object.values(geometry.attributes)) {
    if (attribute.count !== position.count) throw new Error('烘焙网格的顶点属性数量不一致。');
    if ('isFloat16BufferAttribute' in attribute && attribute.isFloat16BufferAttribute) throw new Error('烘焙网格暂不支持半精度顶点属性。');
    const array = attribute instanceof InterleavedBufferAttribute ? attribute.data.array : attribute.array;
    if ((array instanceof Float32Array || array instanceof Float64Array) && array.some((value) => !Number.isFinite(value))) {
      throw new Error('烘焙网格包含无效的顶点属性。');
    }
  }
  if (Array.isArray(mesh.material)) {
    const groups = [...geometry.groups].sort((a, b) => a.start - b.start);
    let offset = 0;
    for (const group of groups) {
      if (group.start !== offset || group.count <= 0 || group.count % 3 !== 0 ||
          group.materialIndex === undefined || !mesh.material[group.materialIndex]?.visible) {
        throw new Error('烘焙网格的材质分组不连续或不可见。');
      }
      offset += group.count;
    }
    if (offset !== cornerCount) throw new Error('烘焙网格的材质分组未完整覆盖三角形。');
  } else if (!mesh.material.visible) throw new Error('烘焙网格的材质不可见。');
  const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  const occupiedChannels = new Set<number>();
  const flatStates: boolean[] = [];
  for (const material of materials) {
    if (!material) throw new Error('烘焙网格包含缺失的材质。');
    const shaded = material as typeof material & { flatShading?: boolean; normalMap?: unknown };
    flatStates.push(shaded.flatShading === true);
    if (!geometry.getAttribute('normal') && shaded.normalMap) throw new Error('使用法线贴图的烘焙网格缺少法线。');
    for (const [key, value] of Object.entries(material)) {
      if (['envMap', 'gradientMap', 'matcap'].includes(key)) continue;
      if (value && typeof value === 'object' && 'isTexture' in value && value.isTexture && 'channel' in value && typeof value.channel === 'number') {
        const name = value.channel === 0 ? 'uv' : `uv${value.channel}`;
        if (!geometry.getAttribute(name)) throw new Error('烘焙材质引用的 UV 通道不存在。');
        occupiedChannels.add(value.channel);
      }
    }
  }
  if (flatStates.some(Boolean) && !flatStates.every(Boolean)) throw new Error('同一烘焙网格混用了平面和光滑着色。');
  const needsFlatNormals = !geometry.getAttribute('normal') || flatStates.every(Boolean);
  const attributes = Object.keys(geometry.attributes);
  const uvChannel = ([1, 2, 3] as const).find((channel) => !geometry.getAttribute(`uv${channel}`) &&
    !attributes.some((name) => name.toUpperCase() === `TEXCOORD_${channel}`) && !occupiedChannels.has(channel));
  if (!uvChannel) throw new Error('烘焙网格没有可用的独立 UV 通道。');
  let expandedBytes = cornerCount * 8;
  for (const attribute of Object.values(geometry.attributes)) {
    const array = attribute instanceof InterleavedBufferAttribute ? attribute.data.array : attribute.array;
    expandedBytes += cornerCount * attribute.itemSize * array.BYTES_PER_ELEMENT;
  }
  for (let channel = 0; channel < uvChannel; channel++) {
    const name = channel === 0 ? 'uv' : `uv${channel}`;
    if (!geometry.getAttribute(name)) {
      if (attributes.some((item) => item.toUpperCase() === `TEXCOORD_${channel}`)) throw new Error('烘焙网格包含无法安全识别的 UV 属性。');
      expandedBytes += cornerCount * 8;
    }
  }
  if (needsFlatNormals) expandedBytes += cornerCount * 12;
  if (!Number.isSafeInteger(expandedBytes) || expandedBytes > maxExpandedBytes) throw new Error('烘焙网格展开后的几何内存超过本次预算。');
  return { cornerCount, uvChannel, expandedBytes, needsFlatNormals };
}

function copyCorners(geometry: BufferGeometry): BufferGeometry {
  const result = geometry.index ? geometry.toNonIndexed() : geometry.clone();
  result.setDrawRange(geometry.drawRange.start, geometry.drawRange.count);
  return result;
}

export function prepareBakeGeometry(mesh: Mesh, maxExpandedBytes: number): { geometry: BufferGeometry; descriptor: BakeGeometryDescriptor; expandedBytes: number } {
  const { cornerCount, uvChannel, expandedBytes, needsFlatNormals } = inspectGeometry(mesh, maxExpandedBytes);
  const descriptor = { cornerCount, uvChannel, geometryHash: geometryHash(mesh.geometry) };
  const geometry = copyCorners(mesh.geometry);
  try {
    for (let channel = 0; channel < uvChannel; channel++) {
      const name = channel === 0 ? 'uv' : `uv${channel}`;
      if (!geometry.getAttribute(name)) geometry.setAttribute(name, new BufferAttribute(new Float32Array(cornerCount * 2), 2));
    }
    if (needsFlatNormals) { geometry.deleteAttribute('normal'); geometry.computeVertexNormals(); }
    const marker = new Float32Array(cornerCount * 2);
    for (let i = 0; i < cornerCount; i++) {
      marker[i * 2] = (i % 65536) / 65535;
      marker[i * 2 + 1] = Math.floor(i / 65536) / 65535;
    }
    geometry.setAttribute(`uv${uvChannel}`, new BufferAttribute(marker, 2));
    return { geometry, descriptor, expandedBytes };
  } catch (error) {
    geometry.dispose();
    throw error;
  }
}

export function createBakedGeometry(mesh: Mesh, descriptor: BakeGeometryDescriptor, uv: Float32Array, maxExpandedBytes: number): BufferGeometry {
  const current = inspectGeometry(mesh, maxExpandedBytes);
  if (current.cornerCount !== descriptor.cornerCount || current.uvChannel !== descriptor.uvChannel || geometryHash(mesh.geometry) !== descriptor.geometryHash) {
    throw new Error('模型几何或 UV 通道已变化，不能应用烘焙结果。');
  }
  if (!(uv instanceof Float32Array) || uv.length !== descriptor.cornerCount * 2 ||
      uv.some((value) => !Number.isFinite(value) || value < -0.00001 || value > 1.00001)) {
    throw new Error('烘焙结果包含无效的角点 UV。');
  }
  const geometry = copyCorners(mesh.geometry);
  try {
    geometry.setAttribute(`uv${descriptor.uvChannel}`, new BufferAttribute(uv.slice(), 2));
    return geometry;
  } catch (error) {
    geometry.dispose();
    throw error;
  }
}

export function bakedGeometryBytes(mesh: Mesh, maxExpandedBytes: number): number {
  return inspectGeometry(mesh, maxExpandedBytes).expandedBytes;
}

export function prepareBakedMesh(mesh: Mesh, descriptor: BakeGeometryDescriptor, uv: Float32Array, source: Texture,
  intensity: number, maxExpandedBytes: number): { original: Mesh; apply(): void; dispose(): void } {
  if (!Number.isFinite(intensity) || intensity < 0) throw new Error('烘焙光照强度无效。');
  const previousGeometry = mesh.geometry;
  const previousMaterial = mesh.material;
  const originals = Array.isArray(previousMaterial) ? previousMaterial : [previousMaterial];
  if (originals.some((material) => !(material instanceof MeshStandardMaterial) || material.lightMap ||
      material.transparent || material.alphaTest > 0 || material.opacity !== 1 || material.wireframe || material.displacementMap)) {
    throw new Error('模型材质与烘焙输入不兼容。');
  }
  const geometry = createBakedGeometry(mesh, descriptor, uv, maxExpandedBytes);
  let texture: Texture | null = null;
  const copies: MeshStandardMaterial[] = [];
  let applied = false;
  let disposed = false;
  try {
    texture = source.clone();
    const lightMap = texture;
    lightMap.channel = descriptor.uvChannel;
    lightMap.needsUpdate = true;
    for (const original of originals) {
      const material = (original as MeshStandardMaterial).clone();
      material.lightMap = lightMap;
      material.lightMapIntensity = intensity;
      material.needsUpdate = true;
      copies.push(material);
    }
    const replacement = Array.isArray(previousMaterial) ? copies : copies[0];
    return {
      original: new Mesh(previousGeometry, previousMaterial),
      apply() {
        if (disposed || applied || mesh.geometry !== previousGeometry || mesh.material !== previousMaterial) throw new Error('模型在应用烘焙结果前已变化。');
        mesh.geometry = geometry;
        mesh.material = replacement;
        applied = true;
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        if (applied && mesh.geometry === geometry) mesh.geometry = previousGeometry;
        if (applied && mesh.material === replacement) mesh.material = previousMaterial;
        geometry.dispose();
        lightMap.dispose();
        for (const material of copies) material.dispose();
      }
    };
  } catch (error) {
    geometry.dispose();
    texture?.dispose();
    for (const material of copies) material.dispose();
    throw error;
  }
}
