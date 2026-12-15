import { Button, Dropdown, Segmented, Select, Tag, Tooltip } from 'antd';
import {
  ArrowLeftOutlined,
  BulbOutlined,
  CloudDownloadOutlined,
  CloudUploadOutlined,
  CopyOutlined,
  EyeOutlined,
  FullscreenExitOutlined,
  FullscreenOutlined,
  HistoryOutlined,
  PlayCircleOutlined,
  QuestionCircleOutlined,
  SaveOutlined,
  SettingOutlined,
  StopOutlined,
  SyncOutlined
} from '@ant-design/icons';
import type { Id, SceneEntity, SceneListItem } from '@shared/types';
import { focusEditorScope, shortcutLabel } from './features/editor/editorCommands';
import type { DashboardPresentationMode } from './features/workspace';

export interface WorkspaceHeaderProps {
  page: 'editor' | 'preview' | 'history';
  projectName: string;
  sceneId: Id;
  scenes: SceneListItem[];
  readOnly: boolean;
  dirty: boolean;
  saving: boolean;
  disabled: boolean;
  editingDisabled: boolean;
  hasProjectLoadError: boolean;
  hasRuntimeError: boolean;
  canSave: boolean;
  canShortcutHelp: boolean;
  fullscreenExpanded: boolean;
  fullscreenDisabled: boolean;
  visualsOpen: boolean;
  dashboardMode: DashboardPresentationMode;
  patrolRoutes: SceneEntity[];
  selectedPatrolId?: Id;
  patrolReady: boolean;
  activePatrolId: Id | null;
  onLeaveScene(): void;
  onSelectScene(sceneId: Id): void;
  onToggleVisuals(): void;
  onOpenBake(): void;
  onOpenMqtt(): void;
  onOpenExport(): void;
  onOpenPublish(): void;
  onOpenSync(): void;
  onSave(): void;
  onOpenSaveAs(): void;
  onOpenBackup(): void;
  onEnterPreview(): void;
  onExitPreview(): void;
  onSelectPatrolRoute(routeId: Id): void;
  onTogglePatrol(): void;
  onOpenHistorySettings(): void;
  onEnterHistory(): void;
  onToggleFullscreen(): void;
  onOpenShortcutHelp(): void;
  onDashboardModeChange(mode: DashboardPresentationMode): void;
}

export function WorkspaceHeader({
  page,
  projectName,
  sceneId,
  scenes,
  readOnly,
  dirty,
  saving,
  disabled,
  editingDisabled,
  hasProjectLoadError,
  hasRuntimeError,
  canSave,
  canShortcutHelp,
  fullscreenExpanded,
  fullscreenDisabled,
  visualsOpen,
  dashboardMode,
  patrolRoutes,
  selectedPatrolId,
  patrolReady,
  activePatrolId,
  onLeaveScene,
  onSelectScene,
  onToggleVisuals,
  onOpenBake,
  onOpenMqtt,
  onOpenExport,
  onOpenPublish,
  onOpenSync,
  onSave,
  onOpenSaveAs,
  onOpenBackup,
  onEnterPreview,
  onExitPreview,
  onSelectPatrolRoute,
  onTogglePatrol,
  onOpenHistorySettings,
  onEnterHistory,
  onToggleFullscreen,
  onOpenShortcutHelp,
  onDashboardModeChange
}: WorkspaceHeaderProps) {
  return (
    <header className="scene-toolbar" data-editor-shortcut-scope="toolbar" tabIndex={0} onPointerDownCapture={focusEditorScope}>
      <div className="scene-toolbar-project">
        <Button
          type="text"
          icon={<ArrowLeftOutlined />}
          aria-label="返回场景列表"
          disabled={disabled || page === 'history'}
          onClick={onLeaveScene}
        />
        <div>
          <strong title={projectName}>{projectName}</strong>
          <span>{page === 'editor' ? '项目 / 场景编辑' : page === 'history' ? '历史回放 · 只读' : '运行预览'}</span>
        </div>
      </div>

      {page !== 'history' && (
        <Select
          className="scene-switch"
          aria-label="切换场景"
          value={sceneId}
          disabled={editingDisabled || hasProjectLoadError}
          showSearch={{ optionFilterProp: 'label' }}
          notFoundContent="没有匹配的场景"
          onChange={onSelectScene}
          options={scenes.map((item) => ({ value: item.sceneId, label: item.name }))}
        />
      )}

      <div className="scene-toolbar-actions">
        {page === 'editor' && (
          <>
            <Button
              type={visualsOpen ? 'primary' : 'default'}
              icon={<EyeOutlined />}
              disabled={editingDisabled || hasProjectLoadError}
              onClick={onToggleVisuals}
            >
              视觉与环境
            </Button>
            <Button
              icon={<BulbOutlined />}
              disabled={editingDisabled || hasProjectLoadError}
              onClick={onOpenBake}
            >
              光照烘焙
            </Button>
            <Button icon={<SettingOutlined />} disabled={editingDisabled} onClick={onOpenMqtt}>
              MQTT 配置
            </Button>
            <Tooltip title={dirty ? '请先保存场景' : '导出多场景只读 Viewer'}>
              <Button
                icon={<CloudDownloadOutlined />}
                disabled={editingDisabled || dirty || !scenes.length || hasProjectLoadError}
                onClick={onOpenExport}
              >
                导出
              </Button>
            </Tooltip>
            <Tooltip title={dirty ? '请先保存场景' : '从数据中台同步最新的模型与参数脚本'}>
              <Button
                icon={<SyncOutlined />}
                disabled={editingDisabled || dirty || hasProjectLoadError}
                onClick={onOpenSync}
              >
                从中台同步
              </Button>
            </Tooltip>
            <Tooltip title={dirty ? '请先保存场景' : '一键发布到 Go 数据中台'}>
              <Button
                icon={<CloudUploadOutlined />}
                disabled={editingDisabled || dirty || !scenes.length || hasProjectLoadError}
                onClick={onOpenPublish}
              >
                发布到中台
              </Button>
            </Tooltip>
            <Tooltip title={`保存场景（${shortcutLabel('file.save')}）`}>
              <Button icon={<SaveOutlined />} disabled={!canSave} loading={saving} onClick={onSave}>
                保存
              </Button>
            </Tooltip>
            <Dropdown
              disabled={disabled}
              trigger={['click']}
              menu={{
                items: [
                  {
                    key: 'scene',
                    label: '另存为项目场景',
                    disabled: readOnly || editingDisabled || hasRuntimeError || hasProjectLoadError
                  },
                  { key: 'draft', label: '备份草稿到项目外' }
                ],
                onClick: ({ key }) => (key === 'scene' ? onOpenSaveAs() : onOpenBackup())
              }}
            >
              <Button icon={<CopyOutlined />}>另存 / 备份</Button>
            </Dropdown>
            <Button
              type="primary"
              icon={<PlayCircleOutlined />}
              disabled={editingDisabled || hasRuntimeError || hasProjectLoadError}
              onClick={onEnterPreview}
            >
              运行预览
            </Button>
          </>
        )}

        {page === 'preview' && (
          <>
            {patrolRoutes.length > 0 && (
              <>
                <Select
                  className="patrol-route-select"
                  aria-label="选择巡检路线"
                  value={selectedPatrolId}
                  disabled={disabled || Boolean(activePatrolId)}
                  onChange={onSelectPatrolRoute}
                  options={patrolRoutes.map((route) => ({ value: route.entityId, label: route.name }))}
                />
                <Tooltip title={!patrolReady && !activePatrolId ? '巡检路线至少需要两个视点' : undefined}>
                  <Button disabled={disabled || (!patrolReady && !activePatrolId)} onClick={onTogglePatrol}>
                    {activePatrolId ? '停止巡检' : '开始巡检'}
                  </Button>
                </Tooltip>
              </>
            )}
            <Segmented
              size="small"
              className="dashboard-mode-control"
              aria-label="大屏联动模式"
              disabled={disabled}
              value={dashboardMode}
              onChange={(value) => onDashboardModeChange(value as DashboardPresentationMode)}
              options={[
                { value: 'off', label: '大屏关' },
                { value: 'hud', label: 'HUD' },
                { value: 'split', label: '分屏' },
                { value: 'studio', label: '编排' }
              ]}
            />
            <Button icon={<HistoryOutlined />} disabled={disabled} onClick={onOpenHistorySettings}>
              历史设置
            </Button>
            <Button icon={<HistoryOutlined />} disabled={editingDisabled} onClick={onEnterHistory}>
              时光回溯
            </Button>
            <Button type="primary" icon={<StopOutlined />} disabled={disabled} onClick={onExitPreview}>
              退出预览
            </Button>
          </>
        )}

        {page === 'history' && (
          <>
            <Segmented
              size="small"
              className="dashboard-mode-control"
              aria-label="历史大屏联动模式"
              disabled={disabled}
              value={dashboardMode}
              onChange={(value) => onDashboardModeChange(value as DashboardPresentationMode)}
              options={[
                { value: 'off', label: '大屏关' },
                { value: 'hud', label: 'HUD' },
                { value: 'split', label: '分屏' },
                { value: 'studio', label: '编排' }
              ]}
            />
            <Tag color="gold">历史回放 · 只读</Tag>
          </>
        )}

        {(page === 'editor' || page === 'preview') && (
          <Button
            icon={fullscreenExpanded ? <FullscreenExitOutlined /> : <FullscreenOutlined />}
            aria-pressed={fullscreenExpanded}
            title="切换场景全屏（F11）"
            disabled={fullscreenDisabled}
            onClick={onToggleFullscreen}
          >
            {fullscreenExpanded ? '退出全屏' : '场景全屏'}
          </Button>
        )}

        <Tooltip title={`快捷键帮助（${shortcutLabel('help.shortcuts')}）`}>
          <Button
            type="text"
            aria-label="快捷键帮助"
            icon={<QuestionCircleOutlined />}
            disabled={!canShortcutHelp}
            onClick={onOpenShortcutHelp}
          />
        </Tooltip>
      </div>
    </header>
  );
}
