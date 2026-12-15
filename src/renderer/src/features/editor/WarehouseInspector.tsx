import { Alert, App as AntApplication, Button, Select, Tag } from 'antd';
import {
  builtinModelForAsset,
  findBuiltinModel
} from '@shared/builtin-models';
import type { ProjectAsset, SceneEntity } from '@shared/types';
import {
  WAREHOUSE_CATEGORIES,
  WAREHOUSE_CATEGORY_LABELS,
  WarehouseProfileSchema,
  createDefaultWarehouseProfile,
  type WarehouseCategory,
  type WarehouseProfile
} from '@shared/warehouse';
import { getRuntime } from './runtimeRef';
import { updateEntityVariant, updateEntityWarehouse } from './sceneOps';
import { CargoUnitPanel } from './warehouse/CargoUnitPanel';
import { ConveyorSorterPanel } from './warehouse/ConveyorSorterPanel';
import { FacilityInfraPanel } from './warehouse/FacilityInfraPanel';
import { RackStoragePanel } from './warehouse/RackStoragePanel';
import { RobotAgvPanel } from './warehouse/RobotAgvPanel';
import { SensorGatePanel } from './warehouse/SensorGatePanel';
import './editor-panels.css';

export interface WarehouseInspectorProps {
  entity: SceneEntity;
  assets: ProjectAsset[];
  disabled: boolean;
  runtimeLoading: boolean;
}

export function WarehouseInspector({
  entity,
  assets,
  disabled,
  runtimeLoading
}: WarehouseInspectorProps) {
  const { message } = AntApplication.useApp();

  if (entity.kind !== 'model' && entity.parameters.warehouse === undefined) {
    return null;
  }

  const asset = entity.assetId
    ? assets.find((item) => item.assetId === entity.assetId)
    : undefined;
  const builtin = asset
    ? builtinModelForAsset(asset) ??
      (typeof asset.metadata.builtinKey === 'string'
        ? findBuiltinModel(asset.metadata.builtinKey)
        : undefined)
    : undefined;

  const variants =
    entity.kind === 'model'
      ? getRuntime()?.getEntityMaterialVariants(entity.entityId) ?? []
      : [];
  const currentVariant =
    typeof entity.parameters.materialVariant === 'string'
      ? entity.parameters.materialVariant
      : undefined;

  const parsedProfile =
    entity.parameters.warehouse !== undefined
      ? WarehouseProfileSchema.safeParse(entity.parameters.warehouse)
      : null;
  const profile = parsedProfile?.success ? parsedProfile.data : null;

  async function commitProfile(next: WarehouseProfile | null) {
    try {
      await updateEntityWarehouse(entity.entityId, next);
    } catch (error) {
      void message.error(error instanceof Error ? error.message : '无法更新仓储属性');
    }
  }

  async function commitVariant(variant: string | null) {
    try {
      await updateEntityVariant(entity.entityId, variant);
    } catch (error) {
      void message.error(error instanceof Error ? error.message : '无法切换材质变体');
    }
  }

  function previewProfile(next: WarehouseProfile) {
    getRuntime()?.applyWarehouseVisuals(entity.entityId, next);
  }

  const categoryOptions = WAREHOUSE_CATEGORIES.map((category) => ({
    value: category,
    label: WAREHOUSE_CATEGORY_LABELS[category]
  }));

  return (
    <div className="inspector-section warehouse-inspector" data-testid="warehouse-inspector">
      <div className="warehouse-inspector-header">
        <h4>仓储属性</h4>
        {profile && (
          <Tag color="blue">
            {profile.category === 'facility-infra' ? `${profile.category}/${profile.subType}` : profile.category}
          </Tag>
        )}
      </div>

      {entity.kind === 'model' && (variants.length > 0 || currentVariant !== undefined) && (
        <div className="property-row">
          <span>材质变体</span>
          <Select<string>
            size="small"
            allowClear
            aria-label="材质变体"
            placeholder="默认材质"
            value={currentVariant}
            disabled={disabled || runtimeLoading}
            options={variants.map((name) => ({ value: name, label: name }))}
            onChange={(value) => void commitVariant(value ?? null)}
          />
        </div>
      )}

      {parsedProfile && !parsedProfile.success && (
        <Alert
          className="warehouse-alert"
          type="warning"
          showIcon
          title="仓储档案格式异常"
          description={parsedProfile.error.issues[0]?.message}
        />
      )}

      {!profile ? (
        <div className="warehouse-unassigned">
          <p className="dialog-hint">
            为模型指定仓储设备分类后，可配置专属业务字段并同步三维运行态视觉状态。
          </p>
          {builtin && (
            <Button
              size="small"
              type="primary"
              block
              disabled={disabled}
              onClick={() => void commitProfile(structuredClone(builtin.defaultWarehouseProfile))}
            >
              应用默认仓储档案（{WAREHOUSE_CATEGORY_LABELS[builtin.warehouseCategory]}）
            </Button>
          )}
          <div className="property-row">
            <span>仓储设备分类</span>
            <Select<WarehouseCategory>
              size="small"
              aria-label="仓储设备分类"
              placeholder="标记为仓储对象"
              disabled={disabled}
              options={categoryOptions}
              onChange={(category) => void commitProfile(createDefaultWarehouseProfile(category))}
            />
          </div>
        </div>
      ) : (
        <>
          <div className="property-row">
            <span>仓储设备分类</span>
            <Select<WarehouseCategory>
              size="small"
              aria-label="仓储设备分类"
              value={profile.category}
              disabled={disabled}
              options={categoryOptions}
              onChange={(category) => {
                if (category !== profile.category) {
                  void commitProfile(createDefaultWarehouseProfile(category));
                }
              }}
            />
          </div>

          {profile.category === 'rack-storage' && (
            <RackStoragePanel
              profile={profile}
              disabled={disabled}
              onCommit={(next) => void commitProfile(next)}
            />
          )}
          {profile.category === 'conveyor-sorter' && (
            <ConveyorSorterPanel
              profile={profile}
              disabled={disabled}
              onCommit={(next) => void commitProfile(next)}
            />
          )}
          {profile.category === 'robot-agv' && (
            <RobotAgvPanel
              profile={profile}
              disabled={disabled}
              onCommit={(next) => void commitProfile(next)}
            />
          )}
          {profile.category === 'sensor-gate' && (
            <SensorGatePanel
              profile={profile}
              disabled={disabled}
              onCommit={(next) => void commitProfile(next)}
            />
          )}
          {profile.category === 'cargo-unit' && (
            <CargoUnitPanel
              profile={profile}
              disabled={disabled}
              onCommit={(next) => void commitProfile(next)}
            />
          )}
          {profile.category === 'facility-infra' && (
            <FacilityInfraPanel
              profile={profile}
              disabled={disabled}
              onCommit={(next) => void commitProfile(next)}
              onPreview={previewProfile}
            />
          )}

          <div className="warehouse-footer-actions">
            <Button
              size="small"
              disabled={disabled}
              onClick={() => void commitProfile(null)}
            >
              移除仓储分类
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
