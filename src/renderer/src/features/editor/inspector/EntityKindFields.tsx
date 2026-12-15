import { useEffect, useRef, useState } from 'react';
import { Alert, App as AntApplication, Input, InputNumber, Select, Switch, Tag } from 'antd';
import type { JsonValue, ProjectAsset, SceneEntity } from '@shared/types';
import { getRuntime } from '../runtimeRef';
import { updateEntity } from '../sceneOps';
import { GeneratorFields } from './GeneratorFields';
import { HexColorField } from './HexColorField';
import { ModelParameterFields } from './ModelParameterFields';
import { blurEnterTarget, readEnterRawValue } from './NumberField';
import { PatrolRouteFields } from './PatrolRouteFields';

export function defaultEntityColor(kind?: string): string {
  if (kind === 'dxf') return '#8fb4cb';
  if (kind === 'poi' || kind === 'location-marker') return '#5eaff0';
  return kind?.endsWith('-light') ? '#ffffff' : '#b8c5cf';
}

function parameterLabels(kind: string): Array<{ key: string; label: string; min?: number; max?: number }> {
  if (kind === 'location-marker') {
    return [
      { key: 'width', label: '宽度', min: 0.000001 },
      { key: 'height', label: '高度', min: 0.000001 },
      { key: 'depth', label: '深度', min: 0.000001 },
      { key: 'opacity', label: '透明度', min: 0, max: 1 }
    ];
  }
  if (kind === 'box') {
    return [
      { key: 'width', label: '宽度', min: 0.000001 },
      { key: 'height', label: '高度', min: 0.000001 },
      { key: 'depth', label: '深度', min: 0.000001 },
      { key: 'roughness', label: '粗糙度', min: 0, max: 1 },
      { key: 'metalness', label: '金属度', min: 0, max: 1 }
    ];
  }
  if (kind === 'sphere') {
    return [
      { key: 'radius', label: '半径', min: 0.000001 },
      { key: 'roughness', label: '粗糙度', min: 0, max: 1 },
      { key: 'metalness', label: '金属度', min: 0, max: 1 }
    ];
  }
  if (kind === 'plane') {
    return [
      { key: 'width', label: '宽度', min: 0.000001 },
      { key: 'height', label: '长度', min: 0.000001 },
      { key: 'roughness', label: '粗糙度', min: 0, max: 1 },
      { key: 'metalness', label: '金属度', min: 0, max: 1 }
    ];
  }
  if (kind === 'cylinder') {
    return [
      { key: 'radiusTop', label: '上半径', min: 0 },
      { key: 'radiusBottom', label: '下半径', min: 0 },
      { key: 'height', label: '高度', min: 0.000001 },
      { key: 'roughness', label: '粗糙度', min: 0, max: 1 },
      { key: 'metalness', label: '金属度', min: 0, max: 1 }
    ];
  }
  if (kind.endsWith('-light')) {
    const fields: Array<{ key: string; label: string; min?: number; max?: number }> = [
      { key: 'intensity', label: '强度', min: 0 }
    ];
    if (kind === 'point-light' || kind === 'spot-light') {
      fields.push({ key: 'distance', label: '距离', min: 0 }, { key: 'decay', label: '衰减', min: 0 });
    }
    if (kind === 'spot-light') {
      fields.push({ key: 'angle', label: '角度', min: 0.001, max: 89.999 }, { key: 'penumbra', label: '半影', min: 0, max: 1 });
    }
    if (kind === 'rect-area-light') {
      fields.push({ key: 'width', label: '宽度', min: 0.000001 }, { key: 'height', label: '高度', min: 0.000001 });
    }
    return fields;
  }
  return [];
}

function numericDefault(key: string): number {
  if (key === 'roughness') return 0.8;
  if (key === 'opacity') return 0.9;
  if (key === 'metalness' || key === 'distance' || key === 'penumbra') return 0;
  if (key === 'decay') return 2;
  if (key === 'angle') return 45;
  if (key === 'radius' || key === 'radiusTop' || key === 'radiusBottom') return 0.5;
  return 1;
}

export interface EntityKindFieldsProps {
  entity: SceneEntity;
  assets: ProjectAsset[];
  disabled: boolean;
  resourcesUnavailable: boolean;
  runtimeLoading: boolean;
}

export function EntityKindFields({
  entity,
  assets,
  disabled,
  resourcesUnavailable,
  runtimeLoading
}: EntityKindFieldsProps) {
  const { message } = AntApplication.useApp();
  const [label, setLabel] = useState('');
  const skipNextLabelBlurRef = useRef(false);

  useEffect(() => {
    setLabel(typeof entity.parameters.label === 'string' ? entity.parameters.label : entity.name);
  }, [entity.entityId, entity.name, entity.parameters.label]);

  async function apply(change: (item: SceneEntity) => void) {
    try {
      await updateEntity(entity.entityId, change);
    } catch (error) {
      void message.error(error instanceof Error ? error.message : '无法更新对象');
    }
  }

  function changeParameter(key: string, value: JsonValue) {
    void apply((next) => {
      next.parameters[key] = value;
    });
  }

  const fields = parameterLabels(entity.kind);
  const animations = entity.kind === 'model' ? getRuntime()?.getModelAnimations(entity.entityId) ?? [] : [];
  const animationIndex =
    typeof entity.parameters.animationIndex === 'number'
      ? entity.parameters.animationIndex
      : animations.length
        ? 0
        : -1;
  const dxfInfo = entity.kind === 'dxf' ? getRuntime()?.getDxfInfo(entity.entityId) : null;
  const requestedUnit = entity.parameters.unit;
  const dxfUnit =
    requestedUnit === 'm' || requestedUnit === 'cm' || requestedUnit === 'mm'
      ? requestedUnit
      : assets.find((asset) => asset.assetId === entity.assetId)?.sourceUnit ?? 'm';
  const supportsColor =
    entity.kind !== 'model' &&
    entity.kind !== 'model-generator' &&
    entity.kind !== 'dxf' &&
    entity.kind !== 'patrol-route';
  const colorValue =
    typeof entity.parameters.color === 'string' ? entity.parameters.color : defaultEntityColor(entity.kind);
  const groundColorValue =
    typeof entity.parameters.groundColor === 'string' ? entity.parameters.groundColor : '#444444';

  function commitLabel(raw: string) {
    const trimmed = raw.trim();
    if (trimmed) {
      setLabel(trimmed);
      if (trimmed !== entity.parameters.label) {
        changeParameter('label', trimmed);
      }
    } else {
      setLabel(typeof entity.parameters.label === 'string' ? entity.parameters.label : entity.name);
      void message.warning('标记文本不能为空');
    }
  }

  return (
    <div className="inspector-section">
      <h4>对象参数</h4>
      {entity.kind === 'model' ? (
        <>
          <div className="key-value">
            <span>资源 ID</span>
            <span className="mono-value" title={entity.assetId}>
              {entity.assetId ?? '未指定'}
            </span>
          </div>
          {runtimeLoading ? (
            <p className="dialog-hint">正在读取模型动画。</p>
          ) : animations.length ? (
            <>
              <div className="property-row">
                <span>运行动画</span>
                <Select<number>
                  aria-label="模型运行动画"
                  value={animationIndex}
                  disabled={disabled}
                  onChange={(value) => changeParameter('animationIndex', value)}
                  options={[
                    { value: -1, label: '不播放' },
                    ...animations.map((clip) => ({
                      value: clip.index,
                      label: `${clip.name}（${clip.duration.toFixed(2)} 秒）`
                    }))
                  ]}
                />
              </div>
              <p className="dialog-hint">预览与 Viewer 播放所选动画；历史回放未记录动画时点，显示静态姿态。</p>
            </>
          ) : (
            <p className="dialog-hint">该模型没有可播放的动画。</p>
          )}
          <ModelParameterFields entity={entity} assets={assets} disabled={disabled || resourcesUnavailable} />
        </>
      ) : entity.kind === 'model-generator' ? (
        <GeneratorFields entity={entity} assets={assets} disabled={disabled || resourcesUnavailable} />
      ) : entity.kind === 'patrol-route' ? (
        <PatrolRouteFields entity={entity} disabled={disabled} />
      ) : entity.kind === 'dxf' ? (
        <>
          <div className="key-value">
            <span>资源 ID</span>
            <span className="mono-value" title={entity.assetId}>
              {entity.assetId ?? '未指定'}
            </span>
          </div>
          <div className="property-row">
            <span>图纸单位</span>
            <Select
              aria-label="DXF 图纸单位"
              value={dxfUnit}
              disabled={disabled}
              onChange={(value: 'm' | 'cm' | 'mm') => changeParameter('unit', value)}
              options={[
                { value: 'mm', label: '毫米 (mm)' },
                { value: 'cm', label: '厘米 (cm)' },
                { value: 'm', label: '米 (m)' }
              ]}
            />
          </div>
          <div className="property-row">
            <span>线框颜色</span>
            <HexColorField
              label="DXF 线框颜色"
              value={colorValue}
              disabled={disabled}
              onCommit={(hex) => changeParameter('color', hex)}
            />
          </div>
          <div className="property-row">
            <span>透明度</span>
            <InputNumber
              aria-label="DXF 透明度"
              min={0}
              max={1}
              step={0.05}
              value={typeof entity.parameters.opacity === 'number' ? entity.parameters.opacity : 0.65}
              disabled={disabled}
              onChange={(value) => {
                if (value !== null && Number.isFinite(value)) changeParameter('opacity', value);
              }}
            />
          </div>
          <p className="dialog-hint">图纸 X/Y 映射到场景 X/−Z；仅显示受支持的二维线框，不提供完整 CAD 编辑。</p>
          {dxfInfo ? (
            <>
              <h4>图层</h4>
              {dxfInfo.layers.map((layer) => (
                <div className="property-row" key={layer.name}>
                  <span title={layer.name}>{layer.name}</span>
                  <Switch
                    size="small"
                    aria-label={`显示图层 ${layer.name}`}
                    checked={layer.visible}
                    disabled={disabled}
                    onChange={(value) =>
                      void apply((next) => {
                        const current = next.parameters.layerVisibility;
                        const visibility =
                          current && typeof current === 'object' && !Array.isArray(current) ? current : {};
                        next.parameters.layerVisibility = { ...visibility, [layer.name]: value };
                      })
                    }
                  />
                </div>
              ))}
              {dxfInfo.warnings.length > 0 && (
                <Alert
                  type="warning"
                  showIcon
                  title="部分 DXF 内容可能未显示"
                  description={dxfInfo.warnings.join('；')}
                />
              )}
            </>
          ) : (
            <p className="dialog-hint">{runtimeLoading ? '正在读取 DXF 图层。' : 'DXF 图层信息不可用。'}</p>
          )}
        </>
      ) : (
        <>
          {(entity.kind === 'poi' || entity.kind === 'location-marker') && (
            <>
              <div className="property-row">
                <span>标记文本</span>
                <Input
                  aria-label="场景标记文本"
                  maxLength={200}
                  value={label}
                  disabled={disabled}
                  onFocus={() => {
                    skipNextLabelBlurRef.current = false;
                  }}
                  onChange={(event) => {
                    skipNextLabelBlurRef.current = false;
                    setLabel(event.target.value);
                  }}
                  onBlur={() => {
                    if (skipNextLabelBlurRef.current) {
                      skipNextLabelBlurRef.current = false;
                      return;
                    }
                    commitLabel(label);
                  }}
                  onPressEnter={(event) => {
                    skipNextLabelBlurRef.current = true;
                    commitLabel(readEnterRawValue(event, label) ?? label);
                    blurEnterTarget(event);
                    queueMicrotask(() => {
                      skipNextLabelBlurRef.current = false;
                    });
                  }}
                />
              </div>
              <p className="dialog-hint">标签使用 Three.js CSS2DRenderer，非 100% 显示缩放时位置可能偏移。</p>
            </>
          )}
          {supportsColor && (
            <div className="property-row">
              <span>颜色</span>
              <HexColorField
                label="颜色"
                value={colorValue}
                disabled={disabled}
                onCommit={(hex) => changeParameter('color', hex)}
              />
            </div>
          )}
          {entity.kind === 'hemisphere-light' && (
            <div className="property-row">
              <span>地面颜色</span>
              <HexColorField
                label="半球光地面颜色"
                value={groundColorValue}
                disabled={disabled}
                onCommit={(hex) => changeParameter('groundColor', hex)}
              />
            </div>
          )}
          {['directional-light', 'point-light', 'spot-light'].includes(entity.kind) && (
            <>
              <div className="property-row">
                <span>实时阴影</span>
                <Switch
                  aria-label="灯光实时阴影"
                  checked={entity.parameters.castShadow !== false}
                  disabled={disabled}
                  onChange={(value) => changeParameter('castShadow', value)}
                />
              </div>
              <p className="dialog-hint">场景灯光、全局阴影关闭或灯光分类被排除时不会生效；此开关不影响烘焙。</p>
            </>
          )}
          {fields.map((field) => (
            <div className="property-row" key={field.key}>
              <span>{field.label}</span>
              <InputNumber
                aria-label={field.label}
                value={
                  typeof entity.parameters[field.key] === 'number'
                    ? (entity.parameters[field.key] as number)
                    : numericDefault(field.key)
                }
                min={field.min}
                max={field.max}
                step={field.key === 'opacity' ? 0.05 : undefined}
                disabled={disabled}
                onChange={(value) => {
                  if (value !== null && Number.isFinite(value)) changeParameter(field.key, value);
                }}
              />
            </div>
          ))}
          {entity.kind === 'rect-area-light' && <Tag>矩形面光不支持阴影</Tag>}
        </>
      )}
    </div>
  );
}
