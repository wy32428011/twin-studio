import type { ReactNode } from 'react';
import { Button, Select, Tooltip } from 'antd';
import { AimOutlined, DragOutlined, ExpandOutlined, ReloadOutlined, SelectOutlined } from '@ant-design/icons';
import type { CameraViewPreset, SceneViewState, TransformSpace, TransformTool } from '@shared/engine';
import { useAppStore } from '../../store/app';
import { entityIsLocked, entityIsVisible } from './sceneOps';
import { ArrayDragTools } from './ArrayDragTools';
import { focusEditorScope, shortcutLabel, useEditorCommands } from './editorCommands';

const transformTools = [
  { key: 'translate', label: '移动', icon: <DragOutlined /> },
  { key: 'rotate', label: '旋转', icon: <ReloadOutlined /> },
  { key: 'scale', label: '缩放', icon: <ExpandOutlined /> }
] satisfies Array<{ key: TransformTool; label: string; icon: ReactNode }>;

const viewOptions = [
  { value: 'free', label: '自由视角', disabled: true },
  { value: 'isometric', label: '等轴测视图' },
  { value: 'front', label: '前视图' },
  { value: 'back', label: '后视图' },
  { value: 'left', label: '左视图' },
  { value: 'right', label: '右视图' },
  { value: 'top', label: '俯视图' },
  { value: 'bottom', label: '仰视图' }
];

export function ModelTransformTools({ disabled, actions }: { disabled: boolean; actions?: ReactNode }) {
  const scene = useAppStore((state) => state.scene);
  const selectedIds = useAppStore((state) => state.selectedIds);
  const tool = useAppStore((state) => state.tool);
  const space = useAppStore((state) => state.space);
  const selected = scene?.entities.filter((entity) => selectedIds.includes(entity.entityId)) ?? [];
  const multiple = selectedIds.length > 1;
  const unavailable = Boolean(scene && (selected.length !== selectedIds.length || selected.some((entity) => entityIsLocked(scene, entity) || !entityIsVisible(scene, entity))));
  const sky = scene?.environment.background;
  const linkedSun = sky?.kind === 'procedural' && Boolean(sky.sunLightEntityId && selectedIds.includes(sky.sunLightEntityId));
  const hint = unavailable ? '选区包含隐藏或锁定对象' : linkedSun && tool === 'rotate' ? '关联天空的太阳灯不能旋转' : multiple ? '群组仅支持世界坐标移动、旋转' : selected.length ? '拖动坐标轴调整选中对象' : '先在场景中选择对象';

  const commands = useEditorCommands();

  return <section className="model-transform-tools" aria-label="模型变换工具" data-editor-shortcut-scope="toolbar" tabIndex={0} onPointerDownCapture={focusEditorScope}>
    <strong className="model-transform-heading">模型变换</strong>
    <div className="model-transform-modes" role="group" aria-label="变换模式">
      <Tooltip title={`仅选择对象，不显示变换手柄（${shortcutLabel('tool.select')}）`}>
        <Button className="transform-mode-btn" type={tool === 'select' ? 'primary' : 'text'} icon={<SelectOutlined />} aria-label="选择对象" aria-pressed={tool === 'select'} disabled={!commands.canExecute('tool.select')} onClick={() => commands.execute('tool.select')}>选择</Button>
      </Tooltip>
      {transformTools.map((item) => {
        const id = `tool.${item.key}` as const;
        const reason = commands.disabledReason(id);
        return <Tooltip title={`${reason ?? item.label}（${shortcutLabel(id)}）`} key={item.key}><Button className="transform-mode-btn" type={tool === item.key ? 'primary' : 'text'} icon={item.icon} aria-label={item.label} aria-pressed={tool === item.key} disabled={!commands.canExecute(id)} onClick={() => commands.execute(id)}>{item.label}</Button></Tooltip>;
      })}
    </div>
    <Tooltip title={`单选世界 / 局部切换（${shortcutLabel('space.toggle')}）；多选固定世界坐标`}><div className="model-transform-space"><span>坐标</span><Select<TransformSpace> size="small" className="transform-space-select" aria-label="坐标空间" value={multiple ? 'world' : space} disabled={!commands.canExecute('space.toggle')} onChange={(value) => commands.execute(value === 'world' ? 'space.world' : 'space.local')} options={[{ value: 'world', label: '世界坐标' }, { value: 'local', label: '局部坐标' }]} /></div></Tooltip>
    {actions && <div className="scene-edit-actions" role="group" aria-label="编辑操作">{actions}</div>}
    <Tooltip title={hint}><div className="model-transform-selection" aria-live="polite">
      <span>{unavailable ? '选区不可编辑' : selected.length ? '已选' : '未选择对象'}</span>
      {selected.length > 0 && <strong>{multiple ? `${selectedIds.length} 个对象` : selected[0].name}</strong>}
    </div></Tooltip>
    <ArrayDragTools disabled={disabled} />
  </section>;
}

interface ViewportNavigationProps {
  view: SceneViewState;
}

export function ViewportNavigation({ view }: ViewportNavigationProps) {
  const commands = useEditorCommands();
  const disabled = !commands.canExecute('view.isometric');
  return <section className="viewport-navigation" aria-label="视角导航" data-editor-shortcut-scope="toolbar" tabIndex={0} onPointerDownCapture={focusEditorScope}>
    <Tooltip title={`点击坐标轴切换方向：X 向右、Y 向上、Z 向前；等轴测 ${shortcutLabel('view.isometric')}`}>
      <button className="viewport-viewhelper-hit" type="button" aria-label="视角导航罗盘" disabled={disabled} onClick={(event) => { if (event.detail > 0) commands.execute('view.compass', { pointerEvent: event.nativeEvent }); else commands.execute('view.isometric'); }} />
    </Tooltip>
    <div className="viewport-navigation-controls">
      <Tooltip title={`切换投影（${shortcutLabel('view.projection.toggle')}）`}><div className="viewport-projection" role="group" aria-label="浏览投影">
        <Button className="viewport-projection-btn" size="small" type={view.projection === 'perspective' ? 'primary' : 'text'} aria-pressed={view.projection === 'perspective'} disabled={disabled} onClick={() => commands.execute('view.projection.perspective')}>透视</Button>
        <Button className="viewport-projection-btn" size="small" type={view.projection === 'orthographic' ? 'primary' : 'text'} aria-pressed={view.projection === 'orthographic'} disabled={disabled} onClick={() => commands.execute('view.projection.orthographic')}>正交</Button>
      </div></Tooltip>
      <Select<SceneViewState['preset']> size="small" className="viewport-preset-select" aria-label="常用视角" value={view.preset} disabled={disabled} onChange={(value) => { if (value !== 'free') commands.execute(`view.${value}`); }} options={viewOptions.map((option) => ({ ...option, label: option.value === 'free' ? option.label : `${option.label} · ${shortcutLabel(`view.${option.value as CameraViewPreset}`)}` }))} />
      <div className="viewport-focus-actions"><Tooltip title={`聚焦选区（${shortcutLabel('focus.selection')}）`}><Button className="viewport-focus-btn" size="small" aria-label="聚焦选区" icon={<AimOutlined />} disabled={!commands.canExecute('focus.selection')} onClick={() => commands.execute('focus.selection')}>选区</Button></Tooltip><Tooltip title={`全景（${shortcutLabel('focus.all')}）`}><Button className="viewport-focus-btn" size="small" disabled={!commands.canExecute('focus.all')} onClick={() => commands.execute('focus.all')}>全景</Button></Tooltip></div>
    </div>
  </section>;
}
