import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { TwinSceneHostAdapter } from '../../shared/types';

export interface TwinHostSeriesPoint {
  label: string;
  value: number | null;
}

/**
 * 扩展的宿主三维场景适配器（所有新增能力均为可选，100% 向后兼容 `TwinSceneHostAdapter`）。
 */
export interface DashboardTwinSceneHostAdapter extends TwinSceneHostAdapter {
  /** 返回底层真实 3D WebGL 视口容器的屏幕矩形，用于将全局投影百分比精准换算为槽位局部坐标。 */
  getViewportRect?: () => DOMRect | null;
  /** 可选：宿主直接提供指定实体/设备的真实时序采样（无数据时返回 null 或空数组，严禁伪造）。 */
  getEntitySeries?: (entityId: string) => readonly TwinHostSeriesPoint[] | null;
}

export interface DashboardSelection {
  entityId: string;
  label?: string;
  source?: string;
}

interface DashboardLinkState {
  selection: DashboardSelection | null;
  select: (selection: DashboardSelection | null) => void;
}

const DashboardLinkContext = createContext<DashboardLinkState | null>(null);
const TwinSceneHostContext = createContext<DashboardTwinSceneHostAdapter | null>(null);

/** 向大屏内部组件提供宿主三维场景适配器上下文。 */
export function TwinSceneHostProvider({
  adapter,
  children,
}: {
  adapter?: DashboardTwinSceneHostAdapter | null;
  children: ReactNode;
}) {
  return (
    <TwinSceneHostContext.Provider value={adapter ?? null}>
      {children}
    </TwinSceneHostContext.Provider>
  );
}

export function useTwinSceneHost(): DashboardTwinSceneHostAdapter | null {
  return useContext(TwinSceneHostContext);
}

/** 使用稳定业务 ID 联动组件；不隐式请求数据、不假定跨项目 ID 等价。 */
export function DashboardLinkProvider({ children, initialSelection = null, onSelectionChange, hostAdapter }: {
  children: ReactNode;
  initialSelection?: DashboardSelection | null;
  onSelectionChange?: (selection: DashboardSelection | null) => void;
  hostAdapter?: DashboardTwinSceneHostAdapter | null;
}) {
  const contextAdapter = useContext(TwinSceneHostContext);
  const resolvedAdapter = hostAdapter !== undefined ? hostAdapter : contextAdapter;
  const [selection, setSelection] = useState<DashboardSelection | null>(() => {
    if (initialSelection) return initialSelection;
    if (resolvedAdapter?.selectedEntityId) {
      return { entityId: resolvedAdapter.selectedEntityId, source: 'host' };
    }
    return null;
  });

  const hostSelectedEntityId = resolvedAdapter?.selectedEntityId;
  useEffect(() => {
    if (resolvedAdapter == null) return;
    setSelection(current => {
      const nextId = hostSelectedEntityId ?? null;
      if ((current?.entityId ?? null) === nextId) return current;
      return nextId ? { entityId: nextId, source: 'host' } : null;
    });
  }, [resolvedAdapter, hostSelectedEntityId]);

  const select = useCallback((next: DashboardSelection | null) => {
    setSelection(next);
    onSelectionChange?.(next);
    if (resolvedAdapter && (resolvedAdapter.selectedEntityId ?? null) !== (next?.entityId ?? null)) {
      resolvedAdapter.selectEntity(next?.entityId ?? null);
    }
  }, [onSelectionChange, resolvedAdapter]);

  const value = useMemo(() => ({ selection, select }), [selection, select]);
  return <DashboardLinkContext.Provider value={value}>{children}</DashboardLinkContext.Provider>;
}

export function useDashboardLink(): DashboardLinkState {
  const context = useContext(DashboardLinkContext);
  if (!context) throw new Error('大屏联动组件需要置于 DashboardLinkProvider 内。');
  return context;
}
