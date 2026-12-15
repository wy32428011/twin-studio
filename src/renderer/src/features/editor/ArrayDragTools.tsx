import { useEffect, useState } from 'react';
import { InputNumber, Tooltip } from 'antd';
import { ARRAY_MAX_COUNT } from '@shared/engine';
import { useAppStore } from '../../store/app';
import { blurEnterTarget } from './inspector/NumberField';

export function ArrayDragTools({ disabled }: { disabled: boolean }) {
  const gap = useAppStore((state) => state.arrayGap);
  const preview = useAppStore((state) => state.arrayPreview);
  const setGap = useAppStore((state) => state.setArrayGap);
  const [draft, setDraft] = useState<number | null>(gap);
  useEffect(() => { setDraft(gap); }, [gap]);
  const axis = preview?.axis === null || preview?.axis === undefined ? '选择轴向' : `世界 ${preview.direction > 0 ? '+' : '−'}${['X', 'Y', 'Z'][preview.axis]}`;
  return <>
    <label className="array-drag-gap"><Tooltip title="Shift+拖动前设置；净间距可为负数，但对象轴向尺寸加净间距必须大于零。"><span>净间距</span></Tooltip><InputNumber<number> size="small" className="array-gap-input" aria-label="Shift 拖拽阵列净间距（米）" value={draft} step={0.1} disabled={disabled || Boolean(preview)} onChange={(value) => {
      setDraft(value);
      if (value !== null && Number.isFinite(value)) setGap(value);
    }} onBlur={() => { if (draft === null || !Number.isFinite(draft)) setDraft(gap); }} onPressEnter={(event) => blurEnterTarget(event)} /><span>m</span></label>
    <div className={`array-drag-status${preview ? ' is-active' : ''}${preview?.message || preview?.limited ? ' has-warning' : ''}`} role="status" aria-live="polite" aria-atomic="true">
      {preview ? <><strong>阵列中 · {axis} · 总数 {preview.count} · 新增 {Math.max(0, preview.count - 1)} · 净间距 {preview.gap.toFixed(2)}m</strong><span>{preview.message ?? (preview.limited ? `已达 ${ARRAY_MAX_COUNT} 个上限` : '释放确认 · Esc 取消')}{(preview.message || preview.limited) && ' · 释放确认 · Esc 取消'}</span></> : <span>Shift 拖动模型或移动轴柄 · X/Y/Z 锁轴 · 最多 {ARRAY_MAX_COUNT} 个</span>}
    </div>
  </>;
}
