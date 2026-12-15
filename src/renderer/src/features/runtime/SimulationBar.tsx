import { useEffect, useRef, useState } from 'react';
import { App as AntApplication, Button, Dropdown, Tag, Tooltip } from 'antd';
import type { MenuProps } from 'antd';
import {
  BugOutlined,
  DatabaseOutlined,
  HistoryOutlined,
  PauseOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  SettingOutlined,
  StepForwardOutlined,
  ThunderboltOutlined,
  WarningOutlined
} from '@ant-design/icons';
import { createDefaultSimulationScenario } from '@shared/simulation';
import type { SceneDocument } from '@shared/types';
import { bridge, mutateScene, unwrap, useAppStore } from '../../store/app';
import { errorText } from '../workspace';
import type { RealtimeState } from './useRealtime';

export interface SimulationBarProps {
  scene: SceneDocument;
  readOnly: boolean;
  dirty: boolean;
  realtime: RealtimeState;
  scenarioOpen: boolean;
  onToggleScenario(): void;
  onEnterHistory?(): void;
}

const SPEED_OPTIONS = [0.5, 1, 2, 4, 8];

export function SimulationBar({
  scene,
  readOnly,
  dirty,
  realtime,
  scenarioOpen,
  onToggleScenario,
  onEnterHistory
}: SimulationBarProps) {
  const { message } = AntApplication.useApp();
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [optimisticSpeed, setOptimisticSpeed] = useState<number | null>(null);
  const actionTailRef = useRef<Promise<void>>(Promise.resolve());
  const actionSeqRef = useRef(0);
  const speedSeqRef = useRef(0);
  const simStatus = realtime.simulationStatus;
  const simStatusRef = useRef(simStatus);
  useEffect(() => {
    simStatusRef.current = simStatus;
  }, [simStatus]);
  const playback = simStatus?.playback ?? 'idle';
  const rules = scene.simulation?.rules ?? [];
  const faults = scene.simulation?.faults ?? [];
  const enabledFaults = faults.filter((fault) => fault.enabled);
  const isRecording = Boolean(simStatus?.recordingActive || realtime.recording);
  const currentSpeed =
    optimisticSpeed ??
    (playback === 'running' || playback === 'paused' ? simStatus?.speed : scene.simulation?.speed) ??
    scene.simulation?.speed ??
    1;
  const simTimeSec = ((simStatus?.simTimeMs ?? 0) / 1000).toFixed(1);
  const tickCount = simStatus?.tickCount ?? 0;

  function runSimAction(name: string, action: () => Promise<unknown>) {
    const seq = ++actionSeqRef.current;
    setBusyAction(name);
    const next = actionTailRef.current
      .catch(() => undefined)
      .then(async () => {
        try {
          await action();
        } catch (error) {
          void message.warning(errorText(error));
        } finally {
          if (actionSeqRef.current === seq) {
            setBusyAction(null);
          }
        }
      });
    actionTailRef.current = next;
    return next;
  }

  function handleQuickFaultTrigger() {
    void runSimAction('fault-quick', async () => {
      const latestScene = useAppStore.getState().scene ?? scene;
      const latestScenario = latestScene.simulation ?? createDefaultSimulationScenario();
      const latestFaults = latestScenario.faults;
      if (!latestFaults.length) {
        void message.info('当前场景暂无故障触发器，请先在仿真编排中添加。');
        return;
      }
      const simBridge = bridge().simulation;
      const latestStatus = simBridge
        ? unwrap(await simBridge.getState(latestScene.projectId, latestScene.sceneId))
        : simStatusRef.current;
      let activeIds = latestStatus?.activeFaultIds ?? [];
      if (!latestStatus || latestStatus.playback === 'idle') {
        if (latestScenario.rules.length === 0) {
          void message.info('当前场景尚无仿真规则，请先添加仿真规则。');
          return;
        }
        const started = await realtime.simulationControls.start(latestScenario);
        simStatusRef.current = started;
        activeIds = started.activeFaultIds;
      }
      const nextToActivate = latestFaults.find((fault) => fault.enabled && !activeIds.includes(fault.faultId));
      const target = nextToActivate ?? latestFaults.find((fault) => activeIds.includes(fault.faultId));
      if (!target) {
        void message.info('没有可用的已启用故障触发器。');
        return;
      }
      const next = await realtime.simulationControls.triggerFault(target.faultId, Boolean(nextToActivate));
      simStatusRef.current = next;
    });
  }

  function handleOneClickRecord() {
    if (readOnly) {
      void message.warning('只读项目不能开启本地历史录制');
      return;
    }
    void runSimAction('record', async () => {
      const current = unwrap(await bridge().history.getSettings(scene.projectId));
      const nextSettings = {
        localEnabled: true,
        recordSimulation: true,
        recordSceneVersions: current.localEnabled ? current.recordSceneVersions : true,
        retentionDays: current.retentionDays
      };
      unwrap(await bridge().history.setSettings(scene.projectId, nextSettings));
      await realtime.refreshHistorySettings();
      void message.success('已启用本地 SQLite 仿真录制');
    });
  }

  function handlePrimaryPlayToggle() {
    const currentPlayback = simStatusRef.current?.playback ?? playback;
    if (currentPlayback === 'running') {
      void runSimAction('pause', async () => {
        simStatusRef.current = await realtime.simulationControls.pause();
      });
      return;
    }
    if (currentPlayback === 'paused') {
      void runSimAction('resume', async () => {
        simStatusRef.current = await realtime.simulationControls.resume();
      });
      return;
    }
    if ((useAppStore.getState().scene?.simulation?.rules ?? rules).length === 0) {
      void message.info('当前场景尚无仿真规则，请先添加或一键生成仿真规则。');
      if (!scenarioOpen) onToggleScenario();
      return;
    }
    void runSimAction('start', async () => {
      const latestScenario = useAppStore.getState().scene?.simulation ?? scene.simulation ?? createDefaultSimulationScenario();
      simStatusRef.current = await realtime.simulationControls.start(latestScenario);
    });
  }

  function handleSpeedChange(nextSpeed: number) {
    const seq = ++speedSeqRef.current;
    setOptimisticSpeed(nextSpeed);
    void runSimAction('speed', async () => {
      try {
        const livePlayback = simStatusRef.current?.playback ?? 'idle';
        if (livePlayback === 'running' || livePlayback === 'paused') {
          simStatusRef.current = await realtime.simulationControls.setSpeed(nextSpeed);
          return;
        }
        if (readOnly) return;
        await mutateScene((draft) => {
          const current = draft.simulation ?? createDefaultSimulationScenario();
          draft.simulation = { ...current, speed: nextSpeed };
        });
      } finally {
        if (speedSeqRef.current === seq) {
          setOptimisticSpeed(null);
        }
      }
    });
  }

  const faultMenu: MenuProps = {
    items: faults.length
      ? faults.map((fault) => {
          const active = simStatus?.activeFaultIds.includes(fault.faultId) ?? false;
          return {
            key: fault.faultId,
            disabled: !fault.enabled && !active,
            label: (
              <span>
                {active ? '解除故障：' : '注入故障：'}
                {fault.name} ({fault.code})
                {!fault.enabled ? ' [未启用]' : ''}
              </span>
            )
          };
        })
      : [
          {
            key: '__empty__',
            disabled: true,
            label: '暂无故障触发器（可在仿真编排中添加）'
          }
        ],
    onClick: ({ key }) => {
      if (key === '__empty__') return;
      void runSimAction('fault', async () => {
        const simBridge = bridge().simulation;
        const latestStatus = simBridge
          ? unwrap(await simBridge.getState(scene.projectId, scene.sceneId))
          : simStatusRef.current;
        let activeIds = latestStatus?.activeFaultIds ?? [];
        if (!latestStatus || latestStatus.playback === 'idle') {
          const latestScene = useAppStore.getState().scene ?? scene;
          const latestScenario = latestScene.simulation ?? createDefaultSimulationScenario();
          if (!latestScenario.rules.length) {
            void message.info('当前场景尚无仿真规则，请先添加仿真规则。');
            return;
          }
          const started = await realtime.simulationControls.start(latestScenario);
          simStatusRef.current = started;
          activeIds = started.activeFaultIds;
        }
        const active = activeIds.includes(key);
        simStatusRef.current = await realtime.simulationControls.triggerFault(key, !active);
      });
    }
  };

  const playbackTag =
    playback === 'running' ? (
      <Tag color="green">仿真运行中</Tag>
    ) : playback === 'paused' ? (
      <Tag color="gold">仿真已暂停</Tag>
    ) : playback === 'error' ? (
      <Tag color="red">仿真异常</Tag>
    ) : (
      <Tag>仿真空闲</Tag>
    );

  return (
    <section className="preview-sim-bar" aria-label="仿真控制条">
      <div className="sim-bar-group">
        {playbackTag}
        <Button
          type="primary"
          size="small"
          loading={busyAction === 'start' || busyAction === 'pause' || busyAction === 'resume'}
          icon={playback === 'running' ? <PauseOutlined /> : <PlayCircleOutlined />}
          onClick={handlePrimaryPlayToggle}
        >
          {playback === 'running' ? '暂停' : playback === 'paused' ? '继续' : '启动仿真'}
        </Button>
        <Button
          size="small"
          icon={<StepForwardOutlined />}
          disabled={playback === 'running' || (playback === 'idle' && rules.length === 0)}
          loading={busyAction === 'step'}
          onClick={() =>
            void runSimAction('step', async () => {
              const res = await realtime.simulationControls.step();
              simStatusRef.current = res.status;
            })
          }
        >
          单步
        </Button>
        <div className="sim-bar-group" role="group" aria-label="仿真倍速">
          {SPEED_OPTIONS.map((value) => (
            <Button
              key={value}
              size="small"
              type={currentSpeed === value ? 'primary' : 'default'}
              aria-pressed={currentSpeed === value}
              onClick={() => handleSpeedChange(value)}
            >
              {value}×
            </Button>
          ))}
        </div>
        <Button
          size="small"
          icon={<ReloadOutlined />}
          disabled={playback === 'idle' && tickCount === 0}
          loading={busyAction === 'reset'}
          onClick={() =>
            void runSimAction('reset', async () => {
              simStatusRef.current = await realtime.simulationControls.reset();
            })
          }
        >
          重置
        </Button>
        <Button
          size="small"
          icon={<ThunderboltOutlined />}
          disabled={enabledFaults.length === 0 && !simStatus?.activeFaultIds.length}
          loading={busyAction === 'fault' || busyAction === 'fault-quick'}
          onClick={handleQuickFaultTrigger}
        >
          触发故障
        </Button>
        <Dropdown menu={faultMenu} trigger={['click']} placement="topLeft">
          <Button size="small" icon={<BugOutlined />} loading={busyAction === 'fault'}>
            故障注入
            {simStatus?.activeFaultIds.length ? ` (${simStatus.activeFaultIds.length})` : ''}
          </Button>
        </Dropdown>
        <Tooltip title={readOnly ? '只读项目不能开启本地 SQLite 录制' : '一键启用本地 SQLite 仿真历史录制'}>
          <Button
            size="small"
            type={isRecording ? 'primary' : 'default'}
            icon={<DatabaseOutlined />}
            disabled={readOnly}
            loading={busyAction === 'record'}
            aria-pressed={isRecording}
            onClick={handleOneClickRecord}
          >
            一键录制
          </Button>
        </Tooltip>
      </div>

      <div className="sim-bar-group">
        <span className="sim-bar-readout">
          T+{simTimeSec}s · Tick #{tickCount}
        </span>
        {isRecording ? (
          <Tag color="blue">SQLite 录制中</Tag>
        ) : scene.simulation?.autoRecord ? (
          <Tag>自动录制就绪</Tag>
        ) : null}
        <Tag color="cyan">缓存 {realtime.ringBufferStats.count} 条</Tag>
        {dirty && (
          <Tooltip title="场景存在未保存对象修改，后台仿真服务将基于最近一次保存的场景文件运行">
            <Tag color="warning" icon={<WarningOutlined />}>
              未保存对象未同步到仿真磁盘快照
            </Tag>
          </Tooltip>
        )}
        {onEnterHistory && (
          <Button size="small" icon={<HistoryOutlined />} onClick={onEnterHistory}>
            回溯
          </Button>
        )}
        <Button
          size="small"
          type={scenarioOpen ? 'primary' : 'default'}
          icon={<SettingOutlined />}
          onClick={onToggleScenario}
        >
          仿真编排 ({rules.length} 规则 / {faults.length} 故障)
        </Button>
      </div>
    </section>
  );
}
