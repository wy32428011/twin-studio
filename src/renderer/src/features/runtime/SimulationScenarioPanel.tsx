import { useEffect, useState } from 'react';
import { Alert, App as AntApplication, Button, Drawer, Input, InputNumber, Select, Space, Switch, Tag } from 'antd';
import { DeleteOutlined, PlusOutlined, ThunderboltOutlined } from '@ant-design/icons';
import {
  SimulationScenarioSchema,
  createDefaultSimulationScenario,
  type SimulationFaultTrigger,
  type SimulationRule,
  type SimulationScenario
} from '@shared/simulation';
import type { SceneDocument, SceneEntity } from '@shared/types';
import { WarehouseProfileSchema } from '@shared/warehouse';
import { mutateScene, useAppStore } from '../../store/app';
import { errorText } from '../workspace';
import type { RealtimeState } from './useRealtime';

export interface SimulationScenarioPanelProps {
  open: boolean;
  scene: SceneDocument;
  readOnly: boolean;
  realtime: RealtimeState;
  onClose(): void;
}

const RULE_KIND_OPTIONS: Array<{ value: SimulationRule['kind']; label: string }> = [
  { value: 'agv-path', label: 'AGV / 机器人路径' },
  { value: 'conveyor-flow', label: '输送线货流' },
  { value: 'scanner-gate', label: '扫描门禁吞吐' },
  { value: 'tank-level', label: '储罐液位变化' },
  { value: 'rack-occupancy', label: '货架占用率' },
  { value: 'server-rack-load', label: '机柜负载与温控' }
];

const FAULT_TYPE_OPTIONS: Array<{ value: SimulationFaultTrigger['faultType']; label: string }> = [
  { value: 'jam', label: '堵转 / 卡阻 (jam)' },
  { value: 'overheat', label: '过温 (overheat)' },
  { value: 'offline', label: '离线 (offline)' },
  { value: 'overload', label: '过载 (overload)' },
  { value: 'sensor-drift', label: '传感漂移 (sensor-drift)' },
  { value: 'custom', label: '自定义 (custom)' }
];

const NON_SIM_ENTITY_KINDS = new Set([
  'ambient-light',
  'directional-light',
  'point-light',
  'spot-light',
  'hemisphere-light',
  'rect-area-light',
  'patrol-route',
  'poi',
  'location-marker'
]);

function createRuleTemplate(
  kind: SimulationRule['kind'],
  entityId: string,
  deviceId: string,
  name: string,
  extras?: {
    routeEntityId?: string;
    generatorEntityId?: string;
    conveyorRuleId?: string;
    waypoints?: [number, number, number][];
  }
): SimulationRule {
  const ruleId = crypto.randomUUID();
  switch (kind) {
    case 'agv-path':
      return {
        ruleId,
        name,
        enabled: true,
        kind: 'agv-path',
        entityId,
        deviceId,
        ...(extras?.routeEntityId ? { routeEntityId: extras.routeEntityId } : {}),
        ...(extras?.waypoints ? { waypoints: extras.waypoints } : !extras?.routeEntityId ? { waypoints: [[0, 0, 0], [4, 0, 0]] } : {}),
        speedMps: 1.8,
        loop: true,
        batteryDrainPerMeter: 0.05
      };
    case 'conveyor-flow':
      return {
        ruleId,
        name,
        enabled: true,
        kind: 'conveyor-flow',
        entityId,
        deviceId,
        ...(extras?.generatorEntityId ? { generatorEntityId: extras.generatorEntityId } : {}),
        speedMps: 1.2,
        spawnIntervalMs: 1200,
        maxItems: 12,
        lengthMeters: 6
      };
    case 'scanner-gate':
      return {
        ruleId,
        name,
        enabled: true,
        kind: 'scanner-gate',
        entityId,
        deviceId,
        ...(extras?.conveyorRuleId ? { conveyorRuleId: extras.conveyorRuleId } : {}),
        throughputPerMin: 60,
        rejectRate: 0.05
      };
    case 'tank-level':
      return {
        ruleId,
        name,
        enabled: true,
        kind: 'tank-level',
        entityId,
        deviceId,
        initialLevelPct: 60,
        inflowPctPerSec: 1.5,
        outflowPctPerSec: 1.0,
        highAlarmPct: 90,
        lowAlarmPct: 15
      };
    case 'rack-occupancy':
      return {
        ruleId,
        name,
        enabled: true,
        kind: 'rack-occupancy',
        entityId,
        deviceId,
        totalSlots: 48,
        initialOccupiedSlots: 24,
        turnoverPerMin: 8,
        highOccupancyAlarmPct: 90
      };
    case 'server-rack-load':
      return {
        ruleId,
        name,
        enabled: true,
        kind: 'server-rack-load',
        entityId,
        deviceId,
        baseCpuPct: 48,
        baseTempC: 32,
        powerKw: 8.5,
        thermalAlarmC: 72,
        doorOpenOnAlarm: true
      };
  }
}

function defaultDeviceIdForEntity(scene: SceneDocument, entity: SceneEntity, index: number): string {
  const binding = scene.mqtt.bindings.find((item) => item.entityId === entity.entityId);
  if (binding?.deviceId.trim()) return binding.deviceId.trim();
  return `${entity.kind}-${index + 1}`;
}

function trimScenarioStrings(scenario: SimulationScenario): SimulationScenario {
  return {
    ...scenario,
    rules: scenario.rules.map((rule) => ({
      ...rule,
      name: rule.name.trim(),
      deviceId: rule.deviceId.trim()
    })),
    faults: scenario.faults.map((fault) => ({
      ...fault,
      name: fault.name.trim(),
      code: fault.code.trim(),
      message: fault.message.trim()
    }))
  };
}

export function SimulationScenarioPanel({
  open,
  scene,
  readOnly,
  realtime,
  onClose
}: SimulationScenarioPanelProps) {
  const { message } = AntApplication.useApp();
  const [draft, setDraft] = useState<SimulationScenario>(() =>
    structuredClone(scene.simulation ?? createDefaultSimulationScenario())
  );
  const [saving, setSaving] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [newRuleKind, setNewRuleKind] = useState<SimulationRule['kind']>('agv-path');

  useEffect(() => {
    if (open) {
      setDraft(structuredClone(scene.simulation ?? createDefaultSimulationScenario()));
      setValidationError(null);
    }
  }, [open, scene.sceneId, scene.simulation]);

  const entityChoices = scene.entities.filter((e) => !NON_SIM_ENTITY_KINDS.has(e.kind));
  const entityOptions = entityChoices.map((e) => ({ value: e.entityId, label: e.name }));
  const routeOptions = scene.entities
    .filter((e) => e.kind === 'patrol-route')
    .map((e) => ({ value: e.entityId, label: e.name }));
  const generatorOptions = scene.entities
    .filter((e) => e.kind === 'model-generator')
    .map((e) => ({ value: e.entityId, label: e.name }));

  function updateRule(index: number, nextRule: SimulationRule) {
    setDraft((prev) => ({
      ...prev,
      rules: prev.rules.map((item, i) => (i === index ? nextRule : item))
    }));
    setValidationError(null);
  }

  function removeRule(ruleId: string) {
    setDraft((prev) => ({
      ...prev,
      rules: prev.rules
        .filter((item) => item.ruleId !== ruleId)
        .map((item) =>
          item.kind === 'scanner-gate' && item.conveyorRuleId === ruleId
            ? { ...item, conveyorRuleId: undefined }
            : item
        ),
      faults: prev.faults.map((f) => (f.targetRuleId === ruleId ? { ...f, targetRuleId: undefined } : f))
    }));
    setValidationError(null);
  }

  function addRule() {
    const firstEntity = entityChoices[0] ?? scene.entities[0];
    if (!firstEntity) {
      void message.warning('当前场景没有可绑定仿真的对象。');
      return;
    }
    const index = draft.rules.length;
    const devId = defaultDeviceIdForEntity(scene, firstEntity, index);
    const label = `${firstEntity.name} 规则 ${index + 1}`;
    const conveyorRule = draft.rules.find((r) => r.kind === 'conveyor-flow');
    const rule = createRuleTemplate(newRuleKind, firstEntity.entityId, devId, label, {
      ...(newRuleKind === 'agv-path' && routeOptions[0] ? { routeEntityId: routeOptions[0].value } : {}),
      ...(newRuleKind === 'conveyor-flow' && generatorOptions[0] ? { generatorEntityId: generatorOptions[0].value } : {}),
      ...(newRuleKind === 'scanner-gate' && conveyorRule ? { conveyorRuleId: conveyorRule.ruleId } : {})
    });
    setDraft((prev) => ({ ...prev, enabled: true, rules: [...prev.rules, rule] }));
    setValidationError(null);
  }

  function generateFromWarehouse() {
    const existingEntityIds = new Set(draft.rules.map((r) => r.entityId));
    const generated: SimulationRule[] = [];
    let conveyorRuleId: string | undefined = draft.rules.find((r) => r.kind === 'conveyor-flow')?.ruleId;
    const firstRouteId = routeOptions[0]?.value;
    const firstGenId = generatorOptions[0]?.value;

    entityChoices.forEach((entity, idx) => {
      if (existingEntityIds.has(entity.entityId) || entity.kind === 'model-generator') return;
      const parsedWarehouse = entity.parameters.warehouse
        ? WarehouseProfileSchema.safeParse(entity.parameters.warehouse)
        : null;
      const profile = parsedWarehouse?.success ? parsedWarehouse.data : null;
      const devId = defaultDeviceIdForEntity(scene, entity, draft.rules.length + idx);

      if (profile?.category === 'robot-agv') {
        const p = entity.transform.position;
        generated.push(
          createRuleTemplate('agv-path', entity.entityId, devId, `${entity.name} 运动`, {
            ...(firstRouteId ? { routeEntityId: firstRouteId } : { waypoints: [p, [p[0] + 4, p[1], p[2]]] })
          })
        );
      } else if (profile?.category === 'conveyor-sorter') {
        const rule = createRuleTemplate('conveyor-flow', entity.entityId, devId, `${entity.name} 货流`, {
          ...(firstGenId ? { generatorEntityId: firstGenId } : {})
        });
        conveyorRuleId ??= rule.ruleId;
        generated.push(rule);
      } else if (profile?.category === 'sensor-gate') {
        generated.push(
          createRuleTemplate('scanner-gate', entity.entityId, devId, `${entity.name} 扫描`, {
            ...(conveyorRuleId ? { conveyorRuleId } : {})
          })
        );
      } else if (profile?.category === 'rack-storage') {
        generated.push(createRuleTemplate('rack-occupancy', entity.entityId, devId, `${entity.name} 仓位`));
      } else if (profile?.category === 'facility-infra' && profile.subType === 'tank') {
        generated.push(createRuleTemplate('tank-level', entity.entityId, devId, `${entity.name} 液位`));
      } else if (profile?.category === 'facility-infra' && profile.subType === 'server-rack') {
        generated.push(createRuleTemplate('server-rack-load', entity.entityId, devId, `${entity.name} 负载`));
      }
    });

    if (generated.length === 0) {
      void message.info('没有可新增生成规则的仓储实体（已有规则或未配置仓储属性）。');
      return;
    }
    setDraft((prev) => ({
      ...prev,
      enabled: true,
      rules: [...prev.rules, ...generated]
    }));
    setValidationError(null);
    void message.success(`已生成 ${generated.length} 条仓储仿真规则`);
  }

  function addFault() {
    const firstRule = draft.rules[0];
    const fault: SimulationFaultTrigger = {
      faultId: crypto.randomUUID(),
      name: `故障触发 ${draft.faults.length + 1}`,
      enabled: true,
      ...(firstRule ? { targetRuleId: firstRule.ruleId, targetEntityId: firstRule.entityId } : {}),
      faultType: 'jam',
      severity: 'error',
      code: `FAULT_${draft.faults.length + 1}`,
      message: '设备异常告警'
    };
    setDraft((prev) => ({ ...prev, faults: [...prev.faults, fault] }));
    setValidationError(null);
  }

  function updateFault(index: number, nextFault: SimulationFaultTrigger) {
    setDraft((prev) => ({
      ...prev,
      faults: prev.faults.map((item, i) => (i === index ? nextFault : item))
    }));
    setValidationError(null);
  }

  function removeFault(faultId: string) {
    setDraft((prev) => ({
      ...prev,
      faults: prev.faults.filter((item) => item.faultId !== faultId)
    }));
    setValidationError(null);
  }

  async function applyScenario() {
    if (readOnly) return;
    const trimmed = trimScenarioStrings(draft);
    const parsed = SimulationScenarioSchema.safeParse(trimmed);
    if (!parsed.success) {
      setValidationError(parsed.error.issues.map((issue) => issue.message).join('；'));
      return;
    }
    setSaving(true);
    setValidationError(null);
    try {
      await mutateScene((doc) => {
        doc.simulation = parsed.data;
      });
      await realtime.simulationControls.updateScenario(parsed.data);
      setDraft(structuredClone(parsed.data));
      void message.success('仿真编排已应用到当前场景（如已修改，别忘了返回编辑保存场景文件）');
    } catch (error) {
      const text = errorText(error);
      setValidationError(text);
      void message.error(text);
    } finally {
      setSaving(false);
    }
  }

  const theme = useAppStore((state) => state.theme);
  const conveyorRules = draft.rules.filter((r) => r.kind === 'conveyor-flow');

  return (
    <Drawer
      rootClassName={`sim-scenario-drawer theme-${theme}`}
      title="仿真场景编排"
      placement="right"
      size={480}
      mask={false}
      open={open}
      onClose={onClose}
      destroyOnHidden
      extra={
        <Space>
          <Button size="small" onClick={onClose}>
            关闭
          </Button>
          <Button size="small" type="primary" loading={saving} disabled={readOnly} onClick={() => void applyScenario()}>
            应用到场景
          </Button>
        </Space>
      }
    >
      <div className="sim-scenario-drawer-body">
        {readOnly && <Alert type="warning" showIcon title="只读项目不支持修改仿真编排" />}
        {validationError && <Alert type="error" showIcon title="仿真配置校验未通过" description={validationError} />}

        <section className="sim-scenario-section">
          <strong>全局仿真配置</strong>
          <div className="sim-scenario-row">
            <span>进入预览自动启动仿真</span>
            <Switch
              size="small"
              disabled={readOnly}
              checked={Boolean(draft.autoStart)}
              onChange={(checked) =>
                setDraft((prev) => ({
                  ...prev,
                  autoStart: checked,
                  ...(checked ? { enabled: true } : {})
                }))
              }
            />
          </div>
          <div className="sim-scenario-row">
            <span>自动开启本地 SQLite 历史录制</span>
            <Switch
              size="small"
              disabled={readOnly}
              checked={draft.autoRecord}
              onChange={(checked) => setDraft((prev) => ({ ...prev, autoRecord: checked }))}
            />
          </div>
          <div className="sim-scenario-grid">
            <label className="sim-scenario-field">
              <span>默认倍速</span>
              <InputNumber
                size="small"
                min={0.1}
                max={100}
                step={0.5}
                disabled={readOnly}
                value={draft.speed}
                onChange={(val) => {
                  if (typeof val === 'number' && Number.isFinite(val)) {
                    setDraft((prev) => ({ ...prev, speed: val }));
                  }
                }}
              />
            </label>
            <label className="sim-scenario-field">
              <span>采样周期 (ms)</span>
              <InputNumber
                size="small"
                min={50}
                max={60_000}
                step={50}
                precision={0}
                disabled={readOnly}
                value={draft.tickIntervalMs}
                onChange={(val) => {
                  if (typeof val === 'number' && Number.isFinite(val)) {
                    setDraft((prev) => ({ ...prev, tickIntervalMs: Math.round(val) }));
                  }
                }}
              />
            </label>
          </div>
        </section>

        <section className="sim-scenario-section">
          <div className="sim-scenario-row">
            <strong>实体仿真规则 ({draft.rules.length})</strong>
            <Button
              size="small"
              icon={<ThunderboltOutlined />}
              disabled={readOnly || entityChoices.length === 0}
              onClick={generateFromWarehouse}
            >
              从场景仓储实体一键生成
            </Button>
          </div>

          <div className="sim-scenario-row">
            <Select<SimulationRule['kind']>
              size="small"
              style={{ flex: 1 }}
              aria-label="新增仿真规则类型"
              value={newRuleKind}
              disabled={readOnly}
              onChange={setNewRuleKind}
              options={RULE_KIND_OPTIONS}
            />
            <Button size="small" icon={<PlusOutlined />} disabled={readOnly} onClick={addRule}>
              添加规则
            </Button>
          </div>

          {draft.rules.map((rule, index) => (
            <div className="sim-scenario-card" key={rule.ruleId}>
              <div className="sim-scenario-card-header">
                <Tag color="blue">{RULE_KIND_OPTIONS.find((k) => k.value === rule.kind)?.label ?? rule.kind}</Tag>
                <Space size={6}>
                  <Switch
                    size="small"
                    disabled={readOnly}
                    checked={rule.enabled}
                    onChange={(enabled) => updateRule(index, { ...rule, enabled })}
                  />
                  <Button
                    size="small"
                    type="text"
                    danger
                    aria-label="删除规则"
                    icon={<DeleteOutlined />}
                    disabled={readOnly}
                    onClick={() => removeRule(rule.ruleId)}
                  />
                </Space>
              </div>

              <div className="sim-scenario-grid">
                <label className="sim-scenario-field">
                  <span>规则名称</span>
                  <Input
                    size="small"
                    disabled={readOnly}
                    value={rule.name}
                    onChange={(e) => updateRule(index, { ...rule, name: e.target.value })}
                    onBlur={(e) => updateRule(index, { ...rule, name: e.target.value.trim() })}
                  />
                </label>
                <label className="sim-scenario-field">
                  <span>设备标识 (deviceId)</span>
                  <Input
                    size="small"
                    disabled={readOnly}
                    value={rule.deviceId}
                    onChange={(e) => updateRule(index, { ...rule, deviceId: e.target.value })}
                    onBlur={(e) => updateRule(index, { ...rule, deviceId: e.target.value.trim() })}
                  />
                </label>
              </div>

              <label className="sim-scenario-field">
                <span>绑定三维实体</span>
                <Select
                  size="small"
                  disabled={readOnly}
                  value={rule.entityId}
                  options={entityOptions}
                  onChange={(entityId) => updateRule(index, { ...rule, entityId })}
                />
              </label>

              {rule.kind === 'agv-path' && (
                <div className="sim-scenario-grid">
                  <label className="sim-scenario-field">
                    <span>巡检路径实体</span>
                    <Select
                      size="small"
                      allowClear
                      disabled={readOnly}
                      value={rule.routeEntityId}
                      options={routeOptions}
                      onChange={(routeEntityId) =>
                        updateRule(index, {
                          ...rule,
                          routeEntityId: routeEntityId || undefined,
                          waypoints: routeEntityId ? undefined : rule.waypoints ?? [[0, 0, 0], [4, 0, 0]]
                        })
                      }
                    />
                  </label>
                  <label className="sim-scenario-field">
                    <span>速度 (m/s)</span>
                    <InputNumber
                      size="small"
                      min={0.1}
                      max={100}
                      step={0.2}
                      disabled={readOnly}
                      value={rule.speedMps}
                      onChange={(val) => typeof val === 'number' && updateRule(index, { ...rule, speedMps: val })}
                    />
                  </label>
                  <div className="sim-scenario-row">
                    <span>循环路径</span>
                    <Switch
                      size="small"
                      disabled={readOnly}
                      checked={rule.loop}
                      onChange={(loop) => updateRule(index, { ...rule, loop })}
                    />
                  </div>
                </div>
              )}

              {rule.kind === 'conveyor-flow' && (
                <div className="sim-scenario-grid">
                  <label className="sim-scenario-field">
                    <span>关联模型生成器</span>
                    <Select
                      size="small"
                      allowClear
                      disabled={readOnly}
                      value={rule.generatorEntityId}
                      options={generatorOptions}
                      onChange={(generatorEntityId) =>
                        updateRule(index, { ...rule, generatorEntityId: generatorEntityId || undefined })
                      }
                    />
                  </label>
                  <label className="sim-scenario-field">
                    <span>传送带速度 (m/s)</span>
                    <InputNumber
                      size="small"
                      min={0.1}
                      max={50}
                      step={0.2}
                      disabled={readOnly}
                      value={rule.speedMps}
                      onChange={(val) => typeof val === 'number' && updateRule(index, { ...rule, speedMps: val })}
                    />
                  </label>
                  <label className="sim-scenario-field">
                    <span>生成间隔 (ms)</span>
                    <InputNumber
                      size="small"
                      min={100}
                      max={300_000}
                      step={100}
                      precision={0}
                      disabled={readOnly}
                      value={rule.spawnIntervalMs}
                      onChange={(val) =>
                        typeof val === 'number' && updateRule(index, { ...rule, spawnIntervalMs: Math.round(val) })
                      }
                    />
                  </label>
                  <label className="sim-scenario-field">
                    <span>最大货物数</span>
                    <InputNumber
                      size="small"
                      min={1}
                      max={200}
                      precision={0}
                      disabled={readOnly}
                      value={rule.maxItems}
                      onChange={(val) =>
                        typeof val === 'number' && updateRule(index, { ...rule, maxItems: Math.round(val) })
                      }
                    />
                  </label>
                </div>
              )}

              {rule.kind === 'scanner-gate' && (
                <div className="sim-scenario-grid">
                  <label className="sim-scenario-field">
                    <span>关联输送线规则</span>
                    <Select
                      size="small"
                      allowClear
                      disabled={readOnly}
                      value={rule.conveyorRuleId}
                      options={conveyorRules.map((c) => ({ value: c.ruleId, label: c.name }))}
                      onChange={(conveyorRuleId) =>
                        updateRule(index, { ...rule, conveyorRuleId: conveyorRuleId || undefined })
                      }
                    />
                  </label>
                  <label className="sim-scenario-field">
                    <span>吞吐率 (件/分)</span>
                    <InputNumber
                      size="small"
                      min={0}
                      max={10_000}
                      disabled={readOnly}
                      value={rule.throughputPerMin}
                      onChange={(val) =>
                        typeof val === 'number' && updateRule(index, { ...rule, throughputPerMin: val })
                      }
                    />
                  </label>
                  <label className="sim-scenario-field">
                    <span>剔除率 (0~1)</span>
                    <InputNumber
                      size="small"
                      min={0}
                      max={1}
                      step={0.01}
                      disabled={readOnly}
                      value={rule.rejectRate}
                      onChange={(val) => typeof val === 'number' && updateRule(index, { ...rule, rejectRate: val })}
                    />
                  </label>
                </div>
              )}

              {rule.kind === 'tank-level' && (
                <div className="sim-scenario-grid">
                  <label className="sim-scenario-field">
                    <span>初始液位 (%)</span>
                    <InputNumber
                      size="small"
                      min={0}
                      max={100}
                      disabled={readOnly}
                      value={rule.initialLevelPct}
                      onChange={(val) =>
                        typeof val === 'number' && updateRule(index, { ...rule, initialLevelPct: val })
                      }
                    />
                  </label>
                  <label className="sim-scenario-field">
                    <span>进液速率 (%/s)</span>
                    <InputNumber
                      size="small"
                      min={-100}
                      max={100}
                      step={0.5}
                      disabled={readOnly}
                      value={rule.inflowPctPerSec}
                      onChange={(val) =>
                        typeof val === 'number' && updateRule(index, { ...rule, inflowPctPerSec: val })
                      }
                    />
                  </label>
                  <label className="sim-scenario-field">
                    <span>出液速率 (%/s)</span>
                    <InputNumber
                      size="small"
                      min={-100}
                      max={100}
                      step={0.5}
                      disabled={readOnly}
                      value={rule.outflowPctPerSec}
                      onChange={(val) =>
                        typeof val === 'number' && updateRule(index, { ...rule, outflowPctPerSec: val })
                      }
                    />
                  </label>
                  <label className="sim-scenario-field">
                    <span>低/高告警阈值 (%)</span>
                    <Space size={4}>
                      <InputNumber
                        size="small"
                        min={0}
                        max={100}
                        disabled={readOnly}
                        value={rule.lowAlarmPct}
                        onChange={(val) =>
                          updateRule(index, { ...rule, lowAlarmPct: typeof val === 'number' ? val : undefined })
                        }
                      />
                      <InputNumber
                        size="small"
                        min={0}
                        max={100}
                        disabled={readOnly}
                        value={rule.highAlarmPct}
                        onChange={(val) =>
                          updateRule(index, { ...rule, highAlarmPct: typeof val === 'number' ? val : undefined })
                        }
                      />
                    </Space>
                  </label>
                </div>
              )}

              {rule.kind === 'rack-occupancy' && (
                <div className="sim-scenario-grid">
                  <label className="sim-scenario-field">
                    <span>总货位数</span>
                    <InputNumber
                      size="small"
                      min={1}
                      max={10_000}
                      precision={0}
                      disabled={readOnly}
                      value={rule.totalSlots}
                      onChange={(val) =>
                        typeof val === 'number' && updateRule(index, { ...rule, totalSlots: Math.round(val) })
                      }
                    />
                  </label>
                  <label className="sim-scenario-field">
                    <span>初始占用货位</span>
                    <InputNumber
                      size="small"
                      min={0}
                      max={rule.totalSlots}
                      precision={0}
                      disabled={readOnly}
                      value={rule.initialOccupiedSlots}
                      onChange={(val) =>
                        typeof val === 'number' && updateRule(index, { ...rule, initialOccupiedSlots: Math.round(val) })
                      }
                    />
                  </label>
                  <label className="sim-scenario-field">
                    <span>周转速率 (次/分)</span>
                    <InputNumber
                      size="small"
                      min={0}
                      max={1000}
                      disabled={readOnly}
                      value={rule.turnoverPerMin}
                      onChange={(val) =>
                        typeof val === 'number' && updateRule(index, { ...rule, turnoverPerMin: val })
                      }
                    />
                  </label>
                  <label className="sim-scenario-field">
                    <span>高占用告警 (%)</span>
                    <InputNumber
                      size="small"
                      min={0}
                      max={100}
                      disabled={readOnly}
                      value={rule.highOccupancyAlarmPct}
                      onChange={(val) =>
                        updateRule(index, { ...rule, highOccupancyAlarmPct: typeof val === 'number' ? val : undefined })
                      }
                    />
                  </label>
                </div>
              )}

              {rule.kind === 'server-rack-load' && (
                <div className="sim-scenario-grid">
                  <label className="sim-scenario-field">
                    <span>基础 CPU (%)</span>
                    <InputNumber
                      size="small"
                      min={0}
                      max={100}
                      disabled={readOnly}
                      value={rule.baseCpuPct}
                      onChange={(val) => typeof val === 'number' && updateRule(index, { ...rule, baseCpuPct: val })}
                    />
                  </label>
                  <label className="sim-scenario-field">
                    <span>基础温度 (°C)</span>
                    <InputNumber
                      size="small"
                      min={-50}
                      max={200}
                      disabled={readOnly}
                      value={rule.baseTempC}
                      onChange={(val) => typeof val === 'number' && updateRule(index, { ...rule, baseTempC: val })}
                    />
                  </label>
                  <label className="sim-scenario-field">
                    <span>额定功耗 (kW)</span>
                    <InputNumber
                      size="small"
                      min={0}
                      max={500}
                      step={0.5}
                      disabled={readOnly}
                      value={rule.powerKw}
                      onChange={(val) => typeof val === 'number' && updateRule(index, { ...rule, powerKw: val })}
                    />
                  </label>
                  <label className="sim-scenario-field">
                    <span>高温告警 (°C)</span>
                    <InputNumber
                      size="small"
                      min={0}
                      max={200}
                      disabled={readOnly}
                      value={rule.thermalAlarmC}
                      onChange={(val) =>
                        updateRule(index, { ...rule, thermalAlarmC: typeof val === 'number' ? val : undefined })
                      }
                    />
                  </label>
                  <div className="sim-scenario-row">
                    <span>告警自动开门</span>
                    <Switch
                      size="small"
                      disabled={readOnly}
                      checked={Boolean(rule.doorOpenOnAlarm)}
                      onChange={(doorOpenOnAlarm) => updateRule(index, { ...rule, doorOpenOnAlarm })}
                    />
                  </div>
                </div>
              )}
            </div>
          ))}
        </section>

        <section className="sim-scenario-section">
          <div className="sim-scenario-row">
            <strong>故障触发器 ({draft.faults.length})</strong>
            <Button size="small" icon={<PlusOutlined />} disabled={readOnly} onClick={addFault}>
              添加故障
            </Button>
          </div>
          {draft.faults.map((fault, index) => (
            <div className="sim-scenario-card" key={fault.faultId}>
              <div className="sim-scenario-card-header">
                <Tag color={fault.severity === 'error' ? 'red' : 'gold'}>{fault.code}</Tag>
                <Space size={6}>
                  <Switch
                    size="small"
                    disabled={readOnly}
                    checked={fault.enabled}
                    onChange={(enabled) => updateFault(index, { ...fault, enabled })}
                  />
                  <Button
                    size="small"
                    type="text"
                    danger
                    aria-label="删除故障触发器"
                    icon={<DeleteOutlined />}
                    disabled={readOnly}
                    onClick={() => removeFault(fault.faultId)}
                  />
                </Space>
              </div>
              <div className="sim-scenario-grid">
                <label className="sim-scenario-field">
                  <span>名称</span>
                  <Input
                    size="small"
                    disabled={readOnly}
                    value={fault.name}
                    onChange={(e) => updateFault(index, { ...fault, name: e.target.value })}
                    onBlur={(e) => updateFault(index, { ...fault, name: e.target.value.trim() })}
                  />
                </label>
                <label className="sim-scenario-field">
                  <span>故障代码</span>
                  <Input
                    size="small"
                    disabled={readOnly}
                    value={fault.code}
                    onChange={(e) => updateFault(index, { ...fault, code: e.target.value })}
                    onBlur={(e) => updateFault(index, { ...fault, code: e.target.value.trim() })}
                  />
                </label>
                <label className="sim-scenario-field">
                  <span>故障类型</span>
                  <Select
                    size="small"
                    disabled={readOnly}
                    value={fault.faultType}
                    options={FAULT_TYPE_OPTIONS}
                    onChange={(faultType) => updateFault(index, { ...fault, faultType })}
                  />
                </label>
                <label className="sim-scenario-field">
                  <span>告警级别</span>
                  <Select
                    size="small"
                    disabled={readOnly}
                    value={fault.severity}
                    options={[
                      { value: 'warning', label: '预警 (warning)' },
                      { value: 'error', label: '告警 (error)' }
                    ]}
                    onChange={(severity) => updateFault(index, { ...fault, severity })}
                  />
                </label>
                <label className="sim-scenario-field">
                  <span>关联规则</span>
                  <Select
                    size="small"
                    allowClear
                    disabled={readOnly}
                    value={fault.targetRuleId}
                    options={draft.rules.map((r) => ({ value: r.ruleId, label: r.name }))}
                    onChange={(targetRuleId) => {
                      const matched = draft.rules.find((r) => r.ruleId === targetRuleId);
                      updateFault(index, {
                        ...fault,
                        targetRuleId: targetRuleId || undefined,
                        targetEntityId: matched?.entityId ?? fault.targetEntityId
                      });
                    }}
                  />
                </label>
                <label className="sim-scenario-field">
                  <span>目标三维实体</span>
                  <Select
                    size="small"
                    allowClear
                    disabled={readOnly}
                    value={fault.targetEntityId}
                    options={entityOptions}
                    onChange={(targetEntityId) =>
                      updateFault(index, { ...fault, targetEntityId: targetEntityId || undefined })
                    }
                  />
                </label>
              </div>
              <label className="sim-scenario-field">
                <span>故障描述</span>
                <Input
                  size="small"
                  disabled={readOnly}
                  value={fault.message}
                  onChange={(e) => updateFault(index, { ...fault, message: e.target.value })}
                  onBlur={(e) => updateFault(index, { ...fault, message: e.target.value.trim() })}
                />
              </label>
              <div className="sim-scenario-grid">
                <label className="sim-scenario-field">
                  <span>自动触发时刻 (s)</span>
                  <InputNumber
                    size="small"
                    min={0}
                    max={86_400}
                    disabled={readOnly}
                    value={fault.autoTriggerAtSec}
                    onChange={(val) =>
                      updateFault(index, { ...fault, autoTriggerAtSec: typeof val === 'number' ? val : undefined })
                    }
                  />
                </label>
                <label className="sim-scenario-field">
                  <span>持续时长 (s)</span>
                  <InputNumber
                    size="small"
                    min={0.1}
                    max={86_400}
                    disabled={readOnly}
                    value={fault.durationSec}
                    onChange={(val) =>
                      updateFault(index, { ...fault, durationSec: typeof val === 'number' ? val : undefined })
                    }
                  />
                </label>
              </div>
            </div>
          ))}
        </section>
      </div>
    </Drawer>
  );
}
