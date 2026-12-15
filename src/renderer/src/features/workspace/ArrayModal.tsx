import { useEffect, useRef, useState } from 'react';
import { Alert, App as AntApplication, Checkbox, InputNumber, Modal, Select } from 'antd';
import { ARRAY_MAX_COUNT } from '@shared/engine';
import type { Id, SceneDocument, Vec3 } from '@shared/types';
import { useAppStore } from '../../store/app';
import { getRuntime } from '../editor/runtimeRef';
import { copyEntity } from '../editor/sceneOps';
import { errorText } from './types';

export interface ArrayModalProps {
  sourceId: Id | null;
  scene: SceneDocument;
  onClose(): void;
}

export function ArrayModal({ sourceId, scene, onClose }: ArrayModalProps) {
  const { message } = AntApplication.useApp();
  const [arrayAxis, setArrayAxis] = useState<0 | 1 | 2>(0);
  const [arrayCount, setArrayCount] = useState<number | null>(4);
  const [arrayGap, setArrayGap] = useState<number | null>(0);
  const [keepOriginal, setKeepOriginal] = useState(true);
  const [arrayBusy, setArrayBusy] = useState(false);
  const arrayPending = useRef(false);
  const prevSourceId = useRef<Id | null>(null);

  useEffect(() => {
    if (sourceId && sourceId !== prevSourceId.current) {
      setArrayAxis(0);
      setArrayCount(4);
      setArrayGap(useAppStore.getState().arrayGap);
      setKeepOriginal(true);
    }
    prevSourceId.current = sourceId;
  }, [sourceId]);

  const arrayEntity = scene.entities.find((item) => item.entityId === sourceId);
  const arrayBounds = sourceId ? getRuntime()?.getBounds([sourceId]) : null;
  const arrayExtent = arrayBounds ? arrayBounds.max[arrayAxis] - arrayBounds.min[arrayAxis] : null;

  async function submitArray() {
    if (!sourceId || arrayPending.current) return;
    if (
      arrayCount === null ||
      !Number.isInteger(arrayCount) ||
      arrayCount < 2 ||
      arrayCount > ARRAY_MAX_COUNT ||
      arrayGap === null ||
      !Number.isFinite(arrayGap)
    ) {
      void message.warning('数量须为 2 至 200 的整数，净间距须为有效数值。');
      return;
    }
    const runtime = getRuntime();
    const bounds = runtime?.getBounds([sourceId]);
    if (!bounds) {
      void message.error('无法读取对象边界，请确认对象仍在场景中。');
      return;
    }
    const step = bounds.max[arrayAxis] - bounds.min[arrayAxis] + arrayGap;
    if (!Number.isFinite(step) || !Number.isFinite(step * (arrayCount - 1))) {
      void message.error('阵列间距超出可用范围。');
      return;
    }
    const offsets: Vec3[] = [];
    for (let index = keepOriginal ? 1 : 0; index < arrayCount; index += 1) {
      const offset: Vec3 = [0, 0, 0];
      offset[arrayAxis] = step * index;
      offsets.push(offset);
    }
    arrayPending.current = true;
    setArrayBusy(true);
    try {
      await copyEntity(sourceId, offsets, !keepOriginal);
      useAppStore.getState().setArrayGap(arrayGap);
      onClose();
      void message.success('阵列已创建；设备绑定不会自动复制。');
    } catch (error) {
      void message.error(errorText(error));
    } finally {
      arrayPending.current = false;
      setArrayBusy(false);
    }
  }

  return (
    <Modal
      title="对象阵列 · 精确参数"
      open={sourceId !== null}
      onCancel={() => {
        if (!arrayPending.current) onClose();
      }}
      onOk={() => void submitArray()}
      okText="创建阵列"
      cancelText="取消"
      confirmLoading={arrayBusy}
      closable={!arrayBusy}
      mask={{ closable: !arrayBusy }}
      keyboard={!arrayBusy}
      okButtonProps={{ disabled: !arrayEntity || arrayExtent === null || arrayBusy }}
      destroyOnHidden
    >
      <p className="dialog-description">
        以“{arrayEntity?.name ?? '未知对象'}”为基准，沿世界坐标方向生成独立实例；资源仍由项目共享。也可关闭弹窗，按住 Shift 拖动模型本体或移动轴柄，实时预览数量。
      </p>
      <div className="array-fields">
        <label>
          排列方向
          <Select
            value={arrayAxis}
            disabled={arrayBusy}
            onChange={(value: 0 | 1 | 2) => setArrayAxis(value)}
            options={[
              { value: 0, label: 'X 轴' },
              { value: 1, label: 'Y 轴' },
              { value: 2, label: 'Z 轴' }
            ]}
          />
        </label>
        <label>
          总数量
          <InputNumber
            autoFocus
            aria-label="阵列总数量"
            min={2}
            max={ARRAY_MAX_COUNT}
            precision={0}
            value={arrayCount}
            disabled={arrayBusy}
            onChange={setArrayCount}
            onPressEnter={(event) => {
              if (!event.nativeEvent.isComposing && !event.repeat) {
                event.preventDefault();
                void submitArray();
              }
            }}
          />
        </label>
        <label>
          净间距（米）
          <InputNumber
            aria-label="阵列净间距"
            value={arrayGap}
            disabled={arrayBusy}
            onChange={setArrayGap}
            onPressEnter={(event) => {
              if (!event.nativeEvent.isComposing && !event.repeat) {
                event.preventDefault();
                void submitArray();
              }
            }}
          />
        </label>
        <label>
          对象轴向尺寸（米）
          <InputNumber aria-label="对象轴向尺寸" value={arrayExtent === null ? null : Number(arrayExtent.toFixed(4))} disabled />
        </label>
      </div>
      <Alert type="info" showIcon title="步长为对象轴向尺寸加净间距；负间距可重叠，步长为零时对象重合。" />
      <Checkbox className="array-keep" checked={keepOriginal} disabled={arrayBusy} onChange={(event) => setKeepOriginal(event.target.checked)}>
        保留原对象并生成阵列副本
      </Checkbox>
      <p className="dialog-hint">新实例不自动复制设备绑定；移除仍被引用或被锁定的原对象会被阻止。</p>
    </Modal>
  );
}
