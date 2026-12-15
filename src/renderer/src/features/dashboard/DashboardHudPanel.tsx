import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Select, Spin } from 'antd';
import type {
  DashboardDocument,
  DashboardNavItem,
  DashboardSummary,
  DashboardSwitchTarget,
  DashboardWidget
} from '@shared/dashboard';
import { classifyDashboardCompatibilityMode } from '@shared/dashboard-policy';
import type { ReplayFrame } from '@shared/replay';
import type { SimulationRuntimeStatus } from '@shared/simulation';
import type { Id, SceneDocument } from '@shared/types';
import { DashboardHudOverlay } from '../../../../ui/dashboard/DashboardHudOverlay';
import type { DashboardStorage } from '../../../../ui/dashboard/DashboardWorkspace';
import type { DataAdapter } from '../../../../ui/dashboard/data/runtime';
import type { CommandResult } from '../../../../ui/dashboard/extended-widgets';
import type { DashboardTwinSceneHostAdapter } from '../../../../ui/dashboard/linkage';
import { errorText } from '../workspace';

const MAX_PRELOAD_NAV_DOCS = 64;

export interface DashboardHudPanelProps {
  mode: 'hud' | 'split';
  projectId: Id;
  sessionId: string;
  storage: DashboardStorage;
  adapters: Readonly<Record<string, DataAdapter>>;
  sceneDocument: SceneDocument | null;
  activeDashboardId: string | null;
  onActiveDashboardChange(dashboardId: string | null): void;
  hostAdapter: DashboardTwinSceneHostAdapter;
  refreshKey?: number;
  timeCursorUtcMs?: number | null;
  timeRange?: { startUtcMs: number; endUtcMsExclusive: number } | null;
  simulationStatus?: SimulationRuntimeStatus | null;
  replayFrame?: ReplayFrame | null;
  onCommand?: (payload: { widget: DashboardWidget; value: boolean | number }) => Promise<CommandResult>;
  onTimeCursorChange?: (utcMs: number | null) => void;
  onNotice?: (message: string) => void;
  onOpenStudioWorkspace?: () => void;
  onCloseMode(): void;
}

interface SwitchNavIntent {
  dashboardId: string;
  pageId: string | null;
  regionId: string | null;
  seq: number;
}

function buildNavItem(summary: DashboardSummary, loaded?: DashboardDocument): DashboardNavItem {
  return {
    dashboardId: summary.dashboardId,
    name: loaded?.name ?? summary.name,
    revision: loaded?.revision ?? summary.revision,
    ...(loaded ? { themeId: loaded.appearance.themeId, compatibilityMode: classifyDashboardCompatibilityMode(loaded) } : {}),
    ...(loaded?.sceneBinding?.sceneId ? { sceneId: loaded.sceneBinding.sceneId } : {}),
    ...(loaded?.sceneBinding?.groupName ? { groupName: loaded.sceneBinding.groupName } : {}),
    ...(loaded?.sceneBinding?.displayOrder !== undefined ? { displayOrder: loaded.sceneBinding.displayOrder } : {})
  };
}

function sortNavItems(items: readonly DashboardNavItem[], currentSceneId: string | null): DashboardNavItem[] {
  return [...items].sort((a, b) => {
    const aMatch = Boolean(currentSceneId && a.sceneId === currentSceneId);
    const bMatch = Boolean(currentSceneId && b.sceneId === currentSceneId);
    if (aMatch !== bMatch) return aMatch ? -1 : 1;

    const aOrder = typeof a.displayOrder === 'number' && Number.isFinite(a.displayOrder) ? a.displayOrder : Number.MAX_SAFE_INTEGER;
    const bOrder = typeof b.displayOrder === 'number' && Number.isFinite(b.displayOrder) ? b.displayOrder : Number.MAX_SAFE_INTEGER;
    if (aOrder !== bOrder) return aOrder - bOrder;

    return a.name.localeCompare(b.name, 'zh-CN');
  });
}

export function DashboardHudPanel({
  mode,
  projectId,
  sessionId,
  storage,
  adapters,
  sceneDocument,
  activeDashboardId,
  onActiveDashboardChange,
  hostAdapter,
  refreshKey = 0,
  timeCursorUtcMs,
  timeRange,
  simulationStatus,
  replayFrame,
  onCommand,
  onTimeCursorChange,
  onNotice,
  onOpenStudioWorkspace,
  onCloseMode
}: DashboardHudPanelProps) {
  const [list, setList] = useState<DashboardSummary[]>([]);
  const [navMetaById, setNavMetaById] = useState<Record<string, DashboardNavItem>>({});
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [doc, setDoc] = useState<DashboardDocument | null>(null);
  const [docLoading, setDocLoading] = useState(false);
  const [docError, setDocError] = useState<string | null>(null);
  const [wideSplit, setWideSplit] = useState(false);
  const [navIntent, setNavIntent] = useState<SwitchNavIntent | null>(null);

  const activeDashboardIdRef = useRef(activeDashboardId);
  activeDashboardIdRef.current = activeDashboardId;
  const listRef = useRef(list);
  listRef.current = list;
  const currentSceneId = sceneDocument?.sceneId ?? null;
  const currentSceneIdRef = useRef(currentSceneId);
  currentSceneIdRef.current = currentSceneId;
  const prevSceneIdRef = useRef<string | null>(currentSceneId);
  const docCacheRef = useRef<{ scopeKey: string; docs: Map<string, DashboardDocument> }>({
    scopeKey: '',
    docs: new Map()
  });
  const activePageByDashboardRef = useRef<Map<string, string | null>>(new Map());
  const navSeqRef = useRef(0);

  const cacheScopeKey = `${projectId}:${refreshKey}`;

  useEffect(() => {
    let alive = true;
    setListLoading(true);
    setListError(null);
    if (docCacheRef.current.scopeKey !== cacheScopeKey) {
      docCacheRef.current = { scopeKey: cacheScopeKey, docs: new Map() };
    }
    void storage
      .list(projectId)
      .then(async (items) => {
        if (!alive) return;
        setList(items);

        // 并行读取大屏文档元信息（sceneBinding / themeId），缓存以加速零重载切屏
        const metaMap: Record<string, DashboardNavItem> = {};
        for (const item of items) {
          metaMap[item.dashboardId] = buildNavItem(item);
        }
        const preloadTargets = items.slice(0, MAX_PRELOAD_NAV_DOCS);
        const settled = await Promise.allSettled(
          preloadTargets.map((item) => storage.load(projectId, item.dashboardId))
        );
        if (!alive) return;
        settled.forEach((result, index) => {
          const summary = preloadTargets[index];
          if (result.status === 'fulfilled') {
            docCacheRef.current.docs.set(summary.dashboardId, result.value);
            metaMap[summary.dashboardId] = buildNavItem(summary, result.value);
          }
        });
        setNavMetaById(metaMap);

        const sorted = sortNavItems(Object.values(metaMap), currentSceneIdRef.current);
        const currentId = activeDashboardIdRef.current;
        if (sorted.length > 0 && (!currentId || !items.some((item) => item.dashboardId === currentId))) {
          onActiveDashboardChange(sorted[0].dashboardId);
        } else if (items.length === 0 && currentId !== null) {
          onActiveDashboardChange(null);
        }
      })
      .catch((error: unknown) => {
        if (alive) setListError(`大屏目录加载失败：${errorText(error)}`);
      })
      .finally(() => {
        if (alive) setListLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [projectId, storage, onActiveDashboardChange, refreshKey, cacheScopeKey]);

  const navDashboards = useMemo(() => {
    const raw = list.map((item) => navMetaById[item.dashboardId] ?? buildNavItem(item));
    return sortNavItems(raw, currentSceneId);
  }, [list, navMetaById, currentSceneId]);

  // 切换三维场景时，若当前激活大屏显式绑定到其他场景且新场景有专属大屏，自动切换至推荐大屏（不重载 3D）
  useEffect(() => {
    const prevScene = prevSceneIdRef.current;
    prevSceneIdRef.current = currentSceneId;
    if (!currentSceneId || prevScene === currentSceneId || navDashboards.length === 0) return;
    const currentId = activeDashboardIdRef.current;
    const currentMeta = currentId ? navDashboards.find((item) => item.dashboardId === currentId) : null;
    if (currentMeta?.sceneId && currentMeta.sceneId !== currentSceneId) {
      const sceneRecommended = navDashboards.find((item) => item.sceneId === currentSceneId);
      if (sceneRecommended && sceneRecommended.dashboardId !== currentId) {
        setNavIntent(null);
        onActiveDashboardChange(sceneRecommended.dashboardId);
      }
    }
  }, [currentSceneId, navDashboards, onActiveDashboardChange]);

  const effectiveId =
    activeDashboardId && list.some((item) => item.dashboardId === activeDashboardId)
      ? activeDashboardId
      : navDashboards[0]?.dashboardId ?? list[0]?.dashboardId ?? null;

  useEffect(() => {
    if (!effectiveId) {
      setDoc(null);
      setDocError(null);
      return;
    }
    const cached =
      docCacheRef.current.scopeKey === cacheScopeKey ? docCacheRef.current.docs.get(effectiveId) : undefined;
    if (cached) {
      setDoc(cached);
      setDocError(null);
      setDocLoading(false);
      return;
    }
    let alive = true;
    setDocLoading(true);
    setDocError(null);
    void storage
      .load(projectId, effectiveId)
      .then((loaded) => {
        if (!alive) return;
        if (docCacheRef.current.scopeKey === cacheScopeKey) {
          docCacheRef.current.docs.set(effectiveId, loaded);
        }
        setDoc(loaded);
        setNavMetaById((prev) => {
          const summary = listRef.current.find((item) => item.dashboardId === effectiveId) ?? {
            dashboardId: loaded.dashboardId,
            name: loaded.name,
            revision: loaded.revision
          };
          return { ...prev, [effectiveId]: buildNavItem(summary, loaded) };
        });
      })
      .catch((error: unknown) => {
        if (alive) {
          setDoc(null);
          setDocError(`大屏配置读取失败：${errorText(error)}`);
        }
      })
      .finally(() => {
        if (alive) setDocLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [projectId, effectiveId, storage, refreshKey, cacheScopeKey]);

  const handleSwitchDashboard = useCallback(
    (target: DashboardSwitchTarget) => {
      const targetId = target.dashboardId.trim();
      if (!targetId) return;
      if (!listRef.current.some((item) => item.dashboardId === targetId)) {
        onNotice?.('目标大屏不存在或尚未保存，无法切换。');
        return;
      }
      const nextSeq = ++navSeqRef.current;
      if (targetId === effectiveId) {
        const currentPageId = activePageByDashboardRef.current.get(effectiveId) ?? null;
        if (target.pageId && target.pageId !== currentPageId) {
          setNavIntent({
            dashboardId: targetId,
            pageId: target.pageId,
            regionId: target.regionId ?? null,
            seq: nextSeq
          });
        } else if (target.regionId) {
          hostAdapter.switchRegionView(target.regionId);
        }
        return;
      }
      if (target.pageId || target.regionId) {
        setNavIntent({
          dashboardId: targetId,
          pageId: target.pageId ?? null,
          regionId: target.regionId ?? null,
          seq: nextSeq
        });
      } else {
        setNavIntent(null);
      }
      onActiveDashboardChange(targetId);
    },
    [effectiveId, hostAdapter, onActiveDashboardChange, onNotice]
  );

  const handleManualSelectDashboard = useCallback(
    (dashboardId: string) => {
      setNavIntent(null);
      onActiveDashboardChange(dashboardId);
    },
    [onActiveDashboardChange]
  );

  const handleActivePageChange = useCallback(
    (pageId: string | null) => {
      if (effectiveId) {
        activePageByDashboardRef.current.set(effectiveId, pageId);
      }
    },
    [effectiveId]
  );

  const effectiveInitialPageId = useMemo(() => {
    if (!effectiveId) return null;
    if (navIntent && navIntent.dashboardId === effectiveId && navIntent.pageId) {
      return navIntent.pageId;
    }
    return activePageByDashboardRef.current.get(effectiveId) ?? null;
  }, [effectiveId, navIntent]);

  const effectiveInitialRegionId =
    effectiveId && navIntent && navIntent.dashboardId === effectiveId ? navIntent.regionId : null;

  const selectorOptions = useMemo(() => {
    const hasSceneMatches = Boolean(currentSceneId && navDashboards.some((item) => item.sceneId === currentSceneId));
    return navDashboards.map((item) => {
      const tag =
        hasSceneMatches && item.sceneId === currentSceneId
          ? ' · 当前场景'
          : item.groupName
            ? ` · ${item.groupName}`
            : '';
      return {
        value: item.dashboardId,
        label: `${item.name}${tag}`
      };
    });
  }, [currentSceneId, navDashboards]);

  if (mode === 'hud') {
    return (
      <div className="dashboard-hud-shell">
        <div className="dashboard-hud-toolbar" role="toolbar" aria-label="大屏 HUD 控制条">
          <span className="dashboard-hud-badge">HUD 联动</span>
          {navDashboards.length > 0 && (
            <Select
              size="small"
              aria-label="选择联动大屏"
              className="dashboard-hud-select"
              value={effectiveId ?? undefined}
              onChange={handleManualSelectDashboard}
              options={selectorOptions}
            />
          )}
          {onOpenStudioWorkspace && (
            <Button size="small" type="primary" onClick={onOpenStudioWorkspace}>
              大屏编排
            </Button>
          )}
          <Button size="small" onClick={onCloseMode}>
            关闭 HUD
          </Button>
        </div>

        {listLoading || docLoading ? (
          <div className="dashboard-hud-status-pill" role="status">
            <Spin size="small" />
            <span>正在加载联动大屏…</span>
          </div>
        ) : listError || docError ? (
          <div className="dashboard-hud-corner-alert">
            <Alert type="warning" showIcon title={listError ?? docError ?? '大屏加载异常'} />
          </div>
        ) : list.length === 0 ? (
          <div className="dashboard-hud-empty" role="status">
            <strong>暂无已保存大屏</strong>
            <span>可通过大屏编排创建或套用 3D 联动模板。</span>
            {onOpenStudioWorkspace && (
              <Button size="small" type="primary" onClick={onOpenStudioWorkspace}>
                打开大屏编排
              </Button>
            )}
          </div>
        ) : doc ? (
          <div className="dashboard-hud-stage">
            <DashboardHudOverlay
              document={doc}
              projectId={projectId}
              sessionId={sessionId}
              adapters={adapters}
              sceneDocument={sceneDocument}
              hostAdapter={hostAdapter}
              dashboards={navDashboards}
              initialPageId={effectiveInitialPageId}
              initialRegionId={effectiveInitialRegionId}
              onActivePageChange={handleActivePageChange}
              onSwitchDashboard={handleSwitchDashboard}
              showNavigationDock
              timeCursorUtcMs={timeCursorUtcMs}
              timeRange={timeRange}
              simulationStatus={simulationStatus}
              replayFrame={replayFrame}
              onCommand={onCommand}
              onTimeCursorChange={onTimeCursorChange}
              onNotice={onNotice}
            />
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className={`dashboard-split-shell${wideSplit ? ' is-wide' : ''}`}>
      <div className="panel-heading">
        <strong>大屏分屏联动</strong>
        <div className="dashboard-split-actions">
          {navDashboards.length > 0 && (
            <Select
              size="small"
              aria-label="选择分屏大屏"
              className="dashboard-split-select"
              value={effectiveId ?? undefined}
              onChange={handleManualSelectDashboard}
              options={selectorOptions}
            />
          )}
          <Button
            size="small"
            aria-pressed={wideSplit}
            onClick={() => setWideSplit((prev) => !prev)}
          >
            {wideSplit ? '标准宽度' : '加宽画布'}
          </Button>
          {onOpenStudioWorkspace && (
            <Button type="primary" size="small" onClick={onOpenStudioWorkspace}>
              打开大屏编排
            </Button>
          )}
          <Button size="small" onClick={onCloseMode}>
            关闭分屏
          </Button>
        </div>
      </div>

      <div className="dashboard-split-body">
        {listLoading || docLoading ? (
          <div className="dashboard-split-loading" role="status">
            <Spin size="small" />
            <span>正在加载分屏大屏…</span>
          </div>
        ) : listError || docError ? (
          <Alert type="warning" showIcon title={listError ?? docError ?? '大屏加载异常'} />
        ) : list.length === 0 ? (
          <div className="dashboard-split-empty">
            <p className="subtle-text">当前项目尚未保存大屏；点击“打开大屏编排”即可新建或套用仓储孪生模板。</p>
            {onOpenStudioWorkspace && (
              <Button type="primary" size="small" onClick={onOpenStudioWorkspace}>
                打开大屏编排
              </Button>
            )}
          </div>
        ) : doc ? (
          <div className="dashboard-split-stage" data-dashboard-theme={doc.appearance.themeId}>
            <DashboardHudOverlay
              document={doc}
              projectId={projectId}
              sessionId={sessionId}
              adapters={adapters}
              sceneDocument={sceneDocument}
              hostAdapter={hostAdapter}
              dashboards={navDashboards}
              initialPageId={effectiveInitialPageId}
              initialRegionId={effectiveInitialRegionId}
              onActivePageChange={handleActivePageChange}
              onSwitchDashboard={handleSwitchDashboard}
              showNavigationDock={(doc.pages?.length ?? 0) > 0}
              timeCursorUtcMs={timeCursorUtcMs}
              timeRange={timeRange}
              simulationStatus={simulationStatus}
              replayFrame={replayFrame}
              onCommand={onCommand}
              onTimeCursorChange={onTimeCursorChange}
              onNotice={onNotice}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}
