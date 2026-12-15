import { useEffect, useState } from 'react';
import { App as AntApplication, Button, Input, InputNumber, Select, Switch, Tag } from 'antd';
import { LinkOutlined, DisconnectOutlined } from '@ant-design/icons';
import { pathSegments } from '@shared/mqtt-fields';
import type { DeviceBinding, SceneDocument, SceneEntity, SimulationRule } from '@shared/types';
import { WarehouseProfileSchema } from '@shared/warehouse';
import { removeEntityInlineBinding, upsertEntityInlineBinding } from '../sceneOps';
import {
  blurEnterTarget,
  readEnterNumberValue,
  readEnterRawValue,
  useEnterBlurGuard
} from './NumberField';

export interface InlineBindingSectionProps {
  entity: SceneEntity;
  scene: SceneDocument;
  disabled: boolean;
  mode?: 'compact' | 'full';
  onOpenBindingTab?(): void;
}

function deriveDeviceId(entity: SceneEntity): string {
  const parsed = WarehouseProfileSchema.safeParse(entity.parameters.warehouse);
  if (parsed.success) {
    const profile = parsed.data;
    if ('code' in profile && profile.code?.trim()) return profile.code.trim();
    if (profile.category === 'facility-infra' && profile.rackCode?.trim()) return profile.rackCode.trim();
    if (profile.category === 'cargo-unit' && profile.sku.trim()) return profile.sku.trim();
  }
  return `DEV-${entity.entityId.slice(0, 8).toUpperCase()}`;
}

function buildDefaultBindingAndRule(entity: SceneEntity): {
  binding: DeviceBinding;
  rule: SimulationRule | null;
} {
  const parsed = WarehouseProfileSchema.safeParse(entity.parameters.warehouse);
  const profile = parsed.success ? parsed.data : null;
  const deviceId = deriveDeviceId(entity);
  const category = profile?.category ?? 'generic';
  const isMobile = category === 'robot-agv';

  const binding: DeviceBinding = {
    bindingId: crypto.randomUUID(),
    deviceId,
    entityId: entity.entityId,
    topic: `warehouse/${category}/${deviceId}`,
    deviceIdPath: 'deviceId',
    statePath: 'state',
    positionPath: isMobile ? 'position' : '',
    rotationPath: isMobile ? 'rotationQuaternion' : '',
    coordinateSpace: isMobile ? 'scene-meters' : 'unknown',
    ttlMs: 10000,
    timestampPath: 'timestamp',
    timestampFormat: 'iso-utc',
    eventIdPath: 'eventId',
    sequencePath: 'sequence'
  };

  let rule: SimulationRule | null = null;
  const ruleName = `${(entity.name.trim() || '设备').slice(0, 190)} 仿真规则`;
  if (profile) {
    switch (profile.category) {
      case 'robot-agv':
        rule = {
          ruleId: crypto.randomUUID(),
          name: ruleName,
          enabled: true,
          kind: 'agv-path',
          entityId: entity.entityId,
          deviceId,
          speedMps:
            profile.maxSpeedMps !== undefined && Number.isFinite(profile.maxSpeedMps) && profile.maxSpeedMps > 0
              ? Math.min(20, profile.maxSpeedMps)
              : 1.8,
          loop: true,
          batteryDrainPerMeter: 0.05
        };
        break;
      case 'conveyor-sorter':
        rule = {
          ruleId: crypto.randomUUID(),
          name: ruleName,
          enabled: true,
          kind: 'conveyor-flow',
          entityId: entity.entityId,
          deviceId,
          speedMps: Math.min(50, Math.max(0.2, Number.isFinite(profile.speedMps) ? profile.speedMps : 1.2)),
          spawnIntervalMs: 1500,
          maxItems: 12
        };
        break;
      case 'sensor-gate':
        rule = {
          ruleId: crypto.randomUUID(),
          name: ruleName,
          enabled: true,
          kind: 'scanner-gate',
          entityId: entity.entityId,
          deviceId,
          throughputPerMin: Math.min(10_000, Math.max(0, Number.isFinite(profile.itemsPerMin) ? profile.itemsPerMin : 60)),
          rejectRate: 0.02
        };
        break;
      case 'rack-storage': {
        const totalSlots = Math.min(
          10_000,
          Math.max(1, Math.round(profile.rows * profile.bays * profile.levels))
        );
        const occupancyPct = Math.min(100, Math.max(0, Number.isFinite(profile.occupancyPct) ? profile.occupancyPct : 0));
        const initialOccupiedSlots = Math.min(
          totalSlots,
          Math.max(0, Math.round((totalSlots * occupancyPct) / 100))
        );
        rule = {
          ruleId: crypto.randomUUID(),
          name: ruleName,
          enabled: true,
          kind: 'rack-occupancy',
          entityId: entity.entityId,
          deviceId,
          totalSlots,
          initialOccupiedSlots,
          turnoverPerMin: 2,
          highOccupancyAlarmPct: 90
        };
        break;
      }
      case 'facility-infra':
        if (profile.subType === 'tank') {
          const initialLevelPct = Math.min(
            100,
            Math.max(0, profile.levelPct !== undefined && Number.isFinite(profile.levelPct) ? profile.levelPct : 65)
          );
          rule = {
            ruleId: crypto.randomUUID(),
            name: ruleName,
            enabled: true,
            kind: 'tank-level',
            entityId: entity.entityId,
            deviceId,
            initialLevelPct,
            inflowPctPerSec: 0.2,
            outflowPctPerSec: 0.15,
            highAlarmPct: 90,
            lowAlarmPct: 15
          };
        } else if (profile.subType === 'server-rack') {
          const powerKw = Math.min(
            500,
            Math.max(0.1, profile.powerKw !== undefined && Number.isFinite(profile.powerKw) ? profile.powerKw : 8.5)
          );
          rule = {
            ruleId: crypto.randomUUID(),
            name: ruleName,
            enabled: true,
            kind: 'server-rack-load',
            entityId: entity.entityId,
            deviceId,
            baseCpuPct: 45,
            baseTempC: 28,
            powerKw,
            thermalAlarmC: 75,
            doorOpenOnAlarm: true
          };
        }
        break;
      case 'cargo-unit':
        rule = null;
        break;
    }
  }

  return { binding, rule };
}

type PathFieldKey =
  | 'deviceIdPath'
  | 'statePath'
  | 'positionPath'
  | 'rotationPath'
  | 'timestampPath'
  | 'eventIdPath'
  | 'sequencePath';

const PATH_FIELDS: Array<{ key: PathFieldKey; label: string }> = [
  { key: 'deviceIdPath', label: '设备编号路径' },
  { key: 'statePath', label: '状态字段路径' },
  { key: 'positionPath', label: '位置字段路径' },
  { key: 'rotationPath', label: '旋转字段路径' },
  { key: 'timestampPath', label: '时间戳路径' },
  { key: 'eventIdPath', label: '事件 ID 路径' },
  { key: 'sequencePath', label: '序号路径' }
];

export function InlineBindingSection({
  entity,
  scene,
  disabled,
  mode = 'compact',
  onOpenBindingTab
}: InlineBindingSectionProps) {
  const { message } = AntApplication.useApp();
  const binding = scene.mqtt.bindings.find((item) => item.entityId === entity.entityId);
  const simRule = scene.simulation?.rules.find((item) => item.entityId === entity.entityId) ?? null;

  const [deviceIdDraft, setDeviceIdDraft] = useState(binding?.deviceId ?? '');
  const [topicDraft, setTopicDraft] = useState(binding?.topic ?? '');
  const [ttlDraft, setTtlDraft] = useState<number | null>(binding?.ttlMs ?? 10000);
  const [pathDrafts, setPathDrafts] = useState<Record<PathFieldKey, string>>({
    deviceIdPath: binding?.deviceIdPath ?? '',
    statePath: binding?.statePath ?? '',
    positionPath: binding?.positionPath ?? '',
    rotationPath: binding?.rotationPath ?? '',
    timestampPath: binding?.timestampPath ?? '',
    eventIdPath: binding?.eventIdPath ?? '',
    sequencePath: binding?.sequencePath ?? ''
  });
  const enterBlur = useEnterBlurGuard();

  useEffect(() => {
    setDeviceIdDraft(binding?.deviceId ?? '');
    setTopicDraft(binding?.topic ?? '');
    setTtlDraft(binding?.ttlMs ?? 10000);
    setPathDrafts({
      deviceIdPath: binding?.deviceIdPath ?? '',
      statePath: binding?.statePath ?? '',
      positionPath: binding?.positionPath ?? '',
      rotationPath: binding?.rotationPath ?? '',
      timestampPath: binding?.timestampPath ?? '',
      eventIdPath: binding?.eventIdPath ?? '',
      sequencePath: binding?.sequencePath ?? ''
    });
  }, [
    entity.entityId,
    binding?.bindingId,
    binding?.deviceId,
    binding?.topic,
    binding?.ttlMs,
    binding?.deviceIdPath,
    binding?.statePath,
    binding?.positionPath,
    binding?.rotationPath,
    binding?.timestampPath,
    binding?.eventIdPath,
    binding?.sequencePath
  ]);

  async function quickBind() {
    const { binding: nextBinding, rule: nextRule } = buildDefaultBindingAndRule(entity);
    try {
      await upsertEntityInlineBinding(entity.entityId, nextBinding, nextRule ?? undefined);
      void message.success(nextRule ? '已一键绑定设备并生成默认仿真规则' : '已一键绑定 MQTT 设备');
    } catch (error) {
      void message.error(error instanceof Error ? error.message : '无法创建设备绑定');
    }
  }

  async function saveBinding(nextBinding: DeviceBinding, nextRule?: SimulationRule | null) {
    try {
      await upsertEntityInlineBinding(entity.entityId, nextBinding, nextRule);
    } catch (error) {
      void message.error(error instanceof Error ? error.message : '无法更新设备绑定');
    }
  }

  async function unbind() {
    try {
      await removeEntityInlineBinding(entity.entityId);
      void message.success('已解除设备绑定');
    } catch (error) {
      void message.error(error instanceof Error ? error.message : '无法解除设备绑定');
    }
  }

  function commitDeviceId(raw: string) {
    if (!binding) return;
    const trimmed = raw.trim();
    if (!trimmed) {
      setDeviceIdDraft(binding.deviceId);
      void message.warning('设备编号不能为空');
      return;
    }
    setDeviceIdDraft(trimmed);
    if (trimmed !== binding.deviceId) {
      const updatedRule = simRule ? { ...simRule, deviceId: trimmed } : undefined;
      void saveBinding({ ...binding, deviceId: trimmed }, updatedRule);
    }
  }

  function commitTopic(raw: string) {
    if (!binding) return;
    const trimmed = raw.trim();
    if (!trimmed) {
      setTopicDraft(binding.topic);
      void message.warning('订阅主题不能为空');
      return;
    }
    setTopicDraft(trimmed);
    if (trimmed !== binding.topic) {
      void saveBinding({ ...binding, topic: trimmed });
    }
  }

  function commitTtl(raw: number | null) {
    if (!binding) return;
    if (raw === null || !Number.isFinite(raw)) {
      setTtlDraft(binding.ttlMs);
      void message.warning('有效时长必须为 1000 ~ 86400000 毫秒整数，或选择“不自动过期”');
      return;
    }
    const clamped = Math.min(86_400_000, Math.max(1000, Math.round(raw)));
    setTtlDraft(clamped);
    if (clamped !== binding.ttlMs) {
      void saveBinding({ ...binding, ttlMs: clamped });
    }
  }

  function commitPath(key: PathFieldKey, raw: string) {
    if (!binding) return;
    const trimmed = raw.trim();
    try {
      if (trimmed) pathSegments(trimmed);
      setPathDrafts((prev) => ({ ...prev, [key]: trimmed }));
      if (trimmed !== binding[key]) {
        void saveBinding({ ...binding, [key]: trimmed });
      }
    } catch (error) {
      setPathDrafts((prev) => ({ ...prev, [key]: binding[key] }));
      void message.error(error instanceof Error ? error.message : '字段路径无效');
    }
  }

  const ttlPresetValue =
    binding?.ttlMs === null
      ? 'null'
      : binding && [5000, 10000, 30000, 60000].includes(binding.ttlMs)
        ? String(binding.ttlMs)
        : 'custom';

  return (
    <div className="inspector-section inline-binding-section" data-testid="inline-binding-section">
      <div className="inline-binding-header">
        <h4>设备绑定与仿真</h4>
        {binding && (
          <Tag color={simRule ? 'processing' : 'success'}>
            {simRule ? 'MQTT + 仿真' : 'MQTT 已绑定'}
          </Tag>
        )}
      </div>

      {!binding ? (
        <div className="inline-binding-empty">
          <p className="dialog-hint">无需弹窗即可快速为对象绑定设备编号、数据主题与默认仿真规则。</p>
          <Button
            type="primary"
            size="small"
            block
            icon={<LinkOutlined />}
            disabled={disabled}
            onClick={() => void quickBind()}
          >
            一键绑定设备
          </Button>
        </div>
      ) : (
        <div className="inline-binding-form">
          <div className="property-row">
            <span>设备编号</span>
            <Input
              size="small"
              aria-label="绑定设备编号"
              maxLength={300}
              value={deviceIdDraft}
              disabled={disabled}
              onFocus={() => enterBlur.clear('deviceId')}
              onChange={(event) => {
                enterBlur.clear('deviceId');
                setDeviceIdDraft(event.target.value);
              }}
              onBlur={() => {
                if (enterBlur.consume('deviceId')) return;
                commitDeviceId(deviceIdDraft);
              }}
              onPressEnter={(event) => {
                enterBlur.mark('deviceId');
                commitDeviceId(readEnterRawValue(event, deviceIdDraft) ?? deviceIdDraft);
                blurEnterTarget(event);
              }}
            />
          </div>
          <div className="property-row">
            <span>订阅主题</span>
            <Input
              size="small"
              aria-label="绑定订阅主题"
              maxLength={1000}
              value={topicDraft}
              disabled={disabled}
              onFocus={() => enterBlur.clear('topic')}
              onChange={(event) => {
                enterBlur.clear('topic');
                setTopicDraft(event.target.value);
              }}
              onBlur={() => {
                if (enterBlur.consume('topic')) return;
                commitTopic(topicDraft);
              }}
              onPressEnter={(event) => {
                enterBlur.mark('topic');
                commitTopic(readEnterRawValue(event, topicDraft) ?? topicDraft);
                blurEnterTarget(event);
              }}
            />
          </div>
          <div className="property-row">
            <span>有效时长</span>
            <Select<string>
              size="small"
              aria-label="绑定有效时长预设"
              value={ttlPresetValue}
              disabled={disabled}
              options={[
                { value: '5000', label: '5 秒 (5000 ms)' },
                { value: '10000', label: '10 秒 (10000 ms)' },
                { value: '30000', label: '30 秒 (30000 ms)' },
                { value: '60000', label: '60 秒 (60000 ms)' },
                { value: 'null', label: '不自动过期' },
                { value: 'custom', label: '自定义毫秒' }
              ]}
              onChange={(val) => {
                if (val === 'null') {
                  void saveBinding({ ...binding, ttlMs: null });
                } else if (val === 'custom') {
                  const fallback = binding.ttlMs ?? 15000;
                  setTtlDraft(fallback);
                  if (binding.ttlMs === null) {
                    void saveBinding({ ...binding, ttlMs: fallback });
                  }
                } else {
                  const ms = Number(val);
                  setTtlDraft(ms);
                  void saveBinding({ ...binding, ttlMs: ms });
                }
              }}
            />
          </div>
          {binding.ttlMs !== null && (
            <div className="property-row">
              <span>TTL (ms)</span>
              <InputNumber
                size="small"
                aria-label="绑定有效时长 (ms)"
                min={1000}
                max={86_400_000}
                precision={0}
                value={ttlDraft}
                disabled={disabled}
                controls={false}
                onFocus={() => enterBlur.clear('ttlMs')}
                onChange={(next) => {
                  enterBlur.clear('ttlMs');
                  setTtlDraft(next);
                }}
                onBlur={() => {
                  if (enterBlur.consume('ttlMs')) return;
                  commitTtl(ttlDraft);
                }}
                onPressEnter={(event) => {
                  enterBlur.mark('ttlMs');
                  commitTtl(readEnterNumberValue(event, ttlDraft));
                  blurEnterTarget(event);
                }}
              />
            </div>
          )}
          <div className="property-row">
            <span>坐标空间</span>
            <Select<'scene-meters' | 'unknown'>
              size="small"
              aria-label="绑定坐标空间"
              value={binding.coordinateSpace}
              disabled={disabled}
              options={[
                { value: 'scene-meters', label: '场景坐标（米）' },
                { value: 'unknown', label: '仅状态 / 未知' }
              ]}
              onChange={(coordinateSpace) => void saveBinding({ ...binding, coordinateSpace })}
            />
          </div>

          {mode === 'full' && (
            <>
              <div className="property-row">
                <span>时间格式</span>
                <Select<'iso-utc' | 'unix-ms' | 'unix-s'>
                  size="small"
                  aria-label="绑定时间戳格式"
                  value={binding.timestampFormat}
                  disabled={disabled}
                  options={[
                    { value: 'iso-utc', label: 'ISO UTC' },
                    { value: 'unix-ms', label: 'Unix 毫秒' },
                    { value: 'unix-s', label: 'Unix 秒' }
                  ]}
                  onChange={(timestampFormat) => void saveBinding({ ...binding, timestampFormat })}
                />
              </div>
              {PATH_FIELDS.map((field) => (
                <div className="property-row" key={field.key}>
                  <span>{field.label}</span>
                  <Input
                    size="small"
                    aria-label={field.label}
                    maxLength={300}
                    value={pathDrafts[field.key]}
                    disabled={disabled}
                    onFocus={() => enterBlur.clear(field.key)}
                    onChange={(event) => {
                      enterBlur.clear(field.key);
                      setPathDrafts((prev) => ({ ...prev, [field.key]: event.target.value }));
                    }}
                    onBlur={() => {
                      if (enterBlur.consume(field.key)) return;
                      commitPath(field.key, pathDrafts[field.key]);
                    }}
                    onPressEnter={(event) => {
                      enterBlur.mark(field.key);
                      commitPath(field.key, readEnterRawValue(event, pathDrafts[field.key]) ?? pathDrafts[field.key]);
                      blurEnterTarget(event);
                    }}
                  />
                </div>
              ))}
              {simRule && (
                <div className="property-row">
                  <span>启用仿真规则 ({simRule.kind})</span>
                  <Switch
                    size="small"
                    aria-label="启用关联仿真规则"
                    checked={simRule.enabled}
                    disabled={disabled}
                    onChange={(enabled) => void saveBinding(binding, { ...simRule, enabled })}
                  />
                </div>
              )}
            </>
          )}

          <div className="inline-binding-actions">
            {mode === 'compact' && onOpenBindingTab && (
              <Button size="small" onClick={onOpenBindingTab}>
                更多字段
              </Button>
            )}
            <Button
              size="small"
              danger
              icon={<DisconnectOutlined />}
              disabled={disabled}
              onClick={() => void unbind()}
            >
              解除绑定
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
