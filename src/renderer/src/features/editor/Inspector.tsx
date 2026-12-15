import { useEffect, useRef, useState } from 'react';
import { Alert, App as AntApplication, Button, Empty, Input, Switch, Tabs, Tag, Tooltip } from 'antd';
import { AimOutlined } from '@ant-design/icons';
import { Euler, MathUtils, Quaternion } from 'three';
import type { SceneEntity, TransformData, Vec3 } from '@shared/types';
import { useAppStore } from '../../store/app';
import { shortcutLabel, useEditorCommands } from './editorCommands';
import { EntityKindFields } from './inspector/EntityKindFields';
import { InlineBindingSection } from './inspector/InlineBindingSection';
import { MultiSelectionInspector } from './inspector/MultiSelectionInspector';
import { AxisRow, blurEnterTarget, readEnterRawValue } from './inspector/NumberField';
import { SceneOverviewInspector } from './inspector/SceneOverviewInspector';
import { getRuntime } from './runtimeRef';
import { entityIsLocked, folderIsLocked, updateEntity } from './sceneOps';
import { WarehouseInspector } from './WarehouseInspector';
import './editor-panels.css';

export { AxisRow } from './inspector/NumberField';

function toEuler(transform: TransformData): Vec3 {
  const rotation = new Quaternion(...transform.rotationQuaternion).normalize();
  const euler = new Euler().setFromQuaternion(rotation, 'XYZ');
  return [euler.x, euler.y, euler.z].map((value) => MathUtils.radToDeg(value)) as Vec3;
}

export function Inspector({ resourcesUnavailable }: { resourcesUnavailable: boolean }) {
  const { message } = AntApplication.useApp();
  const commands = useEditorCommands();
  const scene = useAppStore((state) => state.scene);
  const assets = useAppStore((state) => state.assets);
  const selectedIds = useAppStore((state) => state.selectedIds);
  const previews = useAppStore((state) => state.previewTransforms);
  const readOnly = useAppStore(
    (state) =>
      (state.session?.readOnly ?? true) ||
      state.contextState !== 'ready' ||
      state.runtimeLoading ||
      Boolean(state.runtimeError) ||
      state.saving
  );
  const operationPending = useAppStore((state) => state.operationPending);
  const transformDragging = useAppStore((state) => state.transformDragging);
  const runtimeLoading = useAppStore((state) => state.runtimeLoading);
  const runtimeError = useAppStore((state) => state.runtimeError);
  const contextState = useAppStore((state) => state.contextState);

  const entity = selectedIds.length === 1 ? scene?.entities.find((item) => item.entityId === selectedIds[0]) : undefined;
  const [name, setName] = useState('');
  const [activeTab, setActiveTab] = useState('overview');
  const skipNextNameBlurRef = useRef(false);

  useEffect(() => {
    setName(entity?.name ?? '');
  }, [entity?.entityId, entity?.name]);

  useEffect(() => {
    setActiveTab('overview');
  }, [entity?.entityId]);

  if (!scene) {
    return (
      <aside className="editor-side inspector-panel">
        <div className="panel-heading">
          <strong>属性检查器</strong>
        </div>
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="未打开场景" />
      </aside>
    );
  }

  const sky = scene.environment.background;
  const sunLightId = sky.kind === 'procedural' ? sky.sunLightEntityId : undefined;

  if (selectedIds.length > 1) {
    return (
      <MultiSelectionInspector
        scene={scene}
        selectedIds={selectedIds}
        readOnly={readOnly}
        operationPending={operationPending}
        transformDragging={transformDragging}
        runtimeLoading={runtimeLoading}
        sunLightId={sunLightId}
      />
    );
  }

  if (!entity) {
    return (
      <SceneOverviewInspector
        scene={scene}
        assets={assets}
        readOnly={readOnly}
        operationPending={operationPending}
        transformDragging={transformDragging}
        runtimeLoading={runtimeLoading}
        runtimeError={runtimeError}
        contextState={contextState}
        resourcesUnavailable={resourcesUnavailable}
      />
    );
  }

  const targetEntity = entity;
  const transform = previews[targetEntity.entityId] ?? targetEntity.transform;
  const parentLocked = folderIsLocked(scene, targetEntity.folderId);
  const disabled = readOnly || operationPending || transformDragging || entityIsLocked(scene, targetEntity);
  const hasWarehouseSection =
    targetEntity.kind === 'model' || targetEntity.parameters.warehouse !== undefined;
  const linkedAsset = targetEntity.assetId
    ? assets.find((item) => item.assetId === targetEntity.assetId)
    : undefined;
  const paramWarnings =
    targetEntity.kind === 'model' ? getRuntime()?.getModelParameterWarnings(targetEntity.entityId) ?? [] : [];

  async function apply(change: (item: SceneEntity) => void) {
    try {
      await updateEntity(targetEntity.entityId, change);
    } catch (error) {
      void message.error(error instanceof Error ? error.message : '无法更新对象');
    }
  }

  function commitName(raw: string) {
    const value = raw.trim();
    if (value && value !== targetEntity.name) {
      setName(value);
      void apply((next) => {
        next.name = value;
      });
    } else {
      setName(targetEntity.name);
    }
  }

  function changeAxis(type: 'position' | 'rotation' | 'scale', axis: number, value: number) {
    void apply((next) => {
      if (type === 'rotation') {
        const angles = toEuler(next.transform);
        const euler = new Euler(
          MathUtils.degToRad(angles[0]),
          MathUtils.degToRad(angles[1]),
          MathUtils.degToRad(angles[2]),
          'XYZ'
        );
        if (axis === 0) euler.x = MathUtils.degToRad(value);
        else if (axis === 1) euler.y = MathUtils.degToRad(value);
        else euler.z = MathUtils.degToRad(value);
        const rotation = new Quaternion().setFromEuler(euler);
        next.transform.rotationQuaternion = [rotation.x, rotation.y, rotation.z, rotation.w];
      } else {
        next.transform[type][axis] = value;
      }
    });
  }

  const tabItems = [
    {
      key: 'overview',
      label: '综合属性',
      children: (
        <>
          <div className="inspector-section inspector-section-first">
            <label className="field-label" htmlFor="entity-name">
              名称
            </label>
            <Input
              id="entity-name"
              value={name}
              maxLength={200}
              disabled={disabled}
              onFocus={() => {
                skipNextNameBlurRef.current = false;
              }}
              onChange={(event) => {
                skipNextNameBlurRef.current = false;
                setName(event.target.value);
              }}
              onBlur={() => {
                if (skipNextNameBlurRef.current) {
                  skipNextNameBlurRef.current = false;
                  return;
                }
                commitName(name);
              }}
              onPressEnter={(event) => {
                skipNextNameBlurRef.current = true;
                commitName(readEnterRawValue(event, name) ?? name);
                blurEnterTarget(event);
                queueMicrotask(() => {
                  skipNextNameBlurRef.current = false;
                });
              }}
            />
            <div className="inspector-switches">
              <label>
                显示{' '}
                <Switch
                  size="small"
                  checked={targetEntity.visible}
                  disabled={readOnly || operationPending || parentLocked}
                  onChange={(value) =>
                    void apply((next) => {
                      next.visible = value;
                    })
                  }
                />
              </label>
              <label>
                锁定{' '}
                <Switch
                  size="small"
                  checked={targetEntity.locked}
                  disabled={readOnly || operationPending || parentLocked}
                  onChange={(value) =>
                    void apply((next) => {
                      next.locked = value;
                    })
                  }
                />
              </label>
            </div>
          </div>

          <div className="inspector-section">
            <h4>变换</h4>
            <AxisRow
              label="位置（米）"
              value={transform.position}
              disabled={disabled}
              onChange={(axis, value) => changeAxis('position', axis, value)}
            />
            <AxisRow
              label="旋转（度）"
              value={toEuler(transform)}
              disabled={disabled || targetEntity.entityId === sunLightId}
              onChange={(axis, value) => changeAxis('rotation', axis, value)}
            />
            <AxisRow
              label="缩放"
              value={transform.scale}
              disabled={disabled}
              onChange={(axis, value) => changeAxis('scale', axis, value)}
            />
            {targetEntity.entityId === sunLightId && (
              <p className="dialog-hint">照射方向由程序化天空控制；解除关联后恢复原旋转。</p>
            )}
          </div>

          <WarehouseInspector
            entity={targetEntity}
            assets={assets}
            disabled={disabled}
            runtimeLoading={runtimeLoading}
          />

          <EntityKindFields
            entity={targetEntity}
            assets={assets}
            disabled={disabled}
            resourcesUnavailable={resourcesUnavailable}
            runtimeLoading={runtimeLoading}
          />

          <InlineBindingSection
            entity={targetEntity}
            scene={scene}
            disabled={disabled}
            mode="compact"
            onOpenBindingTab={() => setActiveTab('binding')}
          />
        </>
      )
    },
    ...(hasWarehouseSection
      ? [
          {
            key: 'warehouse',
            label: '仓储与变体',
            children: (
              <WarehouseInspector
                entity={targetEntity}
                assets={assets}
                disabled={disabled}
                runtimeLoading={runtimeLoading}
              />
            )
          }
        ]
      : []),
    {
      key: 'binding',
      label: '设备绑定',
      children: (
        <InlineBindingSection
          entity={targetEntity}
          scene={scene}
          disabled={disabled}
          mode="full"
        />
      )
    },
    ...(targetEntity.assetId
      ? [
          {
            key: 'asset',
            label: '资源信息',
            children: (
              <div className="inspector-section inspector-section-first">
                <h4>资源实例详情</h4>
                <div className="key-value">
                  <span>资源名称</span>
                  <strong>{linkedAsset?.name ?? '未知资源'}</strong>
                </div>
                <div className="key-value">
                  <span>资源 ID</span>
                  <span className="mono-value" title={targetEntity.assetId}>
                    {targetEntity.assetId}
                  </span>
                </div>
                <div className="key-value">
                  <span>源单位</span>
                  <Tag>{linkedAsset?.sourceUnit ?? '未知'}</Tag>
                </div>
                <div className="key-value">
                  <span>文件数</span>
                  <strong>{linkedAsset?.files.length ?? 0}</strong>
                </div>
                {paramWarnings.length > 0 && (
                  <Alert
                    type="warning"
                    showIcon
                    title="模型参数提示"
                    description={paramWarnings.join('；')}
                  />
                )}
              </div>
            )
          }
        ]
      : [])
  ];

  const resolvedTab = tabItems.some((item) => item.key === activeTab) ? activeTab : 'overview';

  return (
    <aside className="editor-side inspector-panel">
      <div className="panel-heading">
        <strong>属性检查器</strong>
        <Tooltip title={`聚焦对象（${shortcutLabel('focus.selection')}）`}>
          <Button
            aria-label="聚焦对象"
            type="text"
            size="small"
            icon={<AimOutlined />}
            disabled={!commands.canExecute('focus.selection')}
            onClick={() => commands.execute('focus.selection')}
          />
        </Tooltip>
      </div>
      <div className="inspector-content">
        <div className="inspector-object">
          <span className="object-symbol">◇</span>
          <div>
            <h3>{targetEntity.name}</h3>
            <p>{targetEntity.kind === 'model' ? '项目模型实例' : targetEntity.kind}</p>
          </div>
        </div>
        <Tabs
          className="inspector-tabs-root"
          size="small"
          activeKey={resolvedTab}
          onChange={setActiveTab}
          items={tabItems}
        />
      </div>
    </aside>
  );
}
