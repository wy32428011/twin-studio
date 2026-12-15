import { useEffect, useState } from 'react';
import { App as AntApplication, Input, InputNumber, Select } from 'antd';
import type { RobotAgvProfile } from '@shared/warehouse';
import {
  blurEnterTarget,
  readEnterNumberValue,
  readEnterRawValue,
  useEnterBlurGuard
} from '../inspector/NumberField';
import type { WarehousePanelProps } from './RackStoragePanel';

export function RobotAgvPanel({ profile, disabled, onCommit }: WarehousePanelProps<RobotAgvProfile>) {
  const { message } = AntApplication.useApp();
  const [codeDraft, setCodeDraft] = useState(profile.code ?? '');
  const [stationDraft, setStationDraft] = useState(profile.stationCode);
  const [payloadDraft, setPayloadDraft] = useState<number | null>(profile.payloadKg);
  const [cycleDraft, setCycleDraft] = useState<number | null>(profile.cycleSec);
  const [batteryDraft, setBatteryDraft] = useState<number | null>(profile.batteryPct ?? 100);
  const [speedDraft, setSpeedDraft] = useState<number | null>(profile.maxSpeedMps ?? 2.5);
  const [radiusDraft, setRadiusDraft] = useState<number | null>(profile.workRadiusM ?? 2.2);
  const enterBlur = useEnterBlurGuard();

  useEffect(() => {
    setCodeDraft(profile.code ?? '');
    setStationDraft(profile.stationCode);
    setPayloadDraft(profile.payloadKg);
    setCycleDraft(profile.cycleSec);
    setBatteryDraft(profile.batteryPct ?? 100);
    setSpeedDraft(profile.maxSpeedMps ?? 2.5);
    setRadiusDraft(profile.workRadiusM ?? 2.2);
  }, [
    profile.code,
    profile.stationCode,
    profile.payloadKg,
    profile.cycleSec,
    profile.batteryPct,
    profile.maxSpeedMps,
    profile.workRadiusM
  ]);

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

  function commitStation(raw: string) {
    const trimmed = raw.trim();
    if (!trimmed) {
      setStationDraft(profile.stationCode);
      void message.warning('工位编号不能为空');
      return;
    }
    setStationDraft(trimmed);
    if (trimmed !== profile.stationCode) onCommit({ ...profile, stationCode: trimmed });
  }

  function commitBounded(
    key: 'payloadKg' | 'cycleSec' | 'batteryPct' | 'maxSpeedMps' | 'workRadiusM',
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
        <span>工位编号</span>
        <Input
          size="small"
          aria-label="工位编号"
          maxLength={64}
          value={stationDraft}
          disabled={disabled}
          onFocus={() => enterBlur.clear('stationCode')}
          onChange={(event) => {
            enterBlur.clear('stationCode');
            setStationDraft(event.target.value);
          }}
          onBlur={() => {
            if (enterBlur.consume('stationCode')) return;
            commitStation(stationDraft);
          }}
          onPressEnter={(event) => {
            enterBlur.mark('stationCode');
            commitStation(readEnterRawValue(event, stationDraft) ?? stationDraft);
            blurEnterTarget(event);
          }}
        />
      </div>
      <div className="property-row">
        <span>作业模式</span>
        <Select<RobotAgvProfile['mode']>
          size="small"
          aria-label="作业模式"
          value={profile.mode}
          disabled={disabled}
          options={[
            { value: 'articulated-arm', label: '关节机械臂' },
            { value: 'amr-nav', label: 'AMR 自主导航' },
            { value: 'agv-track', label: 'AGV 导引轨道' },
            { value: 'gantry', label: '桁架机械手' },
            { value: 'palletizer', label: '码垛机器人' }
          ]}
          onChange={(mode) => onCommit({ ...profile, mode })}
        />
      </div>
      <div className="property-row">
        <span>额定负载 (kg)</span>
        <InputNumber
          size="small"
          aria-label="额定负载 (kg)"
          min={0}
          max={50_000}
          value={payloadDraft}
          disabled={disabled}
          onFocus={() => enterBlur.clear('payloadKg')}
          onChange={(next) => {
            enterBlur.clear('payloadKg');
            setPayloadDraft(next);
          }}
          onBlur={() => {
            if (enterBlur.consume('payloadKg')) return;
            commitBounded('payloadKg', payloadDraft, 0, 50_000, '额定负载', setPayloadDraft, 50);
          }}
          onPressEnter={(event) => {
            enterBlur.mark('payloadKg');
            commitBounded(
              'payloadKg',
              readEnterNumberValue(event, payloadDraft),
              0,
              50_000,
              '额定负载',
              setPayloadDraft,
              50
            );
            blurEnterTarget(event);
          }}
        />
      </div>
      <div className="property-row">
        <span>节拍周期 (s)</span>
        <InputNumber
          size="small"
          aria-label="节拍周期 (s)"
          min={0.1}
          max={3600}
          step={0.5}
          value={cycleDraft}
          disabled={disabled}
          onFocus={() => enterBlur.clear('cycleSec')}
          onChange={(next) => {
            enterBlur.clear('cycleSec');
            setCycleDraft(next);
          }}
          onBlur={() => {
            if (enterBlur.consume('cycleSec')) return;
            commitBounded('cycleSec', cycleDraft, 0.1, 3600, '节拍周期', setCycleDraft, 6);
          }}
          onPressEnter={(event) => {
            enterBlur.mark('cycleSec');
            commitBounded(
              'cycleSec',
              readEnterNumberValue(event, cycleDraft),
              0.1,
              3600,
              '节拍周期',
              setCycleDraft,
              6
            );
            blurEnterTarget(event);
          }}
        />
      </div>
      <div className="property-row">
        <span>电池电量 (%)</span>
        <InputNumber
          size="small"
          aria-label="电池电量 (%)"
          min={0}
          max={100}
          value={batteryDraft}
          disabled={disabled}
          onFocus={() => enterBlur.clear('batteryPct')}
          onChange={(next) => {
            enterBlur.clear('batteryPct');
            setBatteryDraft(next);
          }}
          onBlur={() => {
            if (enterBlur.consume('batteryPct')) return;
            commitBounded('batteryPct', batteryDraft, 0, 100, '电池电量', setBatteryDraft, 100);
          }}
          onPressEnter={(event) => {
            enterBlur.mark('batteryPct');
            commitBounded(
              'batteryPct',
              readEnterNumberValue(event, batteryDraft),
              0,
              100,
              '电池电量',
              setBatteryDraft,
              100
            );
            blurEnterTarget(event);
          }}
        />
      </div>
      <div className="property-row">
        <span>最大速度 (m/s)</span>
        <InputNumber
          size="small"
          aria-label="最大速度 (m/s)"
          min={0}
          max={20}
          step={0.1}
          value={speedDraft}
          disabled={disabled}
          onFocus={() => enterBlur.clear('maxSpeedMps')}
          onChange={(next) => {
            enterBlur.clear('maxSpeedMps');
            setSpeedDraft(next);
          }}
          onBlur={() => {
            if (enterBlur.consume('maxSpeedMps')) return;
            commitBounded('maxSpeedMps', speedDraft, 0, 20, '最大速度', setSpeedDraft, 2.5);
          }}
          onPressEnter={(event) => {
            enterBlur.mark('maxSpeedMps');
            commitBounded(
              'maxSpeedMps',
              readEnterNumberValue(event, speedDraft),
              0,
              20,
              '最大速度',
              setSpeedDraft,
              2.5
            );
            blurEnterTarget(event);
          }}
        />
      </div>
      <div className="property-row">
        <span>工作半径 (m)</span>
        <InputNumber
          size="small"
          aria-label="工作半径 (m)"
          min={0.1}
          max={100}
          step={0.1}
          value={radiusDraft}
          disabled={disabled}
          onFocus={() => enterBlur.clear('workRadiusM')}
          onChange={(next) => {
            enterBlur.clear('workRadiusM');
            setRadiusDraft(next);
          }}
          onBlur={() => {
            if (enterBlur.consume('workRadiusM')) return;
            commitBounded('workRadiusM', radiusDraft, 0.1, 100, '工作半径', setRadiusDraft, 2.2);
          }}
          onPressEnter={(event) => {
            enterBlur.mark('workRadiusM');
            commitBounded(
              'workRadiusM',
              readEnterNumberValue(event, radiusDraft),
              0.1,
              100,
              '工作半径',
              setRadiusDraft,
              2.2
            );
            blurEnterTarget(event);
          }}
        />
      </div>
      <div className="property-row">
        <span>运行状态</span>
        <Select<RobotAgvProfile['status']>
          size="small"
          aria-label="运行状态"
          value={profile.status}
          disabled={disabled}
          options={[
            { value: 'running', label: '运行中 (running)' },
            { value: 'idle', label: '待机 (idle)' },
            { value: 'charging', label: '充电中 (charging)' },
            { value: 'fault', label: '故障告警 (fault)' },
            { value: 'offline', label: '离线 (offline)' }
          ]}
          onChange={(status) => onCommit({ ...profile, status })}
        />
      </div>
    </div>
  );
}
