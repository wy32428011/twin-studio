import { ApplicationError } from '../../shared/errors';

// 仅把有契约含义的字段当作依赖；影响分析会进一步保守扫描全部字符串。
export function referencedAssetIds(value: unknown): Set<string> {
  const ids = new Set<string>();
  const visit = (item: unknown, key = ''): void => {
    if (/assetid$/i.test(key)) {
      if (typeof item === 'string') ids.add(item);
      else if (item !== null && item !== undefined) throw new ApplicationError('INVALID_ASSET_REFERENCE', '资源引用无效。');
    } else if (/assetids$/i.test(key)) {
      if (!Array.isArray(item) || item.some((entry) => typeof entry !== 'string')) throw new ApplicationError('INVALID_ASSET_REFERENCE', '资源引用列表无效。');
      for (const entry of item) ids.add(entry as string);
    }
    if (Array.isArray(item)) item.forEach((entry) => visit(entry));
    else if (item && typeof item === 'object') {
      // modelParameters 的键是用户参数名，不应按资源字段后缀解释。
      for (const [childKey, child] of Object.entries(item)) visit(child, key === 'modelParameters' ? '' : childKey);
    }
  };
  visit(value);
  return ids;
}

export function containsAssetId(value: unknown, assetId: string): boolean {
  if (typeof value === 'string') return value.toLowerCase().includes(assetId.toLowerCase());
  if (Array.isArray(value)) return value.some((entry) => containsAssetId(entry, assetId));
  return !!value && typeof value === 'object' && Object.values(value).some((entry) => containsAssetId(entry, assetId));
}
