import { Button, Dropdown, Tooltip } from 'antd';
import type { MenuProps } from 'antd';
import { AppstoreOutlined, CopyOutlined, PlusOutlined, RedoOutlined, UndoOutlined } from '@ant-design/icons';
import type { Id, ProjectAsset } from '@shared/types';
import { AssetPanel } from './features/editor/AssetPanel';
import { BakeModal } from './features/editor/BakeModal';
import { Inspector } from './features/editor/Inspector';
import { SceneTree } from './features/editor/SceneTree';
import { VisualsDrawer } from './features/editor/VisualsDrawer';
import { ModelTransformTools } from './features/editor/ViewportTools';
import { shortcutLabel, useEditorCommands } from './features/editor/editorCommands';
import { addEntities } from './features/editor/sceneOps';
import { makeEntity, type ProjectLoadIssue } from './features/workspace';
import './features/editor/editor-panels.css';

export interface EditorWorkspaceProps {
  disabled: boolean;
  modalOpen: boolean;
  projectLoadError: ProjectLoadIssue | null;
  projectLoadPending: boolean;
  visualsOpen: boolean;
  onCloseVisuals(): void;
  bakeOpen: boolean;
  onOpenBake(): void;
  onCloseBake(): void;
  onAddModel(source: ProjectAsset | string, pointer?: { x: number; y: number }): Promise<void>;
  onAddGenerator(asset: ProjectAsset): Promise<void>;
  onAddDxf(asset: ProjectAsset): Promise<void>;
  onOpenSync(): void;
  onRefreshFailure(projectId: Id, rootPath: string, outcome: string, error: unknown): void;
  onRetryProjectLoad(): Promise<void>;
  onRunAction(action: () => Promise<void>): void;
}

const createItems = [
  { key: 'box', label: '立方体' },
  { key: 'sphere', label: '球体' },
  { key: 'plane', label: '平面' },
  { key: 'cylinder', label: '圆柱体' },
  { key: 'poi', label: '场景标记' },
  { key: 'location-marker', label: '定位线框' },
  { key: 'patrol-route', label: '巡检路线' },
  { key: 'ambient-light', label: '环境光' },
  { key: 'directional-light', label: '方向光' },
  { key: 'point-light', label: '点光源' },
  { key: 'spot-light', label: '聚光灯' },
  { key: 'hemisphere-light', label: '半球光' },
  { key: 'rect-area-light', label: '矩形面光' }
];

export function EditorWorkspace({
  disabled,
  modalOpen,
  projectLoadError,
  projectLoadPending,
  visualsOpen,
  onCloseVisuals,
  bakeOpen,
  onOpenBake,
  onCloseBake,
  onAddModel,
  onAddGenerator,
  onAddDxf,
  onOpenSync,
  onRefreshFailure,
  onRetryProjectLoad,
  onRunAction
}: EditorWorkspaceProps) {
  const commands = useEditorCommands();

  const createMenu: MenuProps = {
    items: [...createItems.slice(0, 7), { type: 'divider' }, ...createItems.slice(7)],
    onClick: ({ key }) =>
      onRunAction(() => addEntities([makeEntity(key, createItems.find((item) => item.key === key)?.label ?? key)]))
  };

  return (
    <>
      <ModelTransformTools
        disabled={disabled || modalOpen}
        actions={
          <>
            <Tooltip title={`撤销（${shortcutLabel('history.undo')}）`}>
              <Button
                className="scene-edit-btn"
                type="text"
                aria-label="撤销"
                icon={<UndoOutlined />}
                disabled={!commands.canExecute('history.undo')}
                onClick={() => commands.execute('history.undo')}
              />
            </Tooltip>
            <Tooltip title={`重做（${shortcutLabel('history.redo')}）`}>
              <Button
                className="scene-edit-btn"
                type="text"
                aria-label="重做"
                icon={<RedoOutlined />}
                disabled={!commands.canExecute('history.redo')}
                onClick={() => commands.execute('history.redo')}
              />
            </Tooltip>
            <Dropdown menu={createMenu} disabled={disabled || modalOpen} trigger={['click']}>
              <Button className="scene-edit-btn" type="text" icon={<PlusOutlined />}>
                创建
              </Button>
            </Dropdown>
            <Tooltip title={`原位复制（${shortcutLabel('edit.duplicate')}）`}>
              <Button
                className="scene-edit-btn"
                type="text"
                icon={<CopyOutlined />}
                disabled={!commands.canExecute('edit.duplicate')}
                onClick={() => commands.execute('edit.duplicate')}
              >
                复制
              </Button>
            </Tooltip>
            <Tooltip title={`精确参数（${shortcutLabel('edit.array')}）；也可 Shift 拖动模型或移动轴柄`}>
              <Button
                className="scene-edit-btn"
                type="text"
                icon={<AppstoreOutlined />}
                disabled={!commands.canExecute('edit.array')}
                onClick={() => commands.execute('edit.array')}
              >
                阵列
              </Button>
            </Tooltip>
          </>
        }
      />
      <SceneTree />
      <AssetPanel
        onAddModel={onAddModel}
        onAddBuiltinModel={onAddModel}
        onAddGenerator={onAddGenerator}
        onAddDxf={onAddDxf}
        onOpenSync={onOpenSync}
        refreshError={projectLoadError}
        refreshPending={projectLoadPending}
        onRefreshFailure={onRefreshFailure}
        onRetryRefresh={onRetryProjectLoad}
      />
      <Inspector resourcesUnavailable={Boolean(projectLoadError)} />
      <VisualsDrawer open={visualsOpen} onClose={onCloseVisuals} onOpenBake={onOpenBake} />
      <BakeModal open={bakeOpen} onClose={onCloseBake} />
    </>
  );
}
