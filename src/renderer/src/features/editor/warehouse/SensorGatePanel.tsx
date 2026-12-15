import { useEffect, useState } from 'react';
import { App as AntApplication, Input, InputNumber, Select } from 'antd';
import type { SensorGateProfile } from '@shared/warehouse';
import {
  blurEnterTarget,
  readEnterNumberValue,
  readEnterRawValue,
  useEnterBlurGuard
} from '../inspector/NumberField';
import type { WarehousePanelProps } from './RackStoragePanel';

export function SensorGatePanel({ profile, disabled, onCommit }: WarehousePanelProps<SensorGateProfile>) {
  const { message } = AntApplication.useApp();
  const [codeDraft, setCodeDraft] = useState(profile.code ?? '');
  const [throughputDraft, setThroughputDraft] = useState<number | null>(profile.itemsPerMin);
  const [thresholdDraft, setThresholdDraft] = useState<number | null>(profile.alarmThreshold);
  const enterBlur = useEnterBlurGuard();

  useEffect(() => {
    setCodeDraft(profile.code ?? '');
    setThroughputDraft(profile.itemsPerMin);
    setThresholdDraft(profile.alarmThreshold);
  }, [profile.code, profile.itemsPerMin, profile.alarmThreshold]);

  function commitCode(raw: string) {
    const trimmed = raw.trim();
    setCodeDraft(trimmed);
    if (!trimmed) {
      if (profile.code !== undefined) {
        const next = { ...profile };
        delete next.code;
        onCommit(next);
      }
      return;
    }
    if (trimmed !== profile.code) onCommit({ ...profile, code: trimmed });
  }

  function commitBounded(
    key: 'itemsPerMin' | 'alarmThreshold',
    raw: number | null,
    max: number,
    label: string,
    revert: (v: number) => void
  ) {
    if (raw === null || !Number.isFinite(raw) || raw < 0 || raw > max) {
      revert(profile[key]);
      void message.warning(`${label}必须为 0 ~ ${max}`);
      return;
    }
    revert(raw);
    if (raw !== profile[key]) onCommit({ ...profile, [key]: raw });
  }

  return (
    <div className="warehouse-fields">
      <div className="property-row">
        <span>设备编码</span>
        <Input
          size="small"
          aria-label="设备编码（可选）"
          placeholder="可选"
          maxLength={64}
          value={codeDraft}
          disabled={disabled}
          onFocus={() => enterBlur.clear('code')}
          onChange={(event) => {
            enterBlur.clear('code');
            setCodeDraft(event.target.value);
          }}
          onBlur={() => {
            if (enterBlur.consume('code')) return;
            commitCode(codeDraft);
          }}
          onPressEnter={(event) => {
            enterBlur.mark('code');
            commitCode(readEnterRawValue(event, codeDraft) ?? codeDraft);
            blurEnterTarget(event);
          }}
        />
      </div>
      <div className="property-row">
        <span>门禁类型</span>
        <Select<SensorGateProfile['gateType']>
          size="small"
          aria-label="门禁类型"
          value={profile.gateType}
          disabled={disabled}
          options={[
            { value: 'barcode', label: '条码扫描门' },
            { value: 'rfid-uhf', label: 'UHF RFID 通道门' },
            { value: 'vision-ocr', label: '视觉 OCR 识别' },
            { value: 'weight-dimension', label: '称重测体积' },
            { value: 'security', label: '安检门禁' }
          ]}
          onChange={(gateType) => onCommit({ ...profile, gateType })}
        />
      </div>
      <div className="property-row">
        <span>通行方向</span>
        <Select<SensorGateProfile['direction']>
          size="small"
          aria-label="通行方向"
          value={profile.direction}
          disabled={disabled}
          options={[
            { value: 'inbound', label: '入库' },
            { value: 'outbound', label: '出库' },
            { value: 'bidirectional', label: '双向' }
          ]}
          onChange={(direction) => onCommit({ ...profile, direction })}
        />
      </div>
      <div className="property-row">
        <span>吞吐率 (件/分)</span>
        <InputNumber
          size="small"
          aria-label="吞吐率 (件/分)"
          min={0}
          max={10_000}
          value={throughputDraft}
          disabled={disabled}
          onFocus={() => enterBlur.clear('itemsPerMin')}
          onChange={(next) => {
            enterBlur.clear('itemsPerMin');
            setThroughputDraft(next);
          }}
          onBlur={() => {
            if (enterBlur.consume('itemsPerMin')) return;
            commitBounded('itemsPerMin', throughputDraft, 10_000, '吞吐率', setThroughputDraft);
          }}
          onPressEnter={(event) => {
            enterBlur.mark('itemsPerMin');
            commitBounded(
              'itemsPerMin',
              readEnterNumberValue(event, throughputDraft),
              10_000,
              '吞吐率',
              setThroughputDraft
            );
            blurEnterTarget(event);
          }}
        />
      </div>
      <div className="property-row">
        <span>告警阈值</span>
        <InputNumber
          size="small"
          aria-label="告警阈值"
          min={0}
          max={100_000}
          value={thresholdDraft}
          disabled={disabled}
          onFocus={() => enterBlur.clear('alarmThreshold')}
          onChange={(next) => {
            enterBlur.clear('alarmThreshold');
            setThresholdDraft(next);
          }}
          onBlur={() => {
            if (enterBlur.consume('alarmThreshold')) return;
            commitBounded('alarmThreshold', thresholdDraft, 100_000, '告警阈值', setThresholdDraft);
          }}
          onPressEnter={(event) => {
            enterBlur.mark('alarmThreshold');
            commitBounded(
              'alarmThreshold',
              readEnterNumberValue(event, thresholdDraft),
              100_000,
              '告警阈值',
              setThresholdDraft
            );
            blurEnterTarget(event);
          }}
        />
      </div>
      <div className="property-row">
        <span>运行状态</span>
        <Select<SensorGateProfile['status']>
          size="small"
          aria-label="运行状态"
          value={profile.status}
          disabled={disabled}
          options={[
            { value: 'online', label: '在线 (online)' },
            { value: 'triggered', label: '告警触发 (triggered)' },
            { value: 'bypassed', label: '旁路 (bypassed)' },
            { value: 'offline', label: '离线 (offline)' }
          ]}
          onChange={(status) => onCommit({ ...profile, status })}
        />
      </div>
    </div>
  );
}
