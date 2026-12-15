import { useEffect, useState } from 'react';
import { App as AntApplication, Input, InputNumber, Select, Slider } from 'antd';
import type { ConveyorSorterProfile } from '@shared/warehouse';
import {
  blurEnterTarget,
  readEnterNumberValue,
  readEnterRawValue,
  useEnterBlurGuard
} from '../inspector/NumberField';
import type { WarehousePanelProps } from './RackStoragePanel';

export function ConveyorSorterPanel({
  profile,
  disabled,
  onCommit
}: WarehousePanelProps<ConveyorSorterProfile>) {
  const { message } = AntApplication.useApp();
  const [codeDraft, setCodeDraft] = useState(profile.code ?? '');
  const [speedDraft, setSpeedDraft] = useState<number | null>(profile.speedMps);
  const [widthDraft, setWidthDraft] = useState<number | null>(profile.widthMm);
  const [loadDraft, setLoadDraft] = useState<number>(profile.loadPct);
  const enterBlur = useEnterBlurGuard();

  useEffect(() => {
    setCodeDraft(profile.code ?? '');
    setSpeedDraft(profile.speedMps);
    setWidthDraft(profile.widthMm);
    setLoadDraft(profile.loadPct);
  }, [profile.code, profile.speedMps, profile.widthMm, profile.loadPct]);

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

  function commitNumber(
    key: 'speedMps' | 'widthMm' | 'loadPct',
    raw: number | null,
    min: number,
    max: number,
    label: string,
    revert: (v: number) => void
  ) {
    if (raw === null || !Number.isFinite(raw) || raw < min || raw > max) {
      revert(profile[key]);
      void message.warning(`${label}必须为 ${min} ~ ${max}`);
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
        <span>输送速度 (m/s)</span>
        <InputNumber
          size="small"
          aria-label="输送速度 (m/s)"
          min={0}
          max={20}
          step={0.1}
          value={speedDraft}
          disabled={disabled}
          onFocus={() => enterBlur.clear('speedMps')}
          onChange={(next) => {
            enterBlur.clear('speedMps');
            setSpeedDraft(next);
          }}
          onBlur={() => {
            if (enterBlur.consume('speedMps')) return;
            commitNumber('speedMps', speedDraft, 0, 20, '输送速度', setSpeedDraft);
          }}
          onPressEnter={(event) => {
            enterBlur.mark('speedMps');
            commitNumber(
              'speedMps',
              readEnterNumberValue(event, speedDraft),
              0,
              20,
              '输送速度',
              setSpeedDraft
            );
            blurEnterTarget(event);
          }}
        />
      </div>
      <div className="property-row">
        <span>输送方向</span>
        <Select<ConveyorSorterProfile['direction']>
          size="small"
          aria-label="输送方向"
          value={profile.direction}
          disabled={disabled}
          options={[
            { value: 'forward', label: '正向' },
            { value: 'reverse', label: '反向' },
            { value: 'bidirectional', label: '双向' }
          ]}
          onChange={(direction) => onCommit({ ...profile, direction })}
        />
      </div>
      <div className="property-row">
        <span>输送宽度 (mm)</span>
        <InputNumber
          size="small"
          aria-label="输送宽度 (mm)"
          min={100}
          max={10_000}
          step={50}
          value={widthDraft}
          disabled={disabled}
          onFocus={() => enterBlur.clear('widthMm')}
          onChange={(next) => {
            enterBlur.clear('widthMm');
            setWidthDraft(next);
          }}
          onBlur={() => {
            if (enterBlur.consume('widthMm')) return;
            commitNumber('widthMm', widthDraft, 100, 10_000, '输送宽度', setWidthDraft);
          }}
          onPressEnter={(event) => {
            enterBlur.mark('widthMm');
            commitNumber(
              'widthMm',
              readEnterNumberValue(event, widthDraft),
              100,
              10_000,
              '输送宽度',
              setWidthDraft
            );
            blurEnterTarget(event);
          }}
        />
      </div>
      <div className="warehouse-slider-block">
        <div className="property-row">
          <span>负载率 (%)</span>
          <InputNumber
            size="small"
            aria-label="负载率 (%)"
            min={0}
            max={100}
            step={1}
            value={loadDraft}
            disabled={disabled}
            onFocus={() => enterBlur.clear('loadPct')}
            onChange={(v) => {
              enterBlur.clear('loadPct');
              if (v !== null && Number.isFinite(v)) setLoadDraft(v);
            }}
            onBlur={() => {
              if (enterBlur.consume('loadPct')) return;
              commitNumber('loadPct', loadDraft, 0, 100, '负载率', setLoadDraft);
            }}
            onPressEnter={(event) => {
              enterBlur.mark('loadPct');
              commitNumber(
                'loadPct',
                readEnterNumberValue(event, loadDraft),
                0,
                100,
                '负载率',
                setLoadDraft
              );
              blurEnterTarget(event);
            }}
          />
        </div>
        <Slider
          min={0}
          max={100}
          step={1}
          value={loadDraft}
          disabled={disabled}
          onChange={setLoadDraft}
          onChangeComplete={(value) => commitNumber('loadPct', value, 0, 100, '负载率', setLoadDraft)}
        />
      </div>
      <div className="property-row">
        <span>运行状态</span>
        <Select<ConveyorSorterProfile['status']>
          size="small"
          aria-label="运行状态"
          value={profile.status}
          disabled={disabled}
          options={[
            { value: 'running', label: '运行中 (running)' },
            { value: 'idle', label: '空闲 (idle)' },
            { value: 'jammed', label: '堵料告警 (jammed)' },
            { value: 'maintenance', label: '维护 (maintenance)' }
          ]}
          onChange={(status) => onCommit({ ...profile, status })}
        />
      </div>
    </div>
  );
}
