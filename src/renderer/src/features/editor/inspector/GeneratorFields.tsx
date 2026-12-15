import { useEffect, useState } from 'react';
import { Alert, App as AntApplication, Input, InputNumber, Select } from 'antd';
import { pathSegments } from '@shared/mqtt-fields';
import { ModelGeneratorParametersSchema } from '@shared/schema';
import type { ModelGeneratorParameters, ProjectAsset, SceneEntity } from '@shared/types';
import { updateEntity } from '../sceneOps';
import { blurEnterTarget, readEnterRawValue, useEnterBlurGuard } from './NumberField';

type GeneratorPath = 'idPath' | 'positionPath' | 'rotationPath' | 'scalePath';

export interface GeneratorFieldsProps {
  entity: SceneEntity;
  assets: ProjectAsset[];
  disabled: boolean;
}

export function GeneratorFields({ entity, assets, disabled }: GeneratorFieldsProps) {
  const { message } = AntApplication.useApp();
  const result = ModelGeneratorParametersSchema.safeParse(entity.parameters);
  const [paths, setPaths] = useState<Record<GeneratorPath, string>>({
    idPath: '',
    positionPath: '',
    rotationPath: '',
    scalePath: ''
  });
  const enterBlur = useEnterBlurGuard();

  useEffect(() => {
    const read = (key: GeneratorPath) => (typeof entity.parameters[key] === 'string' ? (entity.parameters[key] as string) : '');
    setPaths({
      idPath: read('idPath'),
      positionPath: read('positionPath'),
      rotationPath: read('rotationPath'),
      scalePath: read('scalePath')
    });
  }, [
    entity.entityId,
    entity.parameters.idPath,
    entity.parameters.positionPath,
    entity.parameters.rotationPath,
    entity.parameters.scalePath
  ]);

  if (!result.success) {
    return (
      <Alert
        type="error"
        showIcon
        title="生成器参数无效"
        description={result.error.issues[0]?.message}
      />
    );
  }
  const config = result.data;
  const fields: Array<{ key: GeneratorPath; label: string; optional?: boolean }> = [
    { key: 'idPath', label: '实例编号字段' },
    { key: 'positionPath', label: '实例位置字段' },
    { key: 'rotationPath', label: '实例旋转字段', optional: true },
    { key: 'scalePath', label: '实例缩放字段', optional: true }
  ];

  async function change(update: (draft: ModelGeneratorParameters) => void): Promise<boolean> {
    try {
      await updateEntity(entity.entityId, (next) => {
        const draft = ModelGeneratorParametersSchema.parse(next.parameters);
        update(draft);
        next.parameters = { ...draft };
      });
      return true;
    } catch (error) {
      void message.error(error instanceof Error ? error.message : '无法更新生成器');
      return false;
    }
  }

  async function commitPath(key: GeneratorPath, optional: boolean, raw?: string) {
    const value = (raw ?? paths[key]).trim();
    try {
      if (!value && !optional) throw new Error('必填字段路径不能为空');
      if (value) pathSegments(value);
      if (
        value !== config[key] &&
        !(await change((draft) => {
          draft[key] = value;
        }))
      ) {
        setPaths((current) => ({ ...current, [key]: config[key] }));
      } else {
        setPaths((current) => ({ ...current, [key]: value }));
      }
    } catch (error) {
      setPaths((current) => ({ ...current, [key]: config[key] }));
      void message.error(error instanceof Error ? error.message : '字段路径无效');
    }
  }

  return (
    <div className="generator-fields">
      <p className="dialog-hint">设备绑定的状态字段必须是完整实例数组快照。位置使用场景坐标（米）；移动此标记不会改变实例坐标。</p>
      <div className="property-row">
        <span>模板模型</span>
        <Select
          aria-label="生成器模板模型"
          value={entity.assetId}
          disabled={disabled}
          options={assets
            .filter((asset) => asset.kind === 'model')
            .map((asset) => ({ value: asset.assetId, label: asset.name }))}
          onChange={(value: string) =>
            void updateEntity(entity.entityId, (next) => {
              next.assetId = value;
            }).catch((error: unknown) => message.error(error instanceof Error ? error.message : '无法更换模板模型'))
          }
        />
      </div>
      {fields.map((field) => (
        <div className="property-row" key={field.key}>
          <span>
            {field.label}
            {field.optional ? '（可选）' : ''}
          </span>
          <Input
            aria-label={field.label}
            maxLength={300}
            value={paths[field.key]}
            disabled={disabled}
            onFocus={() => enterBlur.clear(field.key)}
            onChange={(event) => {
              enterBlur.clear(field.key);
              setPaths((current) => ({ ...current, [field.key]: event.target.value }));
            }}
            onBlur={() => {
              if (enterBlur.consume(field.key)) return;
              void commitPath(field.key, Boolean(field.optional));
            }}
            onPressEnter={(event) => {
              enterBlur.mark(field.key);
              void commitPath(field.key, Boolean(field.optional), readEnterRawValue(event, paths[field.key]));
              blurEnterTarget(event);
            }}
          />
        </div>
      ))}
      <div className="property-row">
        <span>实例数量上限</span>
        <InputNumber
          aria-label="生成器实例数量上限"
          min={1}
          max={200}
          precision={0}
          value={config.maxInstances}
          disabled={disabled}
          onChange={(value) => {
            if (value !== null && Number.isInteger(value) && value >= 1 && value <= 200) {
              void change((draft) => {
                draft.maxInstances = value;
              });
            }
          }}
        />
      </div>
      <p className="dialog-hint">
        位置和缩放为三元素数组，旋转为四元数 [x, y, z, w]。在 MQTT 绑定中配置状态字段、场景坐标、事件时间和有效期；生成的实例不会保存到编辑场景。
      </p>
    </div>
  );
}
