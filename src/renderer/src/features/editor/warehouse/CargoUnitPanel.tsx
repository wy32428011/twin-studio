import { useEffect, useState } from 'react';
import { App as AntApplication, Input, InputNumber, Select } from 'antd';
import type { CargoUnitProfile } from '@shared/warehouse';
import {
  blurEnterTarget,
  readEnterNumberValue,
  readEnterRawValue,
  useEnterBlurGuard
} from '../inspector/NumberField';
import type { WarehousePanelProps } from './RackStoragePanel';

export function CargoUnitPanel({ profile, disabled, onCommit }: WarehousePanelProps<CargoUnitProfile>) {
  const { message } = AntApplication.useApp();
  const [skuDraft, setSkuDraft] = useState(profile.sku);
  const [nameDraft, setNameDraft] = useState(profile.cargoName);
  const [weightDraft, setWeightDraft] = useState<number | null>(profile.weightKg);
  const [qtyDraft, setQtyDraft] = useState<number | null>(profile.quantity);
  const enterBlur = useEnterBlurGuard();

  useEffect(() => {
    setSkuDraft(profile.sku);
    setNameDraft(profile.cargoName);
    setWeightDraft(profile.weightKg);
    setQtyDraft(profile.quantity);
  }, [profile.sku, profile.cargoName, profile.weightKg, profile.quantity]);

  function commitSku(raw: string) {
    const trimmed = raw.trim();
    if (!trimmed) {
      setSkuDraft(profile.sku);
      void message.warning('SKU 不能为空');
      return;
    }
    setSkuDraft(trimmed);
    if (trimmed !== profile.sku) onCommit({ ...profile, sku: trimmed });
  }

  function commitCargoName(raw: string) {
    const trimmed = raw.trim();
    if (!trimmed) {
      setNameDraft(profile.cargoName);
      void message.warning('货物名称不能为空');
      return;
    }
    setNameDraft(trimmed);
    if (trimmed !== profile.cargoName) onCommit({ ...profile, cargoName: trimmed });
  }

  function commitWeight(raw: number | null) {
    if (raw === null || !Number.isFinite(raw) || raw < 0 || raw > 100_000) {
      setWeightDraft(profile.weightKg);
      void message.warning('单重必须为 0 ~ 100000 kg');
      return;
    }
    setWeightDraft(raw);
    if (raw !== profile.weightKg) onCommit({ ...profile, weightKg: raw });
  }

  function commitQuantity(raw: number | null) {
    if (raw === null || !Number.isFinite(raw) || raw < 1 || raw > 1_000_000) {
      setQtyDraft(profile.quantity);
      void message.warning('数量必须为 1 ~ 1000000 的整数');
      return;
    }
    const val = Math.round(raw);
    setQtyDraft(val);
    if (val !== profile.quantity) onCommit({ ...profile, quantity: val });
  }

  return (
    <div className="warehouse-fields">
      <div className="property-row">
        <span>SKU</span>
        <Input
          size="small"
          aria-label="SKU"
          maxLength={64}
          value={skuDraft}
          disabled={disabled}
          onFocus={() => enterBlur.clear('sku')}
          onChange={(event) => {
            enterBlur.clear('sku');
            setSkuDraft(event.target.value);
          }}
          onBlur={() => {
            if (enterBlur.consume('sku')) return;
            commitSku(skuDraft);
          }}
          onPressEnter={(event) => {
            enterBlur.mark('sku');
            commitSku(readEnterRawValue(event, skuDraft) ?? skuDraft);
            blurEnterTarget(event);
          }}
        />
      </div>
      <div className="property-row">
        <span>货物名称</span>
        <Input
          size="small"
          aria-label="货物名称"
          maxLength={120}
          value={nameDraft}
          disabled={disabled}
          onFocus={() => enterBlur.clear('cargoName')}
          onChange={(event) => {
            enterBlur.clear('cargoName');
            setNameDraft(event.target.value);
          }}
          onBlur={() => {
            if (enterBlur.consume('cargoName')) return;
            commitCargoName(nameDraft);
          }}
          onPressEnter={(event) => {
            enterBlur.mark('cargoName');
            commitCargoName(readEnterRawValue(event, nameDraft) ?? nameDraft);
            blurEnterTarget(event);
          }}
        />
      </div>
      <div className="property-row">
        <span>单重 (kg)</span>
        <InputNumber
          size="small"
          aria-label="单重 (kg)"
          min={0}
          max={100_000}
          step={0.5}
          value={weightDraft}
          disabled={disabled}
          onFocus={() => enterBlur.clear('weightKg')}
          onChange={(next) => {
            enterBlur.clear('weightKg');
            setWeightDraft(next);
          }}
          onBlur={() => {
            if (enterBlur.consume('weightKg')) return;
            commitWeight(weightDraft);
          }}
          onPressEnter={(event) => {
            enterBlur.mark('weightKg');
            commitWeight(readEnterNumberValue(event, weightDraft));
            blurEnterTarget(event);
          }}
        />
      </div>
      <div className="property-row">
        <span>数量</span>
        <InputNumber
          size="small"
          aria-label="数量"
          min={1}
          max={1_000_000}
          precision={0}
          value={qtyDraft}
          disabled={disabled}
          onFocus={() => enterBlur.clear('quantity')}
          onChange={(next) => {
            enterBlur.clear('quantity');
            setQtyDraft(next);
          }}
          onBlur={() => {
            if (enterBlur.consume('quantity')) return;
            commitQuantity(qtyDraft);
          }}
          onPressEnter={(event) => {
            enterBlur.mark('quantity');
            commitQuantity(readEnterNumberValue(event, qtyDraft));
            blurEnterTarget(event);
          }}
        />
      </div>
      <div className="property-row">
        <span>存储类型</span>
        <Select<CargoUnitProfile['storageType']>
          size="small"
          aria-label="存储类型"
          value={profile.storageType}
          disabled={disabled}
          options={[
            { value: 'pallet', label: '托盘 (pallet)' },
            { value: 'carton', label: '纸箱 (carton)' },
            { value: 'tote', label: '料箱 (tote)' },
            { value: 'container', label: '集装箱 (container)' },
            { value: 'cold-chain', label: '冷链 (cold-chain)' },
            { value: 'hazmat', label: '危化品 (hazmat)' }
          ]}
          onChange={(storageType) => onCommit({ ...profile, storageType })}
        />
      </div>
      <div className="property-row">
        <span>流转状态</span>
        <Select<CargoUnitProfile['flowStatus']>
          size="small"
          aria-label="流转状态"
          value={profile.flowStatus}
          disabled={disabled}
          options={[
            { value: 'inbound', label: '待入库 (inbound)' },
            { value: 'stored', label: '在库 (stored)' },
            { value: 'picking', label: '拣选中 (picking)' },
            { value: 'outbound', label: '待出库 (outbound)' },
            { value: 'hold', label: '冻结滞留 (hold)' }
          ]}
          onChange={(flowStatus) => onCommit({ ...profile, flowStatus })}
        />
      </div>
    </div>
  );
}
