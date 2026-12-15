import { z } from 'zod';
import { DASHBOARD_THEME_IDS } from '../shared/dashboard-themes';
import { ProjectAssetSchema } from '../shared/schema';

// 新增影响导出的运行时能力时，同步更新 Viewer HTML 中的版本标记。
export const VIEWER_RUNTIME_VERSION = '11';

// 所有可加载路径都必须留在 Viewer 包内，不能变成跨域或根目录 URL。
export function isPackagePath(value: string): boolean {
  return value.length > 0 && value.length <= 2048 &&
    !value.startsWith('/') && !value.includes('\\') &&
    !/[\u0000-\u001f\u007f]/.test(value) && !/^[a-z][a-z\d+.-]*:/i.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

const packagePath = z.string().refine(isPackagePath, 'Viewer 包路径无效');
const sceneItem = z.object({
  sceneId: z.string().uuid(),
  name: z.string().min(1).max(200),
  path: packagePath,
  revision: z.number().int().nonnegative().safe()
}).strict();

export const ViewerDashboardItemSchema = z.object({
  dashboardId: z.string().uuid(),
  name: z.string().min(1).max(200),
  path: packagePath,
  revision: z.number().int().nonnegative().safe(),
  themeId: z.enum(DASHBOARD_THEME_IDS),
  compatibilityMode: z.enum(['strict-static', 'scene-linked']),
  role: z.enum(['primary', 'panel']).optional(),
  sceneId: z.string().uuid().optional(),
  groupName: z.string().trim().min(1).max(80).optional(),
  displayOrder: z.number().int().min(0).max(10_000).optional()
}).strict();
export type ViewerDashboardItem = z.infer<typeof ViewerDashboardItemSchema>;

export const ViewerManifestSchema = z.object({
  format: z.literal('twin-studio/viewer'),
  schemaVersion: z.literal(1),
  projectId: z.string().uuid(),
  projectName: z.string().min(1).max(200),
  entrySceneId: z.string().uuid(),
  scenes: z.array(sceneItem).min(1).max(10000),
  dashboards: z.array(ViewerDashboardItemSchema).max(500).optional(),
  primaryDashboardId: z.string().uuid().optional(),
  assets: z.array(ProjectAssetSchema).max(50000),
  files: z.record(z.string(), z.record(z.string(), packagePath))
}).strict().superRefine((manifest, context) => {
  const sceneIds = new Set<string>();
  const sceneIdsLower = new Set<string>();
  for (const scene of manifest.scenes) {
    if (sceneIds.has(scene.sceneId) || scene.path !== `scenes/${scene.sceneId}.json`) {
      context.addIssue({ code: 'custom', message: 'Viewer 场景索引重复或路径无效' });
    }
    sceneIds.add(scene.sceneId);
    sceneIdsLower.add(scene.sceneId.toLowerCase());
  }
  if (!sceneIds.has(manifest.entrySceneId)) {
    context.addIssue({ code: 'custom', message: 'Viewer 入口场景不在场景列表中' });
  }
  const dashboardIds = new Set<string>();
  for (const dashboard of manifest.dashboards ?? []) {
    const key = dashboard.dashboardId.toLowerCase();
    if (dashboardIds.has(key) || dashboard.path !== `dashboards/${dashboard.dashboardId}.json`) {
      context.addIssue({ code: 'custom', message: 'Viewer 大屏索引重复或路径无效' });
    }
    if (dashboard.sceneId !== undefined && !sceneIdsLower.has(dashboard.sceneId.toLowerCase())) {
      context.addIssue({ code: 'custom', message: `Viewer 大屏 ${dashboard.name} 引用的场景不在导出列表中` });
    }
    dashboardIds.add(key);
  }
  if (manifest.primaryDashboardId !== undefined && !dashboardIds.has(manifest.primaryDashboardId.toLowerCase())) {
    context.addIssue({ code: 'custom', path: ['primaryDashboardId'], message: 'Viewer 主大屏不在大屏列表中' });
  }
  const assets = new Map(manifest.assets.map((asset) => [asset.assetId, asset]));
  if (assets.size !== manifest.assets.length || Object.keys(manifest.files).length !== assets.size) {
    context.addIssue({ code: 'custom', message: 'Viewer 资源索引不一致' });
  }
  const physicalFiles = new Map<string, string>();
  for (const [assetId, paths] of Object.entries(manifest.files)) {
    const asset = assets.get(assetId);
    if (!asset || Object.keys(paths).length !== asset.files.length) {
      context.addIssue({ code: 'custom', message: 'Viewer 资源映射不完整' });
      continue;
    }
    for (const file of asset.files) {
      const target = paths[file.path];
      if (!target || !(target.startsWith('assets/packages/') || target.startsWith('assets/content/'))) {
        context.addIssue({ code: 'custom', message: `Viewer 资源 ${asset.name} 的文件映射无效` });
        continue;
      }
      const previous = physicalFiles.get(target);
      const identity = `${file.sha256}:${file.size}`;
      if (previous && previous !== identity) {
        context.addIssue({ code: 'custom', message: '不同内容不能共用同一资源文件' });
      }
      physicalFiles.set(target, identity);
    }
  }
});

export type ViewerManifest = z.infer<typeof ViewerManifestSchema>;

export function packageUrl(base: URL, path: string): string {
  if (!isPackagePath(path) || !['http:', 'https:'].includes(base.protocol)) {
    throw new Error('Viewer 只能通过 HTTP(S) 加载包内相对路径');
  }
  const encoded = path.split('/').map(encodeURIComponent).join('/');
  const url = new URL(encoded, base);
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) {
    throw new Error('资源路径超出 Viewer 包');
  }
  return url.href;
}
