import { Alert, App as AntApplication, Button, InputNumber, Select } from 'antd';
import { resolveModelParameters } from '@engine/capabilities';
import type { JsonValue, ProjectAsset, SceneEntity } from '@shared/types';
import { updateEntity } from '../sceneOps';
import { HexColorField } from './HexColorField';

export interface ModelParameterFieldsProps {
  entity: SceneEntity;
  assets: ProjectAsset[];
  disabled: boolean;
}

export function ModelParameterFields({ entity, assets, disabled }: ModelParameterFieldsProps) {
  const { message } = AntApplication.useApp();
  const asset = assets.find((item) => item.assetId === entity.assetId && item.kind === 'model');
  if (!asset) return <Alert type="error" showIcon title="模型资源不可用" />;

  let resolved: ReturnType<typeof resolveModelParameters>;
  try {
    resolved = resolveModelParameters(asset, entity.parameters.modelParameters, assets);
  } catch (error) {
    return (
      <Alert
        type="error"
        showIcon
        title="模型参数声明无效"
        description={error instanceof Error ? error.message : undefined}
      />
    );
  }

  async function update(key: string, value: JsonValue) {
    try {
      await updateEntity(entity.entityId, (next) => {
        const current = next.parameters.modelParameters;
        const values = current && typeof current === 'object' && !Array.isArray(current) ? current : {};
        next.parameters.modelParameters = { ...values, [key]: value };
      });
    } catch (error) {
      void message.error(error instanceof Error ? error.message : '无法更新模型参数');
    }
  }

  async function replaceAsset(assetId: string) {
    const target = assets.find((item) => item.assetId === assetId && item.kind === 'model');
    if (!target) return;
    try {
      const compatibility = resolveModelParameters(target, entity.parameters.modelParameters, assets);
      await updateEntity(entity.entityId, (next) => {
        next.assetId = assetId;
        delete next.parameters.animationIndex;
        delete next.parameters.materialVariant;
      });
      const animationNote = entity.parameters.animationIndex === undefined ? '' : '动画选择已重置。';
      if (compatibility.incompatible.length) {
        void message.warning(
          `部分旧参数不适用于新模型：${compatibility.incompatible.join('、')}；请检查后清理。${animationNote}`
        );
      } else {
        void message.success(`模型已替换；兼容的同名参数已保留。${animationNote}`);
      }
    } catch (error) {
      void message.error(error instanceof Error ? error.message : '无法替换模型');
    }
  }

  return (
    <div className="model-parameter-fields">
      <div className="property-row">
        <span>模型资源</span>
        <Select
          aria-label="替换模型资源"
          value={asset.assetId}
          disabled={disabled}
          options={assets
            .filter((item) => item.kind === 'model')
            .map((item) => ({ value: item.assetId, label: item.name }))}
          onChange={(value: string) => void replaceAsset(value)}
        />
      </div>
      <div className="property-row">
        <span>参数脚本</span>
        <Select
          aria-label="模型参数脚本"
          allowClear
          placeholder="不使用脚本"
          value={typeof entity.parameters.scriptAssetId === 'string' ? entity.parameters.scriptAssetId : undefined}
          disabled={disabled || !resolved.pack}
          options={assets
            .filter((item) => item.kind === 'script')
            .map((item) => ({ value: item.assetId, label: item.name }))}
          onChange={(scriptAssetId: string | undefined) =>
            void updateEntity(entity.entityId, (next) => {
              if (scriptAssetId) next.parameters.scriptAssetId = scriptAssetId;
              else delete next.parameters.scriptAssetId;
            }).catch((error: unknown) => message.error(error instanceof Error ? error.message : '无法设置参数脚本'))
          }
        />
      </div>
      <p className="dialog-hint">
        脚本默认不执行；每次预览或 Viewer 中均需单独授权，只能读取参数与消息并返回参数变更。
      </p>
      {resolved.incompatible.length > 0 && (
        <Alert
          type="warning"
          showIcon
          title="存在不兼容的实例参数"
          description={`以下参数暂用模型默认值，导出前请清理：${resolved.incompatible.join('、')}`}
          action={
            <Button
              size="small"
              disabled={disabled}
              onClick={() =>
                void updateEntity(entity.entityId, (next) => {
                  next.parameters.modelParameters = { ...resolved.compatible };
                }).catch((error: unknown) => message.error(error instanceof Error ? error.message : '无法清理参数'))
              }
            >
              清理
            </Button>
          }
        />
      )}
      {!resolved.pack ? (
        <p className="dialog-hint">此模型包未声明可编辑参数。</p>
      ) : (
        <>
          <p className="dialog-hint">仅显示模型包声明的参数；实例值随场景保存，不会修改原始资源。</p>
          {resolved.pack.parameters.map((definition) => {
            const value = resolved.values.get(definition.key);
            if (definition.kind === 'number') {
              return (
                <div className="property-row" key={definition.key}>
                  <span>{definition.label}</span>
                  <InputNumber
                    aria-label={definition.label}
                    min={definition.min}
                    max={definition.max}
                    step={definition.target.kind === 'node-rotation' ? 1 : 0.05}
                    value={value as number}
                    disabled={disabled}
                    onChange={(next) => {
                      if (next !== null && Number.isFinite(next) && next >= definition.min && next <= definition.max) {
                        void update(definition.key, { value: next });
                      }
                    }}
                  />
                </div>
              );
            }
            if (definition.kind === 'color') {
              return (
                <div className="property-row" key={definition.key}>
                  <span>{definition.label}</span>
                  <HexColorField
                    label={definition.label}
                    value={value as string}
                    disabled={disabled}
                    onCommit={(next) => void update(definition.key, { value: next })}
                  />
                </div>
              );
            }
            return (
              <div
                className="property-row"
                key={definition.key}
                onDragOver={(event) => {
                  if (!disabled && event.dataTransfer.types.includes('application/x-twin-studio-image')) {
                    event.preventDefault();
                  }
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  const imageAssetId = event.dataTransfer.getData('application/x-twin-studio-image');
                  if (!disabled && assets.some((item) => item.assetId === imageAssetId && item.kind === 'image')) {
                    void update(definition.key, { imageAssetId });
                  }
                }}
              >
                <span>{definition.label}</span>
                <Select
                  aria-label={definition.label}
                  allowClear
                  placeholder="使用模型原图"
                  value={typeof value === 'string' ? value : undefined}
                  disabled={disabled}
                  options={assets
                    .filter((item) => item.kind === 'image')
                    .map((item) => ({ value: item.assetId, label: item.name }))}
                  onChange={(imageAssetId: string | undefined) =>
                    void update(definition.key, { imageAssetId: imageAssetId ?? null })
                  }
                />
              </div>
            );
          })}
          <p className="dialog-hint">贴图只能选择或拖入当前项目已登记的图片；清空选择后使用模型原图。</p>
        </>
      )}
    </div>
  );
}
