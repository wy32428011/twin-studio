import { useEffect, useState } from 'react';
import { App as AntApplication, Input, InputNumber, Select, Slider } from 'antd';
import {
  FACILITY_INFRA_SUBTYPE_LABELS,
  FACILITY_INFRA_SUBTYPES,
  createDefaultWarehouseProfile,
  type FacilityInfraProfile,
  type FacilityInfraSubType
} from '@shared/warehouse';
import {
  blurEnterTarget,
  readEnterNumberValue,
  readEnterRawValue,
  useEnterBlurGuard
} from '../inspector/NumberField';
import type { WarehousePanelProps } from './RackStoragePanel';

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function FacilityInfraPanel({
  profile,
  disabled,
  onCommit,
  onPreview
}: WarehousePanelProps<FacilityInfraProfile>) {
  const { message } = AntApplication.useApp();
  const [codeDraft, setCodeDraft] = useState(profile.code ?? '');
  const [zoneDraft, setZoneDraft] = useState(profile.zone ?? '');
  const [areaDraft, setAreaDraft] = useState<number | null>(profile.area ?? 4800);
  const [targetTempDraft, setTargetTempDraft] = useState<number | null>(profile.targetTemp ?? 22);
  const [mediumDraft, setMediumDraft] = useState(profile.medium ?? '');
  const [capacityDraft, setCapacityDraft] = useState<number | null>(profile.capacityM3 ?? 50);
  const [levelDraft, setLevelDraft] = useState<number>(profile.levelPct ?? 65);
  const [pressureDraft, setPressureDraft] = useState<number | null>(profile.pressureLimit ?? 0.8);
  const [emissionDraft, setEmissionDraft] = useState(profile.emissionType ?? '');
  const [stackHeightDraft, setStackHeightDraft] = useState<number | null>(profile.stackHeightM ?? 28);
  const [tempCDraft, setTempCDraft] = useState<number | null>(profile.temperatureC ?? 45);
  const [rackCodeDraft, setRackCodeDraft] = useState(profile.rackCode ?? '');
  const [totalUDraft, setTotalUDraft] = useState<number | null>(profile.totalU ?? 42);
  const [usedUDraft, setUsedUDraft] = useState<number | null>(Math.min(profile.totalU ?? 42, profile.usedU ?? 24));
  const [powerDraft, setPowerDraft] = useState<number | null>(profile.powerKw ?? 8.5);
  const [doorDegDraft, setDoorDegDraft] = useState<number>(clamp(profile.doorOpenDeg ?? 0, 0, 110));
  const enterBlur = useEnterBlurGuard();

  useEffect(() => {
    setCodeDraft(profile.code ?? '');
    setZoneDraft(profile.zone ?? '');
    setAreaDraft(profile.area ?? 4800);
    setTargetTempDraft(profile.targetTemp ?? 22);
    setMediumDraft(profile.medium ?? '');
    setCapacityDraft(profile.capacityM3 ?? 50);
    setLevelDraft(profile.levelPct ?? 65);
    setPressureDraft(profile.pressureLimit ?? 0.8);
    setEmissionDraft(profile.emissionType ?? '');
    setStackHeightDraft(profile.stackHeightM ?? 28);
    setTempCDraft(profile.temperatureC ?? 45);
    setRackCodeDraft(profile.rackCode ?? '');
    setTotalUDraft(profile.totalU ?? 42);
    setUsedUDraft(Math.min(profile.totalU ?? 42, profile.usedU ?? 24));
    setPowerDraft(profile.powerKw ?? 8.5);
    setDoorDegDraft(clamp(profile.doorOpenDeg ?? 0, 0, 110));
  }, [profile]);

  function commitOptionalText(
    key: 'code' | 'zone' | 'medium' | 'emissionType' | 'rackCode',
    raw: string,
    maxLen: number,
    revert: (v: string) => void
  ) {
    const trimmed = raw.trim().slice(0, maxLen);
    revert(trimmed);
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

  function commitBoundedNumber(
    key: 'area' | 'targetTemp' | 'capacityM3' | 'levelPct' | 'pressureLimit' | 'stackHeightM' | 'temperatureC' | 'powerKw',
    raw: number | null,
    min: number,
    max: number,
    label: string,
    revert: (v: number) => void,
    fallback: number
  ) {
    const prev = profile[key] ?? fallback;
    if (raw === null || !Number.isFinite(raw) || raw < min || raw > max) {
      revert(prev);
      void message.warning(`${label}必须为 ${min} ~ ${max}`);
      return;
    }
    revert(raw);
    if (raw !== profile[key]) onCommit({ ...profile, [key]: raw });
  }

  function commitTotalU(raw: number | null) {
    const prevTotal = profile.totalU ?? 42;
    if (raw === null || !Number.isFinite(raw) || raw < 1 || raw > 128) {
      setTotalUDraft(prevTotal);
      void message.warning('总机位必须为 1 ~ 128 U');
      return;
    }
    const nextTotal = Math.round(raw);
    const currentUsed = profile.usedU ?? 0;
    const nextUsed = Math.max(0, Math.min(currentUsed, nextTotal));
    setTotalUDraft(nextTotal);
    setUsedUDraft(nextUsed);
    if (nextTotal !== profile.totalU || nextUsed !== profile.usedU) {
      onCommit({ ...profile, totalU: nextTotal, usedU: nextUsed });
    }
  }

  function commitUsedU(raw: number | null) {
    const totalU = profile.totalU ?? 42;
    const prevUsed = profile.usedU ?? 0;
    if (raw === null || !Number.isFinite(raw) || raw < 0) {
      setUsedUDraft(prevUsed);
      void message.warning(`已用机位必须为 0 ~ ${totalU} U`);
      return;
    }
    const nextUsed = Math.round(raw);
    if (nextUsed > totalU) {
      const clamped = Math.min(prevUsed, totalU);
      setUsedUDraft(clamped);
      void message.warning(`已用机位不能超过总机位 (${totalU} U)`);
      return;
    }
    setUsedUDraft(nextUsed);
    if (nextUsed !== profile.usedU) {
      onCommit({ ...profile, usedU: nextUsed });
    }
  }

  function commitDoorDeg(raw: number | null) {
    const prev = clamp(profile.doorOpenDeg ?? 0, 0, 110);
    if (raw === null || !Number.isFinite(raw) || raw < 0 || raw > 110) {
      setDoorDegDraft(prev);
      onPreview?.({ ...profile, doorOpenDeg: prev });
      void message.warning('柜门开合角范围为 0° ~ 110°');
      return;
    }
    const val = Math.round(raw);
    setDoorDegDraft(val);
    if (val !== profile.doorOpenDeg) {
      onCommit({ ...profile, doorOpenDeg: val });
    }
  }

  return (
    <div className="warehouse-fields">
      <div className="property-row">
        <span>设施类型</span>
        <Select<FacilityInfraSubType>
          size="small"
          aria-label="设施类型"
          value={profile.subType}
          disabled={disabled}
          options={FACILITY_INFRA_SUBTYPES.map((subType) => ({
            value: subType,
            label: FACILITY_INFRA_SUBTYPE_LABELS[subType]
          }))}
          onChange={(nextSubType) => {
            const next = createDefaultWarehouseProfile('facility-infra', nextSubType) as FacilityInfraProfile;
            if (profile.code) next.code = profile.code;
            if (profile.status) next.status = profile.status;
            onCommit(next);
          }}
        />
      </div>
      <div className="property-row">
        <span>设施编码</span>
        <Input
          size="small"
          aria-label="设施编码（可选）"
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
            commitOptionalText('code', codeDraft, 64, setCodeDraft);
          }}
          onPressEnter={(event) => {
            enterBlur.mark('code');
            commitOptionalText('code', readEnterRawValue(event, codeDraft) ?? codeDraft, 64, setCodeDraft);
            blurEnterTarget(event);
          }}
        />
      </div>
      <div className="property-row">
        <span>运行状态</span>
        <Select<NonNullable<FacilityInfraProfile['status']>>
          size="small"
          aria-label="运行状态"
          value={profile.status ?? 'normal'}
          disabled={disabled}
          options={[
            { value: 'normal', label: '正常 (normal)' },
            { value: 'warning', label: '预警 (warning)' },
            { value: 'alarm', label: '告警 (alarm)' },
            { value: 'maintenance', label: '维护 (maintenance)' },
            { value: 'offline', label: '离线 (offline)' }
          ]}
          onSelect={(status) => onCommit({ ...profile, status })}
        />
      </div>

      {profile.subType === 'building' && (
        <>
          <div className="property-row">
            <span>所属区域</span>
            <Input
              size="small"
              aria-label="所属区域"
              placeholder="可选"
              maxLength={120}
              value={zoneDraft}
              disabled={disabled}
              onFocus={() => enterBlur.clear('zone')}
              onChange={(event) => {
                enterBlur.clear('zone');
                setZoneDraft(event.target.value);
              }}
              onBlur={() => {
                if (enterBlur.consume('zone')) return;
                commitOptionalText('zone', zoneDraft, 120, setZoneDraft);
              }}
              onPressEnter={(event) => {
                enterBlur.mark('zone');
                commitOptionalText('zone', readEnterRawValue(event, zoneDraft) ?? zoneDraft, 120, setZoneDraft);
                blurEnterTarget(event);
              }}
            />
          </div>
          <div className="property-row">
            <span>建筑面积 (㎡)</span>
            <InputNumber
              size="small"
              aria-label="建筑面积 (㎡)"
              min={0}
              max={10_000_000}
              value={areaDraft}
              disabled={disabled}
              onFocus={() => enterBlur.clear('area')}
              onChange={(next) => {
                enterBlur.clear('area');
                setAreaDraft(next);
              }}
              onBlur={() => {
                if (enterBlur.consume('area')) return;
                commitBoundedNumber('area', areaDraft, 0, 10_000_000, '建筑面积', setAreaDraft, 4800);
              }}
              onPressEnter={(event) => {
                enterBlur.mark('area');
                commitBoundedNumber(
                  'area',
                  readEnterNumberValue(event, areaDraft),
                  0,
                  10_000_000,
                  '建筑面积',
                  setAreaDraft,
                  4800
                );
                blurEnterTarget(event);
              }}
            />
          </div>
          <div className="property-row">
            <span>耐火等级</span>
            <Select<NonNullable<FacilityInfraProfile['fireRating']>>
              size="small"
              aria-label="耐火等级"
              value={profile.fireRating ?? 'class-b'}
              disabled={disabled}
              options={[
                { value: 'class-a', label: '甲级 (class-a)' },
                { value: 'class-b', label: '乙级 (class-b)' },
                { value: 'class-c', label: '丙级 (class-c)' },
                { value: 'class-d', label: '丁级 (class-d)' },
                { value: 'class-e', label: '戊级 (class-e)' }
              ]}
              onSelect={(fireRating) => onCommit({ ...profile, fireRating })}
            />
          </div>
          <div className="property-row">
            <span>设定温度 (℃)</span>
            <InputNumber
              size="small"
              aria-label="设定温度 (℃)"
              min={-80}
              max={100}
              value={targetTempDraft}
              disabled={disabled}
              onFocus={() => enterBlur.clear('targetTemp')}
              onChange={(next) => {
                enterBlur.clear('targetTemp');
                setTargetTempDraft(next);
              }}
              onBlur={() => {
                if (enterBlur.consume('targetTemp')) return;
                commitBoundedNumber('targetTemp', targetTempDraft, -80, 100, '设定温度', setTargetTempDraft, 22);
              }}
              onPressEnter={(event) => {
                enterBlur.mark('targetTemp');
                commitBoundedNumber(
                  'targetTemp',
                  readEnterNumberValue(event, targetTempDraft),
                  -80,
                  100,
                  '设定温度',
                  setTargetTempDraft,
                  22
                );
                blurEnterTarget(event);
              }}
            />
          </div>
        </>
      )}

      {profile.subType === 'tank' && (
        <>
          <div className="property-row">
            <span>储存介质</span>
            <Input
              size="small"
              aria-label="储存介质"
              placeholder="可选"
              maxLength={120}
              value={mediumDraft}
              disabled={disabled}
              onFocus={() => enterBlur.clear('tankMedium')}
              onChange={(event) => {
                enterBlur.clear('tankMedium');
                setMediumDraft(event.target.value);
              }}
              onBlur={() => {
                if (enterBlur.consume('tankMedium')) return;
                commitOptionalText('medium', mediumDraft, 120, setMediumDraft);
              }}
              onPressEnter={(event) => {
                enterBlur.mark('tankMedium');
                commitOptionalText('medium', readEnterRawValue(event, mediumDraft) ?? mediumDraft, 120, setMediumDraft);
                blurEnterTarget(event);
              }}
            />
          </div>
          <div className="property-row">
            <span>容积 (m³)</span>
            <InputNumber
              size="small"
              aria-label="容积 (m³)"
              min={0}
              max={1_000_000}
              value={capacityDraft}
              disabled={disabled}
              onFocus={() => enterBlur.clear('capacityM3')}
              onChange={(next) => {
                enterBlur.clear('capacityM3');
                setCapacityDraft(next);
              }}
              onBlur={() => {
                if (enterBlur.consume('capacityM3')) return;
                commitBoundedNumber('capacityM3', capacityDraft, 0, 1_000_000, '容积', setCapacityDraft, 50);
              }}
              onPressEnter={(event) => {
                enterBlur.mark('capacityM3');
                commitBoundedNumber(
                  'capacityM3',
                  readEnterNumberValue(event, capacityDraft),
                  0,
                  1_000_000,
                  '容积',
                  setCapacityDraft,
                  50
                );
                blurEnterTarget(event);
              }}
            />
          </div>
          <div className="warehouse-slider-block">
            <div className="property-row">
              <span>当前液位 (%)</span>
              <InputNumber
                size="small"
                aria-label="当前液位 (%)"
                min={0}
                max={100}
                step={1}
                value={levelDraft}
                disabled={disabled}
                onFocus={() => enterBlur.clear('levelPct')}
                onChange={(v) => {
                  enterBlur.clear('levelPct');
                  if (v !== null && Number.isFinite(v)) setLevelDraft(v);
                }}
                onBlur={() => {
                  if (enterBlur.consume('levelPct')) return;
                  commitBoundedNumber('levelPct', levelDraft, 0, 100, '当前液位', setLevelDraft, 65);
                }}
                onPressEnter={(event) => {
                  enterBlur.mark('levelPct');
                  commitBoundedNumber(
                    'levelPct',
                    readEnterNumberValue(event, levelDraft),
                    0,
                    100,
                    '当前液位',
                    setLevelDraft,
                    65
                  );
                  blurEnterTarget(event);
                }}
              />
            </div>
            <Slider
              min={0}
              max={100}
              step={1}
              value={levelDraft}
              disabled={disabled}
              onChange={setLevelDraft}
              onChangeComplete={(value) => commitBoundedNumber('levelPct', value, 0, 100, '当前液位', setLevelDraft, 65)}
            />
          </div>
          <div className="property-row">
            <span>压力上限 (MPa)</span>
            <InputNumber
              size="small"
              aria-label="压力上限 (MPa)"
              min={0}
              max={100_000}
              step={0.1}
              value={pressureDraft}
              disabled={disabled}
              onFocus={() => enterBlur.clear('pressureLimit')}
              onChange={(next) => {
                enterBlur.clear('pressureLimit');
                setPressureDraft(next);
              }}
              onBlur={() => {
                if (enterBlur.consume('pressureLimit')) return;
                commitBoundedNumber('pressureLimit', pressureDraft, 0, 100_000, '压力上限', setPressureDraft, 0.8);
              }}
              onPressEnter={(event) => {
                enterBlur.mark('pressureLimit');
                commitBoundedNumber(
                  'pressureLimit',
                  readEnterNumberValue(event, pressureDraft),
                  0,
                  100_000,
                  '压力上限',
                  setPressureDraft,
                  0.8
                );
                blurEnterTarget(event);
              }}
            />
          </div>
        </>
      )}

      {profile.subType === 'chimney' && (
        <>
          <div className="property-row">
            <span>排放介质</span>
            <Input
              size="small"
              aria-label="排放介质"
              placeholder="可选"
              maxLength={120}
              value={mediumDraft}
              disabled={disabled}
              onFocus={() => enterBlur.clear('chimneyMedium')}
              onChange={(event) => {
                enterBlur.clear('chimneyMedium');
                setMediumDraft(event.target.value);
              }}
              onBlur={() => {
                if (enterBlur.consume('chimneyMedium')) return;
                commitOptionalText('medium', mediumDraft, 120, setMediumDraft);
              }}
              onPressEnter={(event) => {
                enterBlur.mark('chimneyMedium');
                commitOptionalText('medium', readEnterRawValue(event, mediumDraft) ?? mediumDraft, 120, setMediumDraft);
                blurEnterTarget(event);
              }}
            />
          </div>
          <div className="property-row">
            <span>排放类型</span>
            <Input
              size="small"
              aria-label="排放类型"
              placeholder="可选"
              maxLength={120}
              value={emissionDraft}
              disabled={disabled}
              onFocus={() => enterBlur.clear('emissionType')}
              onChange={(event) => {
                enterBlur.clear('emissionType');
                setEmissionDraft(event.target.value);
              }}
              onBlur={() => {
                if (enterBlur.consume('emissionType')) return;
                commitOptionalText('emissionType', emissionDraft, 120, setEmissionDraft);
              }}
              onPressEnter={(event) => {
                enterBlur.mark('emissionType');
                commitOptionalText(
                  'emissionType',
                  readEnterRawValue(event, emissionDraft) ?? emissionDraft,
                  120,
                  setEmissionDraft
                );
                blurEnterTarget(event);
              }}
            />
          </div>
          <div className="property-row">
            <span>烟囱高度 (m)</span>
            <InputNumber
              size="small"
              aria-label="烟囱高度 (m)"
              min={0}
              max={1000}
              value={stackHeightDraft}
              disabled={disabled}
              onFocus={() => enterBlur.clear('stackHeightM')}
              onChange={(next) => {
                enterBlur.clear('stackHeightM');
                setStackHeightDraft(next);
              }}
              onBlur={() => {
                if (enterBlur.consume('stackHeightM')) return;
                commitBoundedNumber('stackHeightM', stackHeightDraft, 0, 1000, '烟囱高度', setStackHeightDraft, 28);
              }}
              onPressEnter={(event) => {
                enterBlur.mark('stackHeightM');
                commitBoundedNumber(
                  'stackHeightM',
                  readEnterNumberValue(event, stackHeightDraft),
                  0,
                  1000,
                  '烟囱高度',
                  setStackHeightDraft,
                  28
                );
                blurEnterTarget(event);
              }}
            />
          </div>
          <div className="property-row">
            <span>排烟温度 (℃)</span>
            <InputNumber
              size="small"
              aria-label="排烟温度 (℃)"
              min={-100}
              max={1500}
              value={tempCDraft}
              disabled={disabled}
              onFocus={() => enterBlur.clear('temperatureC')}
              onChange={(next) => {
                enterBlur.clear('temperatureC');
                setTempCDraft(next);
              }}
              onBlur={() => {
                if (enterBlur.consume('temperatureC')) return;
                commitBoundedNumber('temperatureC', tempCDraft, -100, 1500, '排烟温度', setTempCDraft, 45);
              }}
              onPressEnter={(event) => {
                enterBlur.mark('temperatureC');
                commitBoundedNumber(
                  'temperatureC',
                  readEnterNumberValue(event, tempCDraft),
                  -100,
                  1500,
                  '排烟温度',
                  setTempCDraft,
                  45
                );
                blurEnterTarget(event);
              }}
            />
          </div>
        </>
      )}

      {profile.subType === 'server-rack' && (
        <>
          <div className="property-row">
            <span>机柜编号</span>
            <Input
              size="small"
              aria-label="机柜编号"
              placeholder="可选"
              maxLength={64}
              value={rackCodeDraft}
              disabled={disabled}
              onFocus={() => enterBlur.clear('rackCode')}
              onChange={(event) => {
                enterBlur.clear('rackCode');
                setRackCodeDraft(event.target.value);
              }}
              onBlur={() => {
                if (enterBlur.consume('rackCode')) return;
                commitOptionalText('rackCode', rackCodeDraft, 64, setRackCodeDraft);
              }}
              onPressEnter={(event) => {
                enterBlur.mark('rackCode');
                commitOptionalText('rackCode', readEnterRawValue(event, rackCodeDraft) ?? rackCodeDraft, 64, setRackCodeDraft);
                blurEnterTarget(event);
              }}
            />
          </div>
          <div className="property-row">
            <span>总机位 (U)</span>
            <InputNumber
              size="small"
              aria-label="总机位 (U)"
              min={1}
              max={128}
              precision={0}
              value={totalUDraft}
              disabled={disabled}
              onFocus={() => enterBlur.clear('totalU')}
              onChange={(next) => {
                enterBlur.clear('totalU');
                setTotalUDraft(next);
              }}
              onBlur={() => {
                if (enterBlur.consume('totalU')) return;
                commitTotalU(totalUDraft);
              }}
              onPressEnter={(event) => {
                enterBlur.mark('totalU');
                commitTotalU(readEnterNumberValue(event, totalUDraft));
                blurEnterTarget(event);
              }}
            />
          </div>
          <div className="property-row">
            <span>已用机位</span>
            <InputNumber
              size="small"
              aria-label="已用机位"
              min={0}
              max={profile.totalU ?? 42}
              precision={0}
              value={usedUDraft}
              disabled={disabled}
              onFocus={() => enterBlur.clear('usedU')}
              onChange={(next) => {
                enterBlur.clear('usedU');
                setUsedUDraft(next);
              }}
              onBlur={() => {
                if (enterBlur.consume('usedU')) return;
                commitUsedU(usedUDraft);
              }}
              onPressEnter={(event) => {
                enterBlur.mark('usedU');
                commitUsedU(readEnterNumberValue(event, usedUDraft));
                blurEnterTarget(event);
              }}
            />
          </div>
          <div className="property-row">
            <span>额定功率 (kW)</span>
            <InputNumber
              size="small"
              aria-label="额定功率 (kW)"
              min={0}
              max={100_000}
              step={0.5}
              value={powerDraft}
              disabled={disabled}
              onFocus={() => enterBlur.clear('powerKw')}
              onChange={(next) => {
                enterBlur.clear('powerKw');
                setPowerDraft(next);
              }}
              onBlur={() => {
                if (enterBlur.consume('powerKw')) return;
                commitBoundedNumber('powerKw', powerDraft, 0, 100_000, '额定功率', setPowerDraft, 8.5);
              }}
              onPressEnter={(event) => {
                enterBlur.mark('powerKw');
                commitBoundedNumber(
                  'powerKw',
                  readEnterNumberValue(event, powerDraft),
                  0,
                  100_000,
                  '额定功率',
                  setPowerDraft,
                  8.5
                );
                blurEnterTarget(event);
              }}
            />
          </div>
          <div className="warehouse-slider-block">
            <div className="property-row">
              <span>柜门开合角 (°)</span>
              <InputNumber
                size="small"
                aria-label="柜门开合角 / 开门角度 (doorOpenDeg)"
                min={0}
                max={110}
                precision={0}
                value={doorDegDraft}
                disabled={disabled}
                controls={false}
                onFocus={() => enterBlur.clear('doorOpenDeg')}
                onChange={(val) => {
                  enterBlur.clear('doorOpenDeg');
                  if (val !== null && Number.isFinite(val)) setDoorDegDraft(val);
                }}
                onBlur={() => {
                  if (enterBlur.consume('doorOpenDeg')) return;
                  commitDoorDeg(doorDegDraft);
                }}
                onPressEnter={(event) => {
                  enterBlur.mark('doorOpenDeg');
                  commitDoorDeg(readEnterNumberValue(event, doorDegDraft));
                  blurEnterTarget(event);
                }}
              />
            </div>
            <Slider
              min={0}
              max={110}
              step={1}
              value={clamp(doorDegDraft, 0, 110)}
              disabled={disabled}
              onChange={(val) => {
                setDoorDegDraft(val);
                onPreview?.({ ...profile, doorOpenDeg: val });
              }}
              onChangeComplete={(val) => commitDoorDeg(val)}
            />
          </div>
        </>
      )}
    </div>
  );
}
