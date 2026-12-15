import { useEffect, useState } from 'react';
import { App as AntApplication, Input, InputNumber, Select, Slider } from 'antd';
import type { RackStorageProfile } from '@shared/warehouse';
import {
  blurEnterTarget,
  readEnterNumberValue,
  readEnterRawValue,
  useEnterBlurGuard
} from '../inspector/NumberField';

export interface WarehousePanelProps<T> {
  profile: T;
  disabled: boolean;
  onCommit(next: T): void;
  onPreview?(next: T): void;
}

export function RackStoragePanel({ profile, disabled, onCommit }: WarehousePanelProps<RackStorageProfile>) {
  const { message } = AntApplication.useApp();
  const [codeDraft, setCodeDraft] = useState(profile.code);
  const [zoneDraft, setZoneDraft] = useState(profile.zoneCode ?? '');
  const [aisleDraft, setAisleDraft] = useState(profile.aisleCode ?? '');
  const [rowsDraft, setRowsDraft] = useState<number | null>(profile.rows);
  const [baysDraft, setBaysDraft] = useState<number | null>(profile.bays);
  const [levelsDraft, setLevelsDraft] = useState<number | null>(profile.levels);
  const [maxLoadDraft, setMaxLoadDraft] = useState<number | null>(profile.maxLoadKg);
  const [occupancyDraft, setOccupancyDraft] = useState<number>(profile.occupancyPct);
  const enterBlur = useEnterBlurGuard();

  useEffect(() => {
    setCodeDraft(profile.code);
    setZoneDraft(profile.zoneCode ?? '');
    setAisleDraft(profile.aisleCode ?? '');
    setRowsDraft(profile.rows);
    setBaysDraft(profile.bays);
    setLevelsDraft(profile.levels);
    setMaxLoadDraft(profile.maxLoadKg);
    setOccupancyDraft(profile.occupancyPct);
  }, [
    profile.code,
    profile.zoneCode,
    profile.aisleCode,
    profile.rows,
    profile.bays,
    profile.levels,
    profile.maxLoadKg,
    profile.occupancyPct
  ]);

  function commitRequiredCode(raw: string) {
    const trimmed = raw.trim();
    if (!trimmed) {
      setCodeDraft(profile.code);
      void message.warning('货架编码不能为空');
      return;
    }
    setCodeDraft(trimmed);
    if (trimmed !== profile.code) onCommit({ ...profile, code: trimmed });
  }

  function commitOptionalField(key: 'zoneCode' | 'aisleCode', raw: string) {
    const trimmed = raw.trim();
    if (key === 'zoneCode') setZoneDraft(trimmed);
    else setAisleDraft(trimmed);
    if (!trimmed) {
      if (profile[key] !== undefined) {
        const next = { ...profile };
        delete next[key];
        onCommit(next);
      }
      return;
    }
    if (trimmed !== profile[key]) {
      onCommit({ ...profile, [key]: trimmed });
    }
  }

  function commitInt(
    key: 'rows' | 'bays' | 'levels',
    raw: number | null,
    min: number,
    max: number,
    revert: (v: number) => void
  ) {
    if (raw === null || !Number.isFinite(raw) || raw < min || raw > max) {
      revert(profile[key]);
      void message.warning(`请输入 ${min} ~ ${max} 之间的整数`);
      return;
    }
    const val = Math.round(raw);
    revert(val);
    if (val !== profile[key]) onCommit({ ...profile, [key]: val });
  }

  function commitMaxLoad(raw: number | null) {
    if (raw === null || !Number.isFinite(raw) || raw < 0 || raw > 1_000_000) {
      setMaxLoadDraft(profile.maxLoadKg);
      void message.warning('额定承重必须为 0 ~ 1000000 kg');
      return;
    }
    setMaxLoadDraft(raw);
    if (raw !== profile.maxLoadKg) onCommit({ ...profile, maxLoadKg: raw });
  }

  function commitOccupancy(raw: number | null) {
    if (raw === null || !Number.isFinite(raw) || raw < 0 || raw > 100) {
      setOccupancyDraft(profile.occupancyPct);
      void message.warning('占用率必须为 0 ~ 100%');
      return;
    }
    setOccupancyDraft(raw);
    if (raw !== profile.occupancyPct) onCommit({ ...profile, occupancyPct: raw });
  }

  return (
    <div className="warehouse-fields">
      <div className="property-row">
        <span>货架编码</span>
        <Input
          size="small"
          aria-label="货架编码"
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
            commitRequiredCode(codeDraft);
          }}
          onPressEnter={(event) => {
            enterBlur.mark('code');
            commitRequiredCode(readEnterRawValue(event, codeDraft) ?? codeDraft);
            blurEnterTarget(event);
          }}
        />
      </div>
      <div className="property-row">
        <span>排数</span>
        <InputNumber
          size="small"
          aria-label="排数"
          min={1}
          max={200}
          precision={0}
          value={rowsDraft}
          disabled={disabled}
          onFocus={() => enterBlur.clear('rows')}
          onChange={(next) => {
            enterBlur.clear('rows');
            setRowsDraft(next);
          }}
          onBlur={() => {
            if (enterBlur.consume('rows')) return;
            commitInt('rows', rowsDraft, 1, 200, setRowsDraft);
          }}
          onPressEnter={(event) => {
            enterBlur.mark('rows');
            commitInt('rows', readEnterNumberValue(event, rowsDraft), 1, 200, setRowsDraft);
            blurEnterTarget(event);
          }}
        />
      </div>
      <div className="property-row">
        <span>列数</span>
        <InputNumber
          size="small"
          aria-label="列数"
          min={1}
          max={200}
          precision={0}
          value={baysDraft}
          disabled={disabled}
          onFocus={() => enterBlur.clear('bays')}
          onChange={(next) => {
            enterBlur.clear('bays');
            setBaysDraft(next);
          }}
          onBlur={() => {
            if (enterBlur.consume('bays')) return;
            commitInt('bays', baysDraft, 1, 200, setBaysDraft);
          }}
          onPressEnter={(event) => {
            enterBlur.mark('bays');
            commitInt('bays', readEnterNumberValue(event, baysDraft), 1, 200, setBaysDraft);
            blurEnterTarget(event);
          }}
        />
      </div>
      <div className="property-row">
        <span>层数</span>
        <InputNumber
          size="small"
          aria-label="层数"
          min={1}
          max={32}
          precision={0}
          value={levelsDraft}
          disabled={disabled}
          onFocus={() => enterBlur.clear('levels')}
          onChange={(next) => {
            enterBlur.clear('levels');
            setLevelsDraft(next);
          }}
          onBlur={() => {
            if (enterBlur.consume('levels')) return;
            commitInt('levels', levelsDraft, 1, 32, setLevelsDraft);
          }}
          onPressEnter={(event) => {
            enterBlur.mark('levels');
            commitInt('levels', readEnterNumberValue(event, levelsDraft), 1, 32, setLevelsDraft);
            blurEnterTarget(event);
          }}
        />
      </div>
      <div className="property-row">
        <span>额定承重 (kg)</span>
        <InputNumber
          size="small"
          aria-label="额定承重 (kg)"
          min={0}
          max={1_000_000}
          value={maxLoadDraft}
          disabled={disabled}
          onFocus={() => enterBlur.clear('maxLoadKg')}
          onChange={(next) => {
            enterBlur.clear('maxLoadKg');
            setMaxLoadDraft(next);
          }}
          onBlur={() => {
            if (enterBlur.consume('maxLoadKg')) return;
            commitMaxLoad(maxLoadDraft);
          }}
          onPressEnter={(event) => {
            enterBlur.mark('maxLoadKg');
            commitMaxLoad(readEnterNumberValue(event, maxLoadDraft));
            blurEnterTarget(event);
          }}
        />
      </div>
      <div className="warehouse-slider-block">
        <div className="property-row">
          <span>占用率 (%)</span>
          <InputNumber
            size="small"
            aria-label="占用率 (%)"
            min={0}
            max={100}
            step={1}
            value={occupancyDraft}
            disabled={disabled}
            onFocus={() => enterBlur.clear('occupancyPct')}
            onChange={(v) => {
              enterBlur.clear('occupancyPct');
              if (v !== null && Number.isFinite(v)) setOccupancyDraft(v);
            }}
            onBlur={() => {
              if (enterBlur.consume('occupancyPct')) return;
              commitOccupancy(occupancyDraft);
            }}
            onPressEnter={(event) => {
              enterBlur.mark('occupancyPct');
              commitOccupancy(readEnterNumberValue(event, occupancyDraft));
              blurEnterTarget(event);
            }}
          />
        </div>
        <Slider
          min={0}
          max={100}
          step={1}
          value={occupancyDraft}
          disabled={disabled}
          onChange={setOccupancyDraft}
          onChangeComplete={(value) => commitOccupancy(value)}
        />
      </div>
      <div className="property-row">
        <span>温区</span>
        <Select<RackStorageProfile['tempZone']>
          size="small"
          aria-label="温区"
          value={profile.tempZone}
          disabled={disabled}
          options={[
            { value: 'ambient', label: '常温' },
            { value: 'chilled', label: '冷藏' },
            { value: 'frozen', label: '冷冻' },
            { value: 'controlled', label: '恒温' }
          ]}
          onChange={(tempZone) => onCommit({ ...profile, tempZone })}
        />
      </div>
      <div className="property-row">
        <span>运行状态</span>
        <Select<RackStorageProfile['status']>
          size="small"
          aria-label="运行状态"
          value={profile.status}
          disabled={disabled}
          options={[
            { value: 'active', label: '运行中 (active)' },
            { value: 'full', label: '满载 (full)' },
            { value: 'maintenance', label: '维护 (maintenance)' },
            { value: 'offline', label: '离线 (offline)' }
          ]}
          onChange={(status) => onCommit({ ...profile, status })}
        />
      </div>
      <div className="property-row">
        <span>库区编码</span>
        <Input
          size="small"
          aria-label="库区编码（可选）"
          placeholder="可选"
          maxLength={64}
          value={zoneDraft}
          disabled={disabled}
          onFocus={() => enterBlur.clear('zoneCode')}
          onChange={(event) => {
            enterBlur.clear('zoneCode');
            setZoneDraft(event.target.value);
          }}
          onBlur={() => {
            if (enterBlur.consume('zoneCode')) return;
            commitOptionalField('zoneCode', zoneDraft);
          }}
          onPressEnter={(event) => {
            enterBlur.mark('zoneCode');
            commitOptionalField('zoneCode', readEnterRawValue(event, zoneDraft) ?? zoneDraft);
            blurEnterTarget(event);
          }}
        />
      </div>
      <div className="property-row">
        <span>巷道编码</span>
        <Input
          size="small"
          aria-label="巷道编码（可选）"
          placeholder="可选"
          maxLength={64}
          value={aisleDraft}
          disabled={disabled}
          onFocus={() => enterBlur.clear('aisleCode')}
          onChange={(event) => {
            enterBlur.clear('aisleCode');
            setAisleDraft(event.target.value);
          }}
          onBlur={() => {
            if (enterBlur.consume('aisleCode')) return;
            commitOptionalField('aisleCode', aisleDraft);
          }}
          onPressEnter={(event) => {
            enterBlur.mark('aisleCode');
            commitOptionalField('aisleCode', readEnterRawValue(event, aisleDraft) ?? aisleDraft);
            blurEnterTarget(event);
          }}
        />
      </div>
    </div>
  );
}
