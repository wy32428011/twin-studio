import type { CSSProperties, HTMLAttributes } from 'react';
import type { DashboardDocument, DashboardWidget } from '../../shared/dashboard';
import type { WidgetRect } from './dashboardLayout';
import { dashboardThemeAttributes } from './themes';

type FrameProps = Pick<HTMLAttributes<HTMLDivElement>, 'children' | 'onClick' | 'onPointerDown'> & {
  widget: DashboardWidget;
  appearance: DashboardDocument['appearance'];
  /** 拖拽/缩放过程中的瞬态位置尺寸，优先于 widget.layout 渲染。 */
  layoutOverride?: WidgetRect | null;
  selected?: boolean;
  hidden?: boolean;
  editable?: boolean;
  dragging?: boolean;
  hostPassthrough?: boolean;
};

/** 作用域不生成布局盒。继承、单独换肤和取消覆盖都保留同一个组件节点。 */
export function DashboardWidgetFrame({
  widget,
  appearance,
  layoutOverride,
  selected,
  hidden,
  editable,
  dragging,
  hostPassthrough,
  children,
  onClick,
  onPointerDown,
}: FrameProps) {
  const { layout, styleOverrides: material } = widget;
  const rect = layoutOverride ?? layout;
  const theme = material.themeId;
  const attributes = theme && dashboardThemeAttributes(theme, appearance.motion, appearance.transparency);
  const style = {
    left: rect.x,
    top: rect.y,
    width: rect.width,
    height: rect.height,
    zIndex: layout.zIndex,
    '--dw-material-opacity': material.opacity,
    '--dw-material-blur': material.blur === undefined ? undefined : `${material.blur}px`,
    '--dw-material-radius': material.radius === undefined ? undefined : `${material.radius}px`,
  } as CSSProperties;

  const classNames = [
    'dw-widget',
    selected ? 'is-selected' : '',
    hidden ? 'is-hidden' : '',
    editable ? 'is-editable' : '',
    editable && layout.locked ? 'is-locked' : '',
    dragging ? 'is-dragging' : '',
    hostPassthrough ? 'is-host-passthrough' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={theme ? 'dw-widget-theme td-surface' : 'dw-widget-theme'} {...attributes}>
      <div
        className={classNames}
        style={style}
        data-widget-id={widget.id}
        aria-hidden={hidden || undefined}
        inert={hidden || undefined}
        onClick={onClick}
        onPointerDown={onPointerDown}
        data-material-opacity={material.opacity !== undefined || undefined}
        data-material-blur={material.blur !== undefined || undefined}
        data-material-radius={material.radius !== undefined || undefined}
        data-material-border={material.border}
      >
        {children}
      </div>
    </div>
  );
}
