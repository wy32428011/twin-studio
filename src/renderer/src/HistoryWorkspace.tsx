import { useRef, type MutableRefObject } from 'react';
import { App as AntApplication } from 'antd';
import type { DashboardWidget } from '@shared/dashboard';
import type { ReplayFrame } from '@shared/replay';
import type { Id, SceneDocument, SceneListItem } from '@shared/types';
import type { DashboardStorage } from '../../ui/dashboard/DashboardWorkspace';
import type { DataAdapter } from '../../ui/dashboard/data/runtime';
import type { CommandResult } from '../../ui/dashboard/extended-widgets';
import type { DashboardTwinSceneHostAdapter } from '../../ui/dashboard/linkage';
import { useAppStore } from './store/app';
import { DashboardHudPanel } from './features/dashboard/DashboardHudPanel';
import { getRuntime } from './features/editor/runtimeRef';
import {
  HistoryPanel,
  type HistoryPanelControl,
  type HistoryReplaySyncState,
  type HistorySceneSwitchRequest
} from './features/history/HistoryPanel';
import { renderHistoryFrame, type ReplayDisplay } from './features/history/replayScene';
import type { SimulationRingBuffer } from './features/runtime/SimulationRingBuffer';
import type { DashboardPresentationMode, HistoryTarget } from './features/workspace';

export interface HistoryWorkspaceProps {
  projectId: Id;
  sessionId: string;
  historyTarget: HistoryTarget;
  scenes: SceneListItem[];
  sceneDocument: SceneDocument | null;
  runtimeLoading: boolean;
  replayDisplay: MutableRefObject<ReplayDisplay>;
  dashboardMode: DashboardPresentationMode;
  dashboardRefreshKey?: number;
  activeDashboardId: string | null;
  onActiveDashboardChange(dashboardId: string | null): void;
  storage: DashboardStorage;
  adapters: Readonly<Record<string, DataAdapter>>;
  hostAdapter: DashboardTwinSceneHostAdapter;
  layerOverrides?: Readonly<Record<Id, boolean>>;
  simulationRingBuffer: SimulationRingBuffer;
  historySyncState: HistoryReplaySyncState;
  onHistorySyncStateChange(state: HistoryReplaySyncState): void;
  historyControlRef: MutableRefObject<HistoryPanelControl | null>;
  onCommand(payload: { widget: DashboardWidget; value: boolean | number }): Promise<CommandResult>;
  onOpenStudioWorkspace(): void;
  onDashboardModeChange(mode: DashboardPresentationMode): void;
  onSwitchHistory(
    request: HistorySceneSwitchRequest,
    display: ReplayDisplay
  ): Promise<{ frame: ReplayFrame | null; display: ReplayDisplay } | null>;
  onExitHistory(): Promise<void>;
}

export function HistoryWorkspace({
  projectId,
  sessionId,
  historyTarget,
  scenes,
  sceneDocument,
  runtimeLoading,
  replayDisplay,
  dashboardMode,
  dashboardRefreshKey = 0,
  activeDashboardId,
  onActiveDashboardChange,
  storage,
  adapters,
  hostAdapter,
  layerOverrides,
  simulationRingBuffer,
  historySyncState,
  onHistorySyncStateChange,
  historyControlRef,
  onCommand,
  onOpenStudioWorkspace,
  onDashboardModeChange,
  onSwitchHistory,
  onExitHistory
}: HistoryWorkspaceProps) {
  const { message } = AntApplication.useApp();
  const layerOverridesRef = useRef(layerOverrides);
  layerOverridesRef.current = layerOverrides;

  return (
    <>
      {!runtimeLoading && (
        <HistoryPanel
          projectId={projectId}
          sceneId={historyTarget.sceneId}
          sceneName={historyTarget.sceneName}
          scenes={scenes}
          exitLabel={historyTarget.returnTo === 'archive' ? '返回归档' : '返回实时'}
          simulationRingBuffer={simulationRingBuffer}
          controlRef={historyControlRef}
          onReplayStateChange={onHistorySyncStateChange}
          onSwitchScene={async (request) => {
            const result = await onSwitchHistory(request, replayDisplay.current);
            if (!result) return null;
            replayDisplay.current = result.display;
            return { frame: result.frame };
          }}
          onSeek={async (dataset, time, allowCurrentScene, interpolate) => {
            const runtime = getRuntime();
            const current = useAppStore.getState();
            if (!runtime || current.runtimeLoading) throw new Error('三维场景仍在准备，请稍后重新定位。');
            if (runtime.isRenderStopped()) throw new Error('场景渲染已暂停，请先恢复视口。');
            const frame = await renderHistoryFrame(
              runtime,
              dataset,
              time,
              allowCurrentScene,
              historyTarget.currentSceneAvailable ? current.scene : null,
              current.assets,
              replayDisplay.current,
              undefined,
              { interpolate, layerOverrides: layerOverridesRef.current }
            );
            if (runtime.isRenderStopped()) throw new Error('场景渲染已暂停，未确认新的历史画面。');
            current.setRuntimeError(null);
            return frame;
          }}
          onExit={onExitHistory}
        />
      )}

      {dashboardMode === 'hud' && (
        <div className="history-hud-layer">
          <DashboardHudPanel
            mode="hud"
            projectId={projectId}
            sessionId={sessionId}
            storage={storage}
            adapters={adapters}
            sceneDocument={sceneDocument}
            activeDashboardId={activeDashboardId}
            onActiveDashboardChange={onActiveDashboardChange}
            hostAdapter={hostAdapter}
            refreshKey={dashboardRefreshKey}
            timeCursorUtcMs={historySyncState.timeCursorUtcMs}
            timeRange={historySyncState.timeRange}
            replayFrame={historySyncState.frame}
            onCommand={onCommand}
            onTimeCursorChange={(utcMs) => {
              if (utcMs !== null) historyControlRef.current?.seek(utcMs);
            }}
            onNotice={(text) => void message.info(text)}
            onOpenStudioWorkspace={onOpenStudioWorkspace}
            onCloseMode={() => onDashboardModeChange('off')}
          />
        </div>
      )}

      {dashboardMode === 'split' && (
        <aside className="history-split-pane" aria-label="历史大屏分屏联动">
          <DashboardHudPanel
            mode="split"
            projectId={projectId}
            sessionId={sessionId}
            storage={storage}
            adapters={adapters}
            sceneDocument={sceneDocument}
            activeDashboardId={activeDashboardId}
            onActiveDashboardChange={onActiveDashboardChange}
            hostAdapter={hostAdapter}
            refreshKey={dashboardRefreshKey}
            timeCursorUtcMs={historySyncState.timeCursorUtcMs}
            timeRange={historySyncState.timeRange}
            replayFrame={historySyncState.frame}
            onCommand={onCommand}
            onTimeCursorChange={(utcMs) => {
              if (utcMs !== null) historyControlRef.current?.seek(utcMs);
            }}
            onNotice={(text) => void message.info(text)}
            onOpenStudioWorkspace={onOpenStudioWorkspace}
            onCloseMode={() => onDashboardModeChange('off')}
          />
        </aside>
      )}
    </>
  );
}
