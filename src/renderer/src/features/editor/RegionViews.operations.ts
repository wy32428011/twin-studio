import { MAX_REGION_VIEW_NAME_LENGTH, MAX_REGION_VIEWS, normalizeName } from '@shared/schema';
import type { Id, SceneCameraSettings, SceneRegionCamera, SceneRegionView } from '@shared/types';

export type RegionViewEdit =
  | { kind: 'add'; id: Id; name: string; camera: SceneRegionCamera }
  | { kind: 'rename'; id: Id; name: string }
  | { kind: 'update'; id: Id; camera: SceneRegionCamera }
  | { kind: 'move'; id: Id; targetId: Id; side: 'before' | 'after' }
  | { kind: 'delete'; id: Id };

export function regionCamera({ projection, position, target, fov, zoom }: SceneCameraSettings): SceneRegionCamera {
  return { projection, position, target, fov, zoom };
}

export function regionNameError(views: SceneRegionView[], name: string, exceptId?: Id): string | null {
  const key = normalizeName(name);
  if (!key) return '请输入区域名称。';
  if (name.trim().length > MAX_REGION_VIEW_NAME_LENGTH) return `区域名称最多 ${MAX_REGION_VIEW_NAME_LENGTH} 个字符。`;
  if (views.some((view) => view.id !== exceptId && normalizeName(view.name) === key)) return '该区域名称已存在。';
  return null;
}

function viewIndex(views: SceneRegionView[], id: Id): number {
  const index = views.findIndex((item) => item.id === id);
  if (index < 0) throw new Error('所选区域已删除，请重新选择。');
  return index;
}

/** 仅在 editScene 的当前草稿上按稳定 ID 执行，一次移动产生一次顺序变更。 */
export function applyRegionViewEdit(views: SceneRegionView[], edit: RegionViewEdit): void {
  if (edit.kind === 'add' || edit.kind === 'rename') {
    const error = regionNameError(views, edit.name, edit.kind === 'rename' ? edit.id : undefined);
    if (error) throw new Error(error);
  }
  if (edit.kind === 'add') {
    if (views.length >= MAX_REGION_VIEWS) throw new Error(`每个场景最多保存 ${MAX_REGION_VIEWS} 个区域视角。`);
    views.push({ id: edit.id, name: edit.name.trim(), camera: edit.camera });
    return;
  }
  const index = viewIndex(views, edit.id);
  switch (edit.kind) {
    case 'rename': views[index].name = edit.name.trim(); break;
    case 'update': views[index].camera = edit.camera; break;
    case 'delete': views.splice(index, 1); break;
    case 'move': {
      if (edit.targetId === edit.id) return;
      const target = viewIndex(views, edit.targetId);
      const insertion = target + (edit.side === 'after' ? 1 : 0) - (index < target ? 1 : 0);
      if (insertion !== index) {
        const [view] = views.splice(index, 1);
        views.splice(insertion, 0, view);
      }
      break;
    }
  }
}
