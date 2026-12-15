import { Alert, App as AntApplication, Button } from 'antd';
import { AimOutlined } from '@ant-design/icons';
import { MathUtils, Quaternion, Vector3 } from 'three';
import type { TransformChange } from '@shared/engine';
import type { Id, SceneDocument, Vec3 } from '@shared/types';
import { useAppStore } from '../../../store/app';
import { shortcutLabel, useEditorCommands } from '../editorCommands';
import { getRuntime } from '../runtimeRef';
import { commitTransforms, entityIsLocked, entityIsVisible } from '../sceneOps';
import { AxisRow } from './NumberField';

export interface MultiSelectionInspectorProps {
  scene: SceneDocument;
  selectedIds: Id[];
  readOnly: boolean;
  operationPending: boolean;
  transformDragging: boolean;
  runtimeLoading: boolean;
  sunLightId?: Id;
}

export function MultiSelectionInspector({
  scene,
  selectedIds,
  readOnly,
  operationPending,
  transformDragging,
  runtimeLoading,
  sunLightId
}: MultiSelectionInspectorProps) {
  const { message } = AntApplication.useApp();
  const commands = useEditorCommands();

  const selected = scene.entities.filter((item) => selectedIds.includes(item.entityId));
  const unavailable =
    selected.length !== selectedIds.length ||
    selected.some((item) => entityIsLocked(scene, item) || !entityIsVisible(scene, item));
  const bounds = getRuntime()?.getBounds(selectedIds);
  const center: Vec3 = bounds
    ? [
        (bounds.min[0] + bounds.max[0]) / 2,
        (bounds.min[1] + bounds.max[1]) / 2,
        (bounds.min[2] + bounds.max[2]) / 2
      ]
    : [0, 0, 0];
  const groupDisabled = readOnly || operationPending || transformDragging || runtimeLoading || unavailable || !bounds;
  const linkedSunSelected = Boolean(sunLightId && selectedIds.includes(sunLightId));

  async function changeGroup(kind: 'position' | 'rotation', axis: number, value: number) {
    const current = useAppStore.getState();
    const runtime = getRuntime();
    if (!current.scene || !runtime || current.selectedIds.length < 2) return;
    const currentBounds = runtime.getBounds(current.selectedIds);
    if (!currentBounds) {
      void message.error('无法计算选中对象的包围范围。');
      return;
    }
    const groupCenter = new Vector3(
      (currentBounds.min[0] + currentBounds.max[0]) / 2,
      (currentBounds.min[1] + currentBounds.max[1]) / 2,
      (currentBounds.min[2] + currentBounds.max[2]) / 2
    );
    const rotation = new Quaternion().setFromAxisAngle(
      [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)][axis],
      MathUtils.degToRad(value)
    );
    const changes: TransformChange[] = [];
    for (const id of current.selectedIds) {
      const target = current.scene.entities.find((item) => item.entityId === id);
      if (!target) {
        void message.error('选中对象已不存在。');
        return;
      }
      const before = structuredClone(target.transform);
      const after = structuredClone(before);
      if (kind === 'position') {
        after.position[axis] += value - groupCenter.getComponent(axis);
      } else {
        const position = new Vector3(...before.position)
          .sub(groupCenter)
          .applyQuaternion(rotation)
          .add(groupCenter);
        const quaternion = rotation
          .clone()
          .multiply(new Quaternion(...before.rotationQuaternion).normalize())
          .normalize();
        after.position = [position.x, position.y, position.z];
        after.rotationQuaternion = [quaternion.x, quaternion.y, quaternion.z, quaternion.w];
      }
      changes.push({ entityId: id, before, after });
    }
    try {
      await commitTransforms(changes);
    } catch (error) {
      void message.error(error instanceof Error ? error.message : '无法更新群组变换');
    }
  }

  return (
    <aside className="editor-side inspector-panel">
      <div className="panel-heading">
        <strong>属性检查器</strong>
      </div>
      <div className="inspector-content">
        <h3>已选中 {selectedIds.length} 个对象</h3>
        <p className="subtle-text">群组按世界坐标移动或绕包围盒中心旋转；不支持群组缩放。</p>
        {unavailable && <Alert type="warning" showIcon title="选中对象包含隐藏或锁定项，不能整体变换。" />}
        {linkedSunSelected && <Alert type="info" showIcon title="选区包含关联天空的太阳灯，不能整体旋转。" />}
        <div className="inspector-section">
          <AxisRow
            label="群组中心（米）"
            value={center}
            disabled={groupDisabled}
            onChange={(axis, value) => void changeGroup('position', axis, value)}
          />
          <AxisRow
            label="相对旋转（度）"
            value={[0, 0, 0]}
            disabled={groupDisabled || linkedSunSelected}
            resetOnCommit
            onChange={(axis, value) => void changeGroup('rotation', axis, value)}
          />
        </div>
        <Button
          disabled={!commands.canExecute('focus.selection')}
          onClick={() => commands.execute('focus.selection')}
          icon={<AimOutlined />}
        >
          聚焦选区（{shortcutLabel('focus.selection')}）
        </Button>
      </div>
    </aside>
  );
}
