import { Select } from 'antd';
import { formatTimeWithZone, parseTimeInput, timeZoneName } from './historyUtils';
import type { HistoryTimeZone } from './historyUtils';

const fixedOffsets = Array.from({ length: 105 }, (_, index) => -720 + index * 15);

interface HistoryRangeFieldsProps {
  idPrefix: string;
  start: string;
  end: string;
  timeZone: HistoryTimeZone;
  onTimeZoneChange(value: HistoryTimeZone): void;
  onStartChange(value: string): void;
  onEndChange(value: string): void;
  exactRange?: { startUtcMs: number; endUtcMsExclusive: number };
  disabled?: boolean;
}

export function HistoryRangeFields({ idPrefix, start, end, timeZone, onTimeZoneChange, onStartChange, onEndChange, exactRange, disabled }: HistoryRangeFieldsProps) {
  const startMs = exactRange?.startUtcMs ?? parseTimeInput(start, timeZone);
  const endMs = exactRange?.endUtcMsExclusive ?? parseTimeInput(end, timeZone);
  return <div className="history-range-fields">
    <label className="history-time-zone" htmlFor={`${idPrefix}-zone`}>显示与输入时区
      <Select<HistoryTimeZone> id={`${idPrefix}-zone`} value={timeZone} disabled={disabled} onChange={onTimeZoneChange}
        showSearch={{ filterOption: (input, option) => String(option?.label ?? '').replace('−', '-').toLowerCase().includes(input.replace('−', '-').toLowerCase()) }}
        options={[{ value: 'local', label: `本机时区（${timeZoneName()}）` }, ...fixedOffsets.map((offset) => ({ value: offset, label: timeZoneName(offset) }))]} />
    </label>
    <div className="history-range-grid">
      <label htmlFor={`${idPrefix}-start`}>开始时间（包含）
        <input className="history-text-input" id={`${idPrefix}-start`} type="datetime-local" step="0.001" value={start} disabled={disabled} onChange={(event) => onStartChange(event.target.value)} />
      </label>
      <label htmlFor={`${idPrefix}-end`}>结束时间（不包含）
        <input className="history-text-input" id={`${idPrefix}-end`} type="datetime-local" step="0.001" value={end} disabled={disabled} onChange={(event) => onEndChange(event.target.value)} />
      </label>
    </div>
    <p className="history-hint">按 {timeZoneName(timeZone)} 输入，查询采用左闭右开区间 [开始，结束)。{timeZone === 'local' ? '本机时区会随夏令时变化。' : '固定 UTC 偏移不会随夏令时变化。'}</p>
    {startMs !== null && endMs !== null && <p className="history-hint">实际解释为 {formatTimeWithZone(startMs, timeZone)} 至 {formatTimeWithZone(endMs, timeZone)}（结束不含）。{exactRange ? '填入或切换时区时保留原始 UTC 毫秒；手动修改后按所选时区解释。' : timeZone === 'local' ? '夏令时重复时刻按系统选定的偏移解释。' : ''}</p>}
  </div>;
}
