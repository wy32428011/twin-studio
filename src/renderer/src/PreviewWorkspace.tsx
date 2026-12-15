import { useEffect, useState } from 'react';
import { Alert, App as AntApplication, Button, Tag } from 'antd';
import type { DashboardWidget } from '@shared/dashboard';
import type { ModelScriptStatus } from '@engine/ModelScript';
import type { Id, SceneDocument } from '@shared/types';
import type { DashboardStorage } from '../../ui/dashboard/DashboardWorkspace';
import type { DataAdapter } from '../../ui/dashboard/data/runtime';
import type { CommandResult } from '../../ui/dashboard/extended-widgets';
import type { DashboardTwinSceneHostAdapter } from '../../ui/dashboard/linkage';
import { DashboardHudPanel } from './features/dashboard/DashboardHudPanel';
import { SimulationBar } from './features/runtime/SimulationBar';
import { SimulationScenarioPanel } from './features/runtime/SimulationScenarioPanel';
import type { RealtimeState } from './features/runtime/useRealtime';
import type { DashboardPresentationMode } from './features/workspace';

export interface PreviewWorkspaceProps {
  projectId: Id;
  sessionId: string;
  readOnly: boolean;
  dirty: boolean;
  scene: SceneDocument;
  realtime: RealtimeState;
  dashboardMode: DashboardPresentationMode;
  dashboardRefreshKey?: number;
  activeDashboardId: string | null;
  onActiveDashboardChange(dashboardId: string | null): void;
  storage: DashboardStorage;
  adapters: Readonly<Record<string, DataAdapter>>;
  hostAdapter: DashboardTwinSceneHostAdapter;
  onCommand(payload: { widget: DashboardWidget; value: boolean | number }): Promise<CommandResult>;
  onOpenStudioWorkspace(): void;
  onDashboardModeChange(mode: DashboardPresentationMode): void;
  onAuthorizeScript(script: ModelScriptStatus): void;
  onEnterHistory?: () => void;
}

export function PreviewWorkspace({
  projectId,
  sessionId,
  readOnly,
  dirty,
  scene,
  realtime,
  dashboardMode,
  dashboardRefreshKey = 0,
  activeDashboardId,
  onActiveDashboardChange,
  storage,
  adapters,
  hostAdapter,
  onCommand,
  onOpenStudioWorkspace,
  onDashboardModeChange,
  onAuthorizeScript,
  onEnterHistory
}: PreviewWorkspaceProps) {
  const { message } = AntApplication.useApp();
  const [scenarioOpen, setScenarioOpen] = useState(false);

  useEffect(() => {
    setScenarioOpen(false);
  }, [scene.sceneId]);

  const unauthorizedScripts = realtime.scripts.filter((script) => !script.authorized);
  const hudVisible = dashboardMode === 'hud' || dashboardMode === 'studio';
  const hasHudAlert = hudVisible && (unauthorizedScripts.length > 0 || Boolean(realtime.error));

  return (
    <>
      <div className={hasHudAlert ? 'preview-viewport-overlay is-hud-alert' : 'preview-viewport-overlay'}>
        {hudVisible ? (
          unauthorizedScripts.length > 0 || realtime.error ? (
            <div className="live-overlay">
              {realtime.error && (
                <section className="live-card">
                  <Alert type="warning" showIcon title={realtime.error} />
                </section>
              )}
              {unauthorizedScripts.length > 0 && (
                <section className="live-card">
                  <h3>待授权模型参数脚本</h3>
                  {unauthorizedScripts.map((script) => (
                    <div className="live-device" key={script.entityId}>
                      <strong>
                        {script.entityName} · {script.scriptName}
                      </strong>
                      <p>{script.message}</p>
                      <Button
                        size="small"
                        disabled={script.state === 'loading' || !script.sha256}
                        onClick={() => onAuthorizeScript(script)}
                      >
                        授权并启用
                      </Button>
                    </div>
                  ))}
                </section>
              )}
            </div>
          ) : null
        ) : (
          <div className="live-overlay">
            <section className="live-card">
              <h3>运行预览</h3>
              <div className="live-tags">
                <Tag color={realtime.status?.state === 'connected' ? 'blue' : undefined}>
                  {realtime.status?.state === 'connected'
                    ? 'MQTT 已连接'
                    : realtime.status?.state === 'connecting' || realtime.status?.state === 'reconnecting'
                      ? '连接中'
                      : '未连接'}
                </Tag>
                {(scene.mqtt.simulator.enabled || realtime.simulationStatus?.playback === 'running' || realtime.simulationStatus?.playback === 'paused') && (
                  <Tag color={realtime.simulationActive ? 'gold' : undefined}>
                    {realtime.simulationStatus?.playback === 'paused'
                      ? '仿真已暂停'
                      : realtime.simulationActive
                        ? '本地模拟运行中'
                        : '本地模拟未启动'}
                  </Tag>
                )}
                {realtime.recording && <Tag>本地记录已启用（可能中断）</Tag>}
              </div>
              <p>{realtime.status?.message ?? '运行状态不会更改编辑态场景。'}</p>
              {realtime.error && <Alert type="warning" showIcon title={realtime.error} />}
              {(realtime.simulationStatus?.activeFaults.length ?? 0) > 0 && (
                <div className="live-faults">
                  {realtime.simulationStatus!.activeFaults.map((fault) => (
                    <Alert
                      key={fault.faultId}
                      type={fault.severity === 'error' ? 'error' : 'warning'}
                      showIcon
                      title={`${fault.code} (${fault.faultType})`}
                      description={fault.message}
                    />
                  ))}
                </div>
              )}
            </section>

            <section className="live-card live-devices">
              <h3>设备观测</h3>
              {realtime.devices.length ? (
                realtime.devices.map(({ key, observation, expired, conflicting }) => (
                  <div className="live-device" key={key}>
                    <strong>{observation.deviceId}</strong>
                    <Tag className="live-device-tag" color={observation.sourceKind === 'simulation' ? 'gold' : undefined}>
                      {observation.sourceKind === 'simulation' ? '模拟' : '来源未验证'}
                    </Tag>
                    <p>
                      状态：
                      {observation.state === undefined
                        ? '未知'
                        : typeof observation.state === 'string'
                          ? observation.state
                          : JSON.stringify(observation.state)}
                    </p>
                    <p className="subtle-text">
                      {conflicting
                        ? '来源或同一时点观测冲突，不驱动对象'
                        : expired
                          ? '仅为最后观测，当前状态未知'
                          : '在配置的有效期内'}
                      {observation.eventTimeUtcMs === null
                        ? '；事件时间未知'
                        : observation.eventTimeUtcMs > observation.receivedTimeUtcMs
                          ? '；来源时钟异常'
                          : ''}
                    </p>
                  </div>
                ))
              ) : (
                <p>尚未收到设备观测。</p>
              )}
            </section>

            {realtime.scripts.length > 0 && (
              <section className="live-card">
                <h3>模型参数脚本</h3>
                {realtime.scripts.map((script) => (
                  <div className="live-device" key={script.entityId}>
                    <strong>
                      {script.entityName} · {script.scriptName}
                    </strong>
                    <p>{script.message}</p>
                    {script.authorized ? (
                      <Button size="small" onClick={() => realtime.disableScript(script.entityId)}>
                        撤销授权
                      </Button>
                    ) : (
                      <Button
                        size="small"
                        disabled={script.state === 'loading' || !script.sha256}
                        onClick={() => onAuthorizeScript(script)}
                      >
                        授权并启用
                      </Button>
                    )}
                  </div>
                ))}
              </section>
            )}
          </div>
        )}
      </div>

      {dashboardMode === 'hud' && (
        <div className="preview-hud-layer">
          <DashboardHudPanel
            mode="hud"
            projectId={projectId}
            sessionId={sessionId}
            storage={storage}
            adapters={adapters}
            sceneDocument={scene}
            activeDashboardId={activeDashboardId}
            onActiveDashboardChange={onActiveDashboardChange}
            hostAdapter={hostAdapter}
            refreshKey={dashboardRefreshKey}
            simulationStatus={realtime.simulationStatus}
            onCommand={onCommand}
            onNotice={(text) => void message.info(text)}
            onOpenStudioWorkspace={onOpenStudioWorkspace}
            onCloseMode={() => onDashboardModeChange('off')}
          />
        </div>
      )}

      {dashboardMode === 'split' && (
        <aside className="preview-split-pane" aria-label="分屏大屏联动">
          <DashboardHudPanel
            mode="split"
            projectId={projectId}
            sessionId={sessionId}
            storage={storage}
            adapters={adapters}
            sceneDocument={scene}
            activeDashboardId={activeDashboardId}
            onActiveDashboardChange={onActiveDashboardChange}
            hostAdapter={hostAdapter}
            refreshKey={dashboardRefreshKey}
            simulationStatus={realtime.simulationStatus}
            onCommand={onCommand}
            onNotice={(text) => void message.info(text)}
            onOpenStudioWorkspace={onOpenStudioWorkspace}
            onCloseMode={() => onDashboardModeChange('off')}
          />
        </aside>
      )}

      <SimulationBar
        scene={scene}
        readOnly={readOnly}
        dirty={dirty}
        realtime={realtime}
        scenarioOpen={scenarioOpen}
        onToggleScenario={() => setScenarioOpen((value) => !value)}
        onEnterHistory={onEnterHistory}
      />

      <SimulationScenarioPanel
        open={scenarioOpen}
        scene={scene}
        readOnly={readOnly}
        realtime={realtime}
        onClose={() => setScenarioOpen(false)}
      />
    </>
  );
}
