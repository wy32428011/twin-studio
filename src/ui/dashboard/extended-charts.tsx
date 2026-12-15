import { useMemo, useState, type ReactNode } from 'react';
import { GlassPanel, type DataStateProps } from './components';
import './extended-charts.css';

const numberFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const valid = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const fmt = (v: unknown) => valid(v) ? numberFormat.format(v) : '缺失';
const clamp = (v: number, min = 0, max = 1) => Math.max(min, Math.min(max, v));
export type SeriesColorSlot = 1 | 2 | 3 | 4;
export type SeriesColorMap = Readonly<Record<string, SeriesColorSlot>>;
// 默认映射只依赖稳定 ID；冲突时由调用方显式指定不同色槽。
function colorSlot(id: string, colors?: SeriesColorMap): SeriesColorSlot { let hash = 2166136261; for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619); return colors?.[id] ?? ((hash >>> 0) % 4 + 1) as SeriesColorSlot; }
const color = (id: string, colors?: SeriesColorMap) => `var(--td-chart-${colorSlot(id, colors)})`;
function seriesError(series: readonly { id: string }[], colors?: SeriesColorMap) {
  if (series.length > 4) return '最多支持四个序列，请拆分图表。';
  if (new Set(series.map(s => s.id)).size !== series.length) return '序列 ID 必须唯一。';
  const slots = series.map(s => colorSlot(s.id, colors));
  if (slots.some(slot => ![1, 2, 3, 4].includes(slot)) || new Set(slots).size !== slots.length) return '序列颜色冲突，请通过 colors 为每个 ID 指定不同色槽（1–4）。';
  return undefined;
}
const short = (s: string) => s.length > 12 ? `${s.slice(0, 11)}…` : s;
const plot = { left: 55, right: 580, top: 20, bottom: 185 };

export interface ExtendedBaseProps extends DataStateProps { title: string; unit?: string; description?: string }
export interface NamedValue { label: string; value: number | null }
export interface SeriesPoint { label: string; value: number | null }
export interface ChartSeries { id: string; label: string; data: readonly SeriesPoint[] }
// 不对业务标签排序；默认顺序仅在各序列均能作为其子序列时使用。
function resolveSeriesLabels(series: readonly ChartSeries[], explicit?: readonly string[]): { labels: readonly string[]; error?: string } {
  const merged = Array.from(new Set(series.flatMap(s => s.data.map(point => point.label))));
  const labels = explicit ?? merged;
  if (new Set(labels).size !== labels.length) return { labels, error: 'labels 不能包含重复类别。' };
  if (series.some(s => new Set(s.data.map(point => point.label)).size !== s.data.length)) return { labels, error: '同一序列的类别不能重复。' };
  const positions = new Map(labels.map((label, index) => [label, index]));
  if (merged.some(label => !positions.has(label))) return { labels, error: 'labels 必须包含所有数据类别。' };
  if (!explicit && series.some(s => s.data.some((point, i) => i > 0 && positions.get(point.label)! < positions.get(s.data[i - 1].label)!))) {
    return { labels, error: '各序列的类别顺序不一致，请通过 labels 明确指定完整顺序。' };
  }
  return { labels };
}
export interface RangeMetricProps extends ExtendedBaseProps { value: number | null; min?: number; max?: number }
export interface ValueMetricProps extends ExtendedBaseProps { value: number | null }
export interface NamedValuesProps extends ExtendedBaseProps { data: readonly NamedValue[] }

type Cell = string | number | null | undefined;
function DataTable({ title, columns, rows }: { title: string; columns: string[]; rows: readonly (readonly Cell[])[] }) {
  const [open, setOpen] = useState(false);
  return <details className="td-ext-table" onToggle={event => setOpen(event.currentTarget.open)}><summary>查看数据表</summary>{open ? <div className="td-ext-table-scroll"><table><caption>{title}</caption><thead><tr>{columns.map((col, i) => <th scope="col" key={i}>{col}</th>)}</tr></thead><tbody>{rows.map((row, i) => <tr key={i}>{row.map((cell, j) => j === 0 ? <th scope="row" key={j}>{typeof cell === 'number' ? fmt(cell) : cell ?? '缺失'}</th> : <td key={j}>{typeof cell === 'number' ? fmt(cell) : cell ?? '缺失'}</td>)}</tr>)}</tbody></table></div> : null}</details>;
}
function Frame({ title, unit, description, state = 'ready', error, onRetry, empty, invalid, children }: ExtendedBaseProps & { empty: boolean; invalid?: string; children: ReactNode }) {
  const status = state === 'ready' ? invalid ? 'error' : empty ? 'empty' : 'ready' : state;
  return <GlassPanel title={title} extra={unit ? <small>单位：{unit}</small> : undefined} className="td-ext">
    {status !== 'ready' ? <div className="td-ext-state" role={status === 'error' ? 'alert' : 'status'}><strong>{status === 'loading' ? '正在加载数据…' : status === 'error' ? '数据暂不可用' : '暂无数据'}</strong>{status === 'error' ? <><span>{state === 'error' ? error || '请检查数据来源后重试。' : invalid}</span>{onRetry ? <button type="button" className="td-utility-button" onClick={onRetry}>重试</button> : null}</> : null}</div> : <>{description ? <p className="td-ext-description">{description}</p> : null}{children}</>}
  </GlassPanel>;
}
function Graphic({ title, children }: { title: string; children: ReactNode }) {
  return <svg className="td-ext-svg" viewBox="0 0 600 225" role="group" aria-label={`${title}，完整数据见数据表`}><title>{title}</title>{children}</svg>;
}
function Marker({ label, children }: { label: string; children: ReactNode }) {
  const [active, setActive] = useState(false);
  return <g tabIndex={0} role="img" aria-label={label} onPointerEnter={() => setActive(true)} onPointerLeave={() => setActive(false)} onFocus={() => setActive(true)} onBlur={() => setActive(false)}>
    <title>{label}</title>{children}
    {active ? <foreignObject x="300" y="0" width="275" height="52" pointerEvents="none"><div className="td-ext-tooltip">{label}</div></foreignObject> : null}
  </g>;
}
function ticks(min: number, max: number) { return [min, min / 2 + max / 2, max]; }
function extent(values: readonly number[], zero = true): [number, number] {
  let min = zero ? 0 : Infinity, max = zero ? 0 : -Infinity;
  values.forEach(v => { min = Math.min(min, v); max = Math.max(max, v); });
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1];
  if (min === max) { if (min === 0) return [0, 1]; return min > 0 ? [0, min] : [min, 0]; }
  return [min, max];
}
// 除以前先缩放，避免极大正负值相减溢出。
function ratio(value: number, min: number, max: number) { const scale = Math.max(Math.abs(min), Math.abs(max), 1); const range = max / scale - min / scale; return range ? clamp((value / scale - min / scale) / range) : 0; }
function yPos(v: number, min: number, max: number) { return plot.bottom - ratio(v, min, max) * (plot.bottom - plot.top); }
function Axes({ min, max, labels }: { min: number; max: number; labels?: readonly string[] }) {
  const step = Math.max(1, Math.ceil((labels?.length ?? 0) / 6));
  return <>{ticks(min, max).map((v, i) => <g key={i}><line className="td-ext-grid" x1={plot.left} x2={plot.right} y1={yPos(v, min, max)} y2={yPos(v, min, max)} /><text className="td-ext-axis" x={plot.left - 7} y={yPos(v, min, max) + 4} textAnchor="end">{fmt(v)}</text></g>)}{labels?.map((label, i) => i % step === 0 || i === labels.length - 1 ? <text className="td-ext-axis" key={i} x={labels.length === 1 ? (plot.left + plot.right) / 2 : plot.left + i / (labels.length - 1) * (plot.right - plot.left)} y="207" textAnchor={i === 0 ? 'start' : i === labels.length - 1 ? 'end' : 'middle'}>{short(label)}</text> : null)}</>;
}
function Legend({ labels, ids = labels, colors }: { labels: readonly string[]; ids?: readonly string[]; colors?: SeriesColorMap }) { return labels.length > 1 ? <ul className="td-ext-legend">{labels.map((s, i) => <li key={ids[i]}><i style={{ background: color(ids[i], colors) }} aria-hidden="true" />{s}<span className="td-ext-legend-index">{ids[i]}</span></li>)}</ul> : null; }

export type MeterKind = 'gauge' | 'bar' | 'liquid' | 'temperature' | 'battery' | 'signal';
export interface MeterProps extends RangeMetricProps { kind?: MeterKind }
export function Meter({ kind = 'gauge', min = 0, max = 100, ...props }: MeterProps) {
  const { value, title, unit = '' } = props;
  const badRange = !valid(min) || !valid(max) || min >= max;
  const has = valid(value);
  const p = !badRange && has ? ratio(value, min, max) : 0;
  const text = `${fmt(value)}${unit}`;
  const aria = `${title}：${text}，范围 ${fmt(min)} 至 ${fmt(max)}${unit}${has && (value < min || value > max) ? '，超出显示范围' : ''}`;
  return <Frame {...props} unit={unit} empty={!has} invalid={badRange ? '量程必须是有限数值且最大值大于最小值。' : undefined}>
    <div className={`td-ext-meter td-ext-meter-${kind}`} role="meter" aria-label={title} aria-valuemin={min} aria-valuemax={max} aria-valuenow={has && !badRange ? clamp(value, min, max) : undefined} aria-valuetext={aria}>
      <svg viewBox="0 0 220 150" aria-hidden="true">
        {kind === 'gauge' ? <><path className="td-ext-track-line" d="M 35 120 A 78 78 0 1 1 185 120" pathLength="100" /><path className="td-ext-meter-line" d="M 35 120 A 78 78 0 1 1 185 120" pathLength="100" strokeDasharray={`${p * 100} 100`} /><text x="110" y="92" textAnchor="middle" className="td-ext-meter-text">{text}</text></> : null}
        {kind === 'bar' ? <><rect className="td-ext-track" x="15" y="63" width="190" height="20" rx="10" /><rect className="td-ext-fill" x="15" y="63" width={190 * p} height="20" rx="10" /></> : null}
        {kind === 'liquid' ? <><rect className="td-ext-outline" x="70" y="15" width="80" height="120" rx="12" /><rect className="td-ext-fill" x="75" y={130 - 110 * p} width="70" height={110 * p} rx="5" /></> : null}
        {kind === 'temperature' ? <><rect className="td-ext-outline" x="92" y="17" width="36" height="105" rx="18" /><circle className="td-ext-fill" cx="110" cy="124" r="19" /><rect className="td-ext-fill" x="100" y={120 - 94 * p} width="20" height={94 * p} rx="10" /></> : null}
        {kind === 'battery' ? <><rect className="td-ext-outline" x="30" y="47" width="150" height="58" rx="9" /><rect className="td-ext-fill" x="35" y="52" width={140 * p} height="48" rx="5" /><rect className="td-ext-fill" x="182" y="64" width="10" height="24" rx="3" /></> : null}
        {kind === 'signal' ? [0, 1, 2, 3, 4].map(i => <rect key={i} className={p > i / 5 ? 'td-ext-fill' : 'td-ext-track'} x={32 + i * 34} y={112 - i * 19} width="23" height={18 + i * 19} rx="3" />) : null}
      </svg><div className="td-ext-meter-caption"><strong>{text}</strong><span>{fmt(min)} — {fmt(max)} {unit}</span>{has && (value < min || value > max) ? <span>超出显示范围</span> : null}</div>
    </div><DataTable title={title} columns={['指标', `数值${unit ? `（${unit}）` : ''}`, '最小值', '最大值']} rows={[[title, value, min, max]]} />
  </Frame>;
}
export const GaugeMetric = (props: RangeMetricProps) => <Meter {...props} kind="gauge" />;
export const BarMetric = (props: RangeMetricProps) => <Meter {...props} kind="bar" />;
export const LiquidMetric = (props: RangeMetricProps) => <Meter {...props} kind="liquid" />;
export const TemperatureMetric = (props: RangeMetricProps) => <Meter {...props} kind="temperature" />;
export const BatteryMetric = (props: RangeMetricProps) => <Meter {...props} kind="battery" />;
export const SignalMetric = (props: RangeMetricProps) => <Meter {...props} kind="signal" />;
export function FlipNumber({ value, ...props }: ValueMetricProps) {
  return <Frame {...props} empty={!valid(value)}><div className="td-ext-flip" aria-label={`${props.title}：${fmt(value)}${props.unit ?? ''}`}>{Array.from(fmt(value)).map((c, i) => <span aria-hidden="true" key={`${i}-${c}`}>{c}</span>)}{props.unit ? <small>{props.unit}</small> : null}</div><DataTable title={props.title} columns={['指标', `数值${props.unit ? `（${props.unit}）` : ''}`]} rows={[[props.title, value]]} /></Frame>;
}
export interface CompositeMetricItem extends NamedValue { unit?: string; change?: number | null; trend?: readonly (number | null)[] }
export interface CompositeMetricProps extends ExtendedBaseProps { data: readonly CompositeMetricItem[] }
export function CompositeMetric({ data, ...props }: CompositeMetricProps) {
  return <Frame {...props} empty={!data.some(d => valid(d.value))}>
    <div className="td-ext-composite">{data.map((d, i) => {
      const points = d.trend ?? [];
      const available = points.filter(valid);
      const [min, max] = extent(available, false);
      const mapped = points.map((value, index) => valid(value) ? { x: points.length === 1 ? 50 : index / (points.length - 1) * 100, y: 30 - ratio(value, min, max) * 26 } : null);
      return <div key={i}><span>{d.label}</span><strong>{fmt(d.value)} <small>{d.unit ?? props.unit}</small></strong>
        {valid(d.change) ? <small>较上期 {d.change > 0 ? '+' : ''}{fmt(d.change)}%</small> : null}
        {available.length ? <svg viewBox="0 0 100 34" role="img" aria-label={`${d.label}迷你趋势，完整数值见数据表`}>{mapped.map((point, index) => point && index > 0 && mapped[index - 1] ? <line key={index} x1={mapped[index - 1]!.x} y1={mapped[index - 1]!.y} x2={point.x} y2={point.y} className="td-ext-line" style={{ color: 'var(--td-accent)' }} /> : null)}</svg> : null}
      </div>;
    })}</div>
    <DataTable title={props.title} columns={['指标', '数值', '单位', '较上期 %', '趋势值']} rows={data.map(d => [d.label, d.value, d.unit ?? props.unit ?? '', d.change, d.trend?.map(fmt).join('、')])} />
  </Frame>;
}

export interface MultiSeriesChartProps extends ExtendedBaseProps { series: readonly ChartSeries[]; area?: boolean; colors?: SeriesColorMap; labels?: readonly string[] }
export function MultiSeriesChart({ series, area = false, colors, labels: explicitLabels, ...props }: MultiSeriesChartProps) {
  const { labels, error: labelsError } = resolveSeriesLabels(series, explicitLabels);
  const labelIndex = useMemo(() => new Map(labels.map((label, index) => [label, index])), [labels]);
  const all = series.flatMap(s => s.data.flatMap(d => valid(d.value) ? [d.value] : []));
  const [min, max] = extent(all); const x = (i: number) => labels.length === 1 ? 317 : plot.left + i / (labels.length - 1) * (plot.right - plot.left);
  return <Frame {...props} empty={!all.length} invalid={labelsError || seriesError(series, colors)}><Legend labels={series.map(s => s.label)} ids={series.map(s => s.id)} colors={colors} /><Graphic title={props.title}><Axes min={min} max={max} labels={labels} />{series.map((s, si) => {
    const lookup = new Map(s.data.map(d => [d.label, d.value])); const segments: Array<Array<{x: number; y: number}>> = []; let segment: Array<{x: number; y: number}> = [];
    labels.forEach((label, i) => { const v = lookup.get(label); if (valid(v)) segment.push({ x: x(i), y: yPos(v, min, max) }); else if (segment.length) { segments.push(segment); segment = []; } }); if (segment.length) segments.push(segment);
    return <g key={`${s.id}-${si}`} style={{ color: color(s.id, colors) }}>{segments.map((points, j) => <g key={j}>{area && points.length > 1 ? <path className="td-ext-area" d={`M${points[0].x} ${yPos(0, min, max)} ${points.map(p => `L${p.x} ${p.y}`).join(' ')} L${points[points.length - 1].x} ${yPos(0, min, max)} Z`} /> : null}<polyline className="td-ext-line" strokeDasharray={colorSlot(s.id, colors) === 2 ? '8 4' : colorSlot(s.id, colors) === 3 ? '3 4' : colorSlot(s.id, colors) === 4 ? '10 3 2 3' : undefined} points={points.map(p => `${p.x},${p.y}`).join(' ')} /></g>)}{s.data.map((d, i) => { const index = labelIndex.get(d.label); return valid(d.value) && index !== undefined ? <Marker key={i} label={`${s.label}，${d.label}：${fmt(d.value)}${props.unit ?? ''}`}><circle cx={x(index)} cy={yPos(d.value, min, max)} r="4" className="td-ext-point" /><circle cx={x(index)} cy={yPos(d.value, min, max)} r="12" className="td-ext-hit" /></Marker> : null; })}</g>;
  })}</Graphic><DataTable title={props.title} columns={['序列', '类别', `数值${props.unit ? `（${props.unit}）` : ''}`]} rows={series.flatMap(s => s.data.map(d => [s.label, d.label, d.value]))} /></Frame>;
}
export const LineChart = (props: Omit<MultiSeriesChartProps, 'area'>) => <MultiSeriesChart {...props} />;
export const AreaChart = (props: Omit<MultiSeriesChartProps, 'area'>) => <MultiSeriesChart {...props} area />;

export type ComparisonChartProps = Omit<MultiSeriesChartProps, 'area'>;
/** 每一层分别累加正负值；低层缺失时，上方堆叠不推测。 */
export function StackedAreaChart({ series, colors, labels: explicitLabels, ...props }: ComparisonChartProps) {
  const { labels, error: labelsError } = resolveSeriesLabels(series, explicitLabels);
  const maps = series.map(s => new Map(s.data.map(d => [d.label, d.value])));
  const layers = series.map(() => [] as Array<{ low: number; high: number; value: number } | null>);
  let overflow = false;
  labels.forEach((label, i) => { let positive = 0, negative = 0, missing = false; maps.forEach((map, j) => {
    const value = map.get(label); if (!valid(value)) missing = true;
    if (missing || !valid(value)) { layers[j][i] = null; return; }
    const low = value >= 0 ? positive : negative; const high = low + value;
    if (!valid(high)) { overflow = true; missing = true; layers[j][i] = null; return; }
    if (value >= 0) positive = high; else negative = high; layers[j][i] = { low, high, value };
  }); });
  const bounds = layers.flatMap(layer => layer.flatMap(p => p ? [p.low, p.high] : [])); const [min, max] = extent(bounds);
  const x = (i: number) => labels.length === 1 ? 317 : plot.left + i / (labels.length - 1) * (plot.right - plot.left);
  return <Frame {...props} empty={!bounds.length} invalid={labelsError || seriesError(series, colors) || (overflow ? '堆叠和超出有限数值范围。' : undefined)}>
    <Legend labels={series.map(s => s.label)} ids={series.map(s => s.id)} colors={colors} />
    <Graphic title={props.title}><Axes min={min} max={max} labels={labels} />{series.map((s, si) => <g key={s.id} style={{ color: color(s.id, colors) }}>
      {layers[si].map((p, i) => { const next = layers[si][i + 1]; return p && next ? <polygon key={i} fill={color(s.id, colors)} fillOpacity=".45" stroke={color(s.id, colors)} strokeWidth="1" points={`${x(i)},${yPos(p.low,min,max)} ${x(i)},${yPos(p.high,min,max)} ${x(i+1)},${yPos(next.high,min,max)} ${x(i+1)},${yPos(next.low,min,max)}`} /> : null; })}
      {layers[si].map((p, i) => p ? <Marker key={i} label={`${s.label}，${labels[i]}：${fmt(p.value)}${props.unit ?? ''}，堆叠至 ${fmt(p.high)}${props.unit ?? ''}`}><circle className="td-ext-point" cx={x(i)} cy={yPos(p.high,min,max)} r="4" /><circle className="td-ext-hit" cx={x(i)} cy={yPos(p.high,min,max)} r="12" /></Marker> : null)}
    </g>)}</Graphic><DataTable title={props.title} columns={['序列', '类别', `数值${props.unit ? `（${props.unit}）` : ''}`]} rows={series.flatMap(s => s.data.map(d => [s.label, d.label, d.value]))} />
  </Frame>;
}
/** 各序列在同一类别下并排，缺失值保留空位。 */
export function GroupedBarChart({ series, colors, labels: explicitLabels, ...props }: ComparisonChartProps) {
  const { labels, error: labelsError } = resolveSeriesLabels(series, explicitLabels); const maps = series.map(s => new Map(s.data.map(d => [d.label, d.value])));
  const values = series.flatMap(s => s.data.flatMap(d => valid(d.value) ? [d.value] : [])); const [min, max] = extent(values); const groupWidth = (plot.right - plot.left) / Math.max(labels.length, 1); const width = groupWidth * .8 / Math.max(series.length, 1); const base = yPos(0,min,max);
  return <Frame {...props} empty={!values.length} invalid={labelsError || seriesError(series, colors)}><Legend labels={series.map(s => s.label)} ids={series.map(s => s.id)} colors={colors} /><Graphic title={props.title}><Axes min={min} max={max} />{labels.map((label, li) => <g key={label}>{series.map((s, si) => { const value = maps[si].get(label); if (!valid(value)) return null; const y = yPos(value,min,max), x = plot.left + li * groupWidth + groupWidth * .1 + si * width; return <Marker key={s.id} label={`${s.label}，${label}：${fmt(value)}${props.unit ?? ''}`}><rect x={x + 1} y={Math.min(base,y)} width={Math.max(0,width - 2)} height={Math.abs(base-y)} fill={color(s.id, colors)} stroke="var(--td-solid)" strokeWidth="1" /><rect className="td-ext-hit" x={x} y={Math.min(base,y)-3} width={width} height={Math.max(8,Math.abs(base-y)+6)} /></Marker>; })}{labels.length <= 9 ? <text className="td-ext-axis" x={plot.left + (li + .5) * groupWidth} y="207" textAnchor="middle">{short(label)}</text> : null}</g>)}</Graphic><DataTable title={props.title} columns={['序列', '类别', `数值${props.unit ? `（${props.unit}）` : ''}`]} rows={series.flatMap(s => s.data.map(d => [s.label,d.label,d.value]))} /></Frame>;
}
export interface BubblePoint extends ScatterPoint { size: number | null; seriesId?: string; seriesLabel?: string }
export interface BubbleChartProps extends ExtendedBaseProps { data: readonly BubblePoint[]; xLabel?: string; xUnit?: string; sizeLabel?: string; sizeUnit?: string; colors?: SeriesColorMap }
/** 面积与 size 成正比；零值以空心小点标记，不代表正面积。 */
export function BubbleChart({ data, xLabel = 'X', xUnit = '', sizeLabel = '大小', sizeUnit = '', colors, ...props }: BubbleChartProps) {
  const groups = Array.from(new Map(data.map(d => [d.seriesId ?? 'default', { id: d.seriesId ?? 'default', label: d.seriesLabel ?? d.seriesId ?? '数据' }])).values());
  const good = data.filter((d): d is BubblePoint & { x: number; y: number; size: number } => valid(d.x) && valid(d.y) && valid(d.size) && d.size >= 0); const [xmin,xmax] = extent(good.map(d => d.x),false); const [ymin,ymax] = extent(good.map(d => d.y),false); const maxSize = Math.max(0, ...good.map(d => d.size));
  return <Frame {...props} empty={!good.length} invalid={groups.length > 3 || groups.some(group => colorSlot(group.id, colors) === 4) ? '气泡图最多支持三个序列，请为序列指定 1–3 色槽。' : seriesError(groups, colors) || (data.some(d => valid(d.size) && d.size < 0) ? '气泡大小不能为负数。' : undefined)}><Legend labels={groups.map(g => g.label)} ids={groups.map(g => g.id)} colors={colors} /><Graphic title={props.title}><Axes min={ymin} max={ymax} />{ticks(xmin,xmax).map((v,i) => <text key={i} className="td-ext-axis" x={plot.left + ratio(v,xmin,xmax)*(plot.right-plot.left)} y="207" textAnchor="middle">{fmt(v)}</text>)}{good.map((d,i) => { const cx = plot.left + ratio(d.x,xmin,xmax)*(plot.right-plot.left), cy = yPos(d.y,ymin,ymax), r = maxSize && d.size ? 20 * Math.sqrt(d.size/maxSize) : 3; return <Marker key={i} label={`${d.seriesLabel ?? d.seriesId ?? '数据'}，${d.label}，${xLabel}：${fmt(d.x)}${xUnit}，纵轴：${fmt(d.y)}${props.unit ?? ''}，${sizeLabel}：${fmt(d.size)}${sizeUnit}`}><circle cx={cx} cy={cy} r={r} fill={d.size ? color(d.seriesId ?? 'default', colors) : 'none'} fillOpacity=".5" stroke={color(d.seriesId ?? 'default', colors)} strokeWidth="2" /><circle className="td-ext-hit" cx={cx} cy={cy} r={Math.max(12,r)} /></Marker>; })}</Graphic><div className="td-ext-axis-caption">横轴：{xLabel} {xUnit}；纵轴：{props.unit || '数值'}；面积：{sizeLabel} {sizeUnit}</div><DataTable title={props.title} columns={['序列','名称',`${xLabel}${xUnit ? `（${xUnit}）` : ''}`,`纵轴${props.unit ? `（${props.unit}）` : ''}`,`${sizeLabel}${sizeUnit ? `（${sizeUnit}）` : ''}`]} rows={data.map(d => [d.seriesLabel ?? d.seriesId ?? '数据',d.label,d.x,d.y,d.size])} /></Frame>;
}
export function BarChart({ data, ...props }: NamedValuesProps) {
  const values = data.flatMap(d => valid(d.value) ? [d.value] : []); const [min, max] = extent(values); const width = (plot.right - plot.left) / Math.max(data.length, 1); const base = yPos(0, min, max);
  return <Frame {...props} empty={!values.length}><Graphic title={props.title}><Axes min={min} max={max} />{data.map((d, i) => valid(d.value) ? <Marker key={i} label={`${d.label}：${fmt(d.value)}${props.unit ?? ''}`}><rect className="td-ext-fill" x={plot.left + i * width + width * .15} y={Math.min(base, yPos(d.value, min, max))} width={Math.max(0, width * .7)} height={Math.abs(base - yPos(d.value, min, max))} rx="3" /><text className="td-ext-axis" x={plot.left + (i + .5) * width} y="207" textAnchor="middle">{data.length <= 9 ? short(d.label) : ''}</text></Marker> : null)}</Graphic><DataTable title={props.title} columns={['类别', `数值${props.unit ? `（${props.unit}）` : ''}`]} rows={data.map(d => [d.label, d.value])} /></Frame>;
}
export interface PieChartProps extends NamedValuesProps { donut?: boolean; colors?: SeriesColorMap }
export function PieChart({ data, donut = false, colors, ...props }: PieChartProps) {
  const good = data.filter(d => valid(d.value) && d.value >= 0); const scale = Math.max(0, ...good.map(d => d.value as number)); const total = scale ? good.reduce((sum, d) => sum + (d.value as number) / scale, 0) : 0; let offset = 0;
  return <Frame {...props} empty={!good.length || total === 0} invalid={data.some(d => valid(d.value) && d.value < 0) ? '饼图数值不能为负数。' : seriesError(good.map(d => ({ id: d.label })), colors)}><div className="td-ext-pie"><svg viewBox="0 0 200 200" role="img" aria-label={`${props.title}，完整数据见数据表`}><circle className="td-ext-pie-track" cx="100" cy="100" r="70" />{good.map((d, i) => { const part = ((d.value as number) / scale) / total; const start = offset; offset += part; return <Marker key={i} label={`${d.label}：${fmt(d.value)}${props.unit ?? ''}，${fmt(part * 100)}%`}><circle cx="100" cy="100" r={donut ? 70 : 35} fill="none" stroke={color(d.label, colors)} strokeWidth={donut ? 30 : 70} pathLength="100" strokeDasharray={`${part * 100} ${100 - part * 100}`} strokeDashoffset={-start * 100} transform="rotate(-90 100 100)" /></Marker>; })}</svg><ul className="td-ext-legend td-ext-legend-column">{good.map((d, i) => <li key={i}><i style={{ background: color(d.label, colors) }} />{d.label}：{fmt(d.value)} {props.unit}</li>)}</ul></div><DataTable title={props.title} columns={['类别', `数值${props.unit ? `（${props.unit}）` : ''}`]} rows={data.map(d => [d.label, d.value])} /></Frame>;
}
export const DonutChart = (props: Omit<PieChartProps, 'donut'>) => <PieChart {...props} donut />;

export interface GraphNode { id: string; label: string; x: number; y: number }
export interface GraphLink { source: string; target: string; value?: number | null; label?: string }
export interface TopologyChartProps extends ExtendedBaseProps { nodes: readonly GraphNode[]; links: readonly GraphLink[] }
/** 节点坐标为 0–1 的归一化位置；无效连线保留在表格中而不绘制。 */
export function TopologyChart({ nodes, links, ...props }: TopologyChartProps) {
  const positioned = nodes.filter(n => valid(n.x) && valid(n.y) && n.x >= 0 && n.x <= 1 && n.y >= 0 && n.y <= 1); const index = new Map(positioned.map(n => [n.id, n]));
  const x = (n: GraphNode) => 55 + n.x * 490, y = (n: GraphNode) => 30 + n.y * 150;
  return <Frame {...props} empty={!positioned.length}><Graphic title={props.title}>{links.map((l, i) => { const a = index.get(l.source), b = index.get(l.target); return a && b ? <Marker key={i} label={`${a.label} → ${b.label}${l.label ? `，${l.label}` : ''}${valid(l.value) ? `：${fmt(l.value)}${props.unit ?? ''}` : ''}`}><line className="td-ext-link" x1={x(a)} y1={y(a)} x2={x(b)} y2={y(b)} /></Marker> : null; })}{positioned.map((n, i) => <Marker key={i} label={n.label}><circle className="td-ext-node" cx={x(n)} cy={y(n)} r="9" /><text className="td-ext-axis" x={x(n)} y={y(n) - 14} textAnchor="middle">{short(n.label)}</text></Marker>)}</Graphic><DataTable title={`${props.title}：节点`} columns={['节点', 'ID', 'X', 'Y']} rows={nodes.map(n => [n.label, n.id, n.x, n.y])} /><DataTable title={`${props.title}：连接`} columns={['起点 ID', '终点 ID', '说明', `数值${props.unit ? `（${props.unit}）` : ''}`]} rows={links.map(l => [l.source, l.target, l.label ?? '', l.value])} /></Frame>;
}
export interface SankeyNode { id: string; label: string; column: number }
export interface SankeyLink { source: string; target: string; value: number | null }
export interface SankeyChartProps extends ExtendedBaseProps { nodes: readonly SankeyNode[]; links: readonly SankeyLink[] }
/** column 显式决定流向；每条带宽按全图共同尺度绘制，节点不自动守恒。 */
export function SankeyChart({ nodes, links, ...props }: SankeyChartProps) {
  const usable = nodes.filter(n => Number.isInteger(n.column) && n.column >= 0); const byId = new Map(usable.map(n => [n.id, n]));
  const good = links.filter((l): l is SankeyLink & { value: number } => valid(l.value) && l.value > 0 && byId.has(l.source) && byId.has(l.target) && byId.get(l.source)!.column < byId.get(l.target)!.column);
  const columns = Array.from(new Set(usable.map(n => n.column))).sort((a, b) => a - b); const maxValue = good.reduce((max, link) => Math.max(max, link.value), 0);
  const locations = new Map<string, { x: number; y: number }>(); columns.forEach((column, ci) => { const group = usable.filter(n => n.column === column); group.forEach((n, i) => locations.set(n.id, { x: columns.length === 1 ? 300 : 55 + ci / (columns.length - 1) * 490, y: 30 + (i + .5) / group.length * 150 })); });
  return <Frame {...props} empty={!good.length} invalid={links.some(l => valid(l.value) && l.value < 0) ? '流量不能为负数。' : undefined}><Graphic title={props.title}>{good.map((l, i) => { const a = locations.get(l.source)!, b = locations.get(l.target)!; const mid = (a.x + b.x) / 2; const path = `M${a.x} ${a.y} C${mid} ${a.y}, ${mid} ${b.y}, ${b.x} ${b.y}`; return <Marker key={i} label={`${byId.get(l.source)!.label} → ${byId.get(l.target)!.label}：${fmt(l.value)}${props.unit ?? ''}`}><path d={path} fill="none" stroke={color(`${l.source}→${l.target}`)} strokeOpacity=".45" strokeWidth={16 * (l.value / maxValue)} /><path d={path} fill="none" stroke="transparent" strokeWidth="16" pointerEvents="stroke" /></Marker>; })}{usable.map((n, i) => { const p = locations.get(n.id)!; return <g key={i}><rect className="td-ext-fill" x={p.x - 4} y={p.y - 10} width="8" height="20" rx="2" /><text className="td-ext-axis" x={p.x} y={p.y - 14} textAnchor="middle">{short(n.label)}</text></g>; })}</Graphic><DataTable title={props.title} columns={['来源', '目标', `流量${props.unit ? `（${props.unit}）` : ''}`]} rows={links.map(l => [byId.get(l.source)?.label ?? l.source, byId.get(l.target)?.label ?? l.target, l.value])} /></Frame>;
}
export interface TreeNode { id: string; label: string; value?: number | null; children?: readonly TreeNode[] }
export interface TreeChartProps extends ExtendedBaseProps { data: readonly TreeNode[] }
type FlatNode = { node: TreeNode; depth: number; parent?: string };
function flattenTree(nodes: readonly TreeNode[]): FlatNode[] { const result: FlatNode[] = []; const seen = new Set<TreeNode>(); const visit = (node: TreeNode, depth: number, parent?: string) => { if (seen.has(node)) return; seen.add(node); result.push({ node, depth, parent }); node.children?.forEach(child => visit(child, depth + 1, node.id)); }; nodes.forEach(n => visit(n, 0)); return result; }
export function TreeChart({ data, ...props }: TreeChartProps) {
  const flat = flattenTree(data); const depth = Math.max(1, ...flat.map(n => n.depth)); const positions = new Map(flat.map((entry, i) => [entry.node.id, { x: 70 + entry.depth / depth * 430, y: 25 + (i + .5) / Math.max(flat.length, 1) * 155 }]));
  return <Frame {...props} empty={!flat.length}><Graphic title={props.title}>{flat.map(({ node, parent }, i) => { const a = parent ? positions.get(parent) : undefined, b = positions.get(node.id)!; return a ? <line key={i} className="td-ext-link" x1={a.x} y1={a.y} x2={b.x} y2={b.y} /> : null; })}{flat.map(({ node }, i) => { const p = positions.get(node.id)!; return <Marker key={i} label={`${node.label}${valid(node.value) ? `：${fmt(node.value)}${props.unit ?? ''}` : ''}`}><circle className="td-ext-node" cx={p.x} cy={p.y} r="5" /><text className="td-ext-axis" x={p.x + 9} y={p.y + 4}>{short(node.label)}</text></Marker>; })}</Graphic><DataTable title={props.title} columns={['节点', '父节点 ID', '层级', `数值${props.unit ? `（${props.unit}）` : ''}`]} rows={flat.map(n => [n.node.label, n.parent ?? '—', n.depth, n.node.value])} /></Frame>;
}
/** 矩形树按叶节点值绘制；父节点值不重复累加。 */
export function TreemapChart({ data, ...props }: TreeChartProps) {
  const flat = flattenTree(data); const leaves = flat.filter(({ node }) => !node.children?.length && valid(node.value) && node.value >= 0); const max = Math.max(0, ...leaves.map(n => n.node.value as number)); const sum = max ? leaves.reduce((s, n) => s + (n.node.value as number) / max, 0) : 0; let offset = 0;
  return <Frame {...props} empty={!sum} invalid={flat.some(n => valid(n.node.value) && n.node.value < 0) ? '矩形树数值不能为负数。' : undefined}><Graphic title={props.title}>{leaves.map((n, i) => { const w = ((n.node.value as number) / max) / sum * 540, x = 30 + offset; offset += w; return <Marker key={i} label={`${n.node.label}：${fmt(n.node.value)}${props.unit ?? ''}`}><rect x={x} y="30" width={Math.max(0, w - 2)} height="145" fill={color(n.node.id)} opacity=".72" />{w > 65 ? <text className="td-ext-mark-label" x={x + 5} y="55">{short(n.node.label)}</text> : null}</Marker>; })}</Graphic><DataTable title={props.title} columns={['节点', '父节点 ID', `数值${props.unit ? `（${props.unit}）` : ''}`]} rows={flat.map(n => [n.node.label, n.parent ?? '—', n.node.value])} /></Frame>;
}
export interface TimelineItem { label: string; start: number | null; end: number | null; status: string }
export interface TimelineChartProps extends ExtendedBaseProps { data: readonly TimelineItem[]; formatTime?: (value: number) => string }
export function StatusTimeline({ data, formatTime = fmt, ...props }: TimelineChartProps) {
  const good = data.filter((d): d is TimelineItem & { start: number; end: number } => valid(d.start) && valid(d.end) && d.end >= d.start); const values = good.flatMap(d => [d.start, d.end]); const [min, max] = extent(values, false); const statuses = Array.from(new Set(data.map(d => d.status))); const h = 155 / Math.max(good.length, 1);
  return <Frame {...props} empty={!good.length} invalid={data.some(d => valid(d.start) && valid(d.end) && d.end < d.start) ? '结束时间不能早于开始时间。' : undefined}><Legend labels={statuses} /><Graphic title={props.title}>{good.map((d, i) => { const x1 = 130 + ratio(d.start, min, max) * 440, x2 = 130 + ratio(d.end, min, max) * 440; return <Marker key={i} label={`${d.label}，${d.status}：${formatTime(d.start)} 至 ${formatTime(d.end)}`}><text className="td-ext-axis" x="120" y={24 + (i + .5) * h} textAnchor="end">{short(d.label)}</text><rect x={x1} y={20 + i * h} width={Math.max(2, x2 - x1)} height={Math.max(1, h - 3)} fill={color(d.status)} rx="3" /></Marker>; })}{ticks(min, max).map((t, i) => <text key={i} className="td-ext-axis" x={130 + ratio(t, min, max) * 440} y="205" textAnchor="middle">{short(formatTime(t))}</text>)}</Graphic><DataTable title={props.title} columns={['名称', '状态', '开始', '结束']} rows={data.map(d => [d.label, d.status, valid(d.start) ? formatTime(d.start) : null, valid(d.end) ? formatTime(d.end) : null])} /></Frame>;
}
export interface DistributionChartProps extends ExtendedBaseProps { values: readonly (number | null)[]; bins?: number }
export function HistogramChart({ values, bins = 8, ...props }: DistributionChartProps) {
  const good = values.filter(valid); const count = valid(bins) ? Math.max(1, Math.min(30, Math.floor(bins))) : 8; const [min, max] = extent(good, false); const buckets = Array.from({ length: count }, () => 0); good.forEach(v => { buckets[Math.min(count - 1, Math.floor(ratio(v, min, max) * count))]++; }); const peak = Math.max(1, ...buckets); const w = 525 / count;
  return <Frame {...props} empty={!good.length}><Graphic title={props.title}><Axes min={0} max={peak} />{buckets.map((v, i) => <Marker key={i} label={`第 ${i + 1} 组：${v} 个`}><rect className="td-ext-fill" x={55 + i * w + 1} y={yPos(v, 0, peak)} width={Math.max(0, w - 2)} height={185 - yPos(v, 0, peak)} rx="2" /></Marker>)}<text className="td-ext-axis" x="55" y="207">{fmt(min)}</text><text className="td-ext-axis" x="580" y="207" textAnchor="end">{fmt(max)}</text></Graphic><div className="td-ext-axis-caption">横轴：数值 {props.unit}；纵轴：频数</div><DataTable title={props.title} columns={['分组', '下界（含）', '上界（末组含）', '频数']} rows={buckets.map((v, i) => [i + 1, min * (1 - i / count) + max * (i / count), min * (1 - (i + 1) / count) + max * ((i + 1) / count), v])} /><DataTable title={`${props.title}：原始数据`} columns={['序号', `数值${props.unit ? `（${props.unit}）` : ''}`]} rows={values.map((v, i) => [i + 1, v])} /></Frame>;
}
export function BoxPlotChart({ values, ...props }: Omit<DistributionChartProps, 'bins'>) {
  const sorted = values.filter(valid).slice().sort((a, b) => a - b); const quantile = (p: number) => { const pos = (sorted.length - 1) * p, i = Math.floor(pos), fraction = pos - i; return sorted[i] * (1 - fraction) + sorted[Math.min(i + 1, sorted.length - 1)] * fraction; }; const min = sorted[0] ?? 0, max = sorted[sorted.length - 1] ?? 1; const [lo, hi] = extent(sorted, false); const x = (v: number) => 55 + ratio(v, lo, hi) * 525; const q1 = sorted.length ? quantile(.25) : 0, median = sorted.length ? quantile(.5) : 0, q3 = sorted.length ? quantile(.75) : 0;
  return <Frame {...props} empty={!sorted.length}><Graphic title={props.title}><line className="td-ext-link" x1={x(min)} x2={x(max)} y1="100" y2="100" /><line className="td-ext-link" x1={x(min)} x2={x(min)} y1="80" y2="120" /><line className="td-ext-link" x1={x(max)} x2={x(max)} y1="80" y2="120" /><rect className="td-ext-box" x={x(q1)} y="70" width={Math.max(1, x(q3) - x(q1))} height="60" /><line className="td-ext-link" x1={x(median)} x2={x(median)} y1="70" y2="130" />{ticks(lo, hi).map((v, i) => <text key={i} className="td-ext-axis" x={x(v)} y="165" textAnchor="middle">{fmt(v)}</text>)}</Graphic><div className="td-ext-axis-caption">箱线显示最小值、Q1、中位数、Q3、最大值（线性插值；须线为极值）{props.unit ? `，单位：${props.unit}` : ''}</div><DataTable title={props.title} columns={['统计量', `数值${props.unit ? `（${props.unit}）` : ''}`]} rows={[[ '最小值', min ], ['Q1', q1], ['中位数', median], ['Q3', q3], ['最大值', max]]} /><DataTable title={`${props.title}：原始数据`} columns={['序号', '数值']} rows={values.map((v, i) => [i + 1, v])} /></Frame>;
}

export interface ScatterPoint { label: string; x: number | null; y: number | null }
export interface ScatterChartProps extends ExtendedBaseProps { data: readonly ScatterPoint[]; xLabel?: string; xUnit?: string }
export function ScatterChart({ data, xLabel = 'X', xUnit = '', ...props }: ScatterChartProps) {
  const good = data.filter((d): d is ScatterPoint & { x: number; y: number } => valid(d.x) && valid(d.y)); const [xmin, xmax] = extent(good.map(d => d.x), false); const [ymin, ymax] = extent(good.map(d => d.y), false);
  return <Frame {...props} empty={!good.length}><Graphic title={props.title}><Axes min={ymin} max={ymax} />{ticks(xmin, xmax).map((v, i) => <text key={i} className="td-ext-axis" x={plot.left + ratio(v, xmin, xmax) * (plot.right - plot.left)} y="207" textAnchor="middle">{fmt(v)}</text>)}{good.map((d, i) => <Marker key={i} label={`${d.label}，${xLabel}：${fmt(d.x)}${xUnit}，数值：${fmt(d.y)}${props.unit ?? ''}`}><circle className="td-ext-point" cx={plot.left + ratio(d.x, xmin, xmax) * (plot.right - plot.left)} cy={yPos(d.y, ymin, ymax)} r="5" /></Marker>)}</Graphic><div className="td-ext-axis-caption">横轴：{xLabel}{xUnit ? `（${xUnit}）` : ''}；纵轴：{props.unit || '数值'}</div><DataTable title={props.title} columns={['类别', `${xLabel}${xUnit ? `（${xUnit}）` : ''}`, `数值${props.unit ? `（${props.unit}）` : ''}`]} rows={data.map(d => [d.label, d.x, d.y])} /></Frame>;
}
export interface HeatCell { x: string; y: string; value: number | null }
export interface HeatmapProps extends ExtendedBaseProps { data: readonly HeatCell[] }
export function Heatmap({ data, ...props }: HeatmapProps) {
  const xs = Array.from(new Set(data.map(d => d.x))), ys = Array.from(new Set(data.map(d => d.y))); const values = data.flatMap(d => valid(d.value) ? [d.value] : []); const [min, max] = extent(values, false); const w = 500 / Math.max(xs.length, 1), h = 155 / Math.max(ys.length, 1);
  return <Frame {...props} empty={!values.length}><Graphic title={props.title}>{data.map((d, i) => <Marker key={i} label={`${d.x}，${d.y}：${fmt(d.value)}${props.unit ?? ''}`}><rect x={80 + xs.indexOf(d.x) * w} y={20 + ys.indexOf(d.y) * h} width={Math.max(0, w - 2)} height={Math.max(0, h - 2)} className={valid(d.value) ? 'td-ext-fill' : 'td-ext-track'} opacity={valid(d.value) ? .2 + .8 * ratio(d.value, min, max) : 1} /></Marker>)}{xs.map((x, i) => xs.length <= 8 ? <text key={i} className="td-ext-axis" x={80 + (i + .5) * w} y="200" textAnchor="middle">{short(x)}</text> : null)}{ys.map((y, i) => ys.length <= 8 ? <text key={i} className="td-ext-axis" x="73" y={25 + (i + .5) * h} textAnchor="end">{short(y)}</text> : null)}</Graphic><div className="td-ext-axis-caption">颜色强度：{fmt(min)} — {fmt(max)} {props.unit}</div><DataTable title={props.title} columns={['横轴', '纵轴', `数值${props.unit ? `（${props.unit}）` : ''}`]} rows={data.map(d => [d.x, d.y, d.value])} /></Frame>;
}
export interface RadarAxis { label: string; max: number }
export interface RadarSeries { id: string; label: string; values: readonly (number | null)[] }
export interface RadarChartProps extends ExtendedBaseProps { axes: readonly RadarAxis[]; series: readonly RadarSeries[]; colors?: SeriesColorMap }
export function RadarChart({ axes, series, colors, ...props }: RadarChartProps) {
  const n = axes.length; const invalid = seriesError(series, colors) || (n < 3 || axes.some(a => !valid(a.max) || a.max <= 0) ? '雷达图需要至少三个最大值大于零的维度。' : series.some(s => s.values.some((v, i) => valid(v) && (v < 0 || (i < n && v > axes[i].max)))) ? '雷达图数值须在各维度的零至最大值范围内。' : undefined);
  const xy = (i: number, r: number) => { const angle = -Math.PI / 2 + i * 2 * Math.PI / n; return [300 + Math.cos(angle) * r, 108 + Math.sin(angle) * r]; };
  return <Frame {...props} invalid={invalid} empty={!series.some(s => s.values.some(valid))}><Legend labels={series.map(s => s.label)} ids={series.map(s => s.id)} colors={colors} /><Graphic title={props.title}>{[.33, .66, 1].map(r => <polygon key={r} className="td-ext-radar-grid" points={axes.map((_, i) => xy(i, 75 * r).join(',')).join(' ')} />)}{axes.map((a, i) => { const [x, y] = xy(i, 75), [tx, ty] = xy(i, 96); return <g key={i}><line className="td-ext-grid" x1="300" y1="108" x2={x} y2={y} /><text className="td-ext-axis" x={tx} y={ty + 4} textAnchor="middle">{short(a.label)}</text></g>; })}{series.map((s, si) => s.values.length >= n && axes.every((_, i) => valid(s.values[i])) ? <polygon key={si} points={axes.map((a, i) => xy(i, 75 * ratio(s.values[i] as number, 0, a.max)).join(',')).join(' ')} fill={color(s.id, colors)} fillOpacity=".12" stroke={color(s.id, colors)} strokeWidth="2" strokeDasharray={colorSlot(s.id, colors) % 2 ? '5 3' : undefined}><title>{s.label}</title></polygon> : null)}</Graphic><DataTable title={props.title} columns={['序列', '维度', `数值${props.unit ? `（${props.unit}）` : ''}`, '最大值']} rows={series.flatMap(s => axes.map((a, i) => [s.label, a.label, s.values[i], a.max]))} /></Frame>;
}
export function FunnelChart({ data, ...props }: NamedValuesProps) {
  const good = data.filter((d): d is NamedValue & { value: number } => valid(d.value) && d.value >= 0); const max = Math.max(0, ...good.map(d => d.value)); const h = 165 / Math.max(good.length, 1);
  return <Frame {...props} empty={!good.length || !max} invalid={data.some(d => valid(d.value) && d.value < 0) ? '漏斗数值不能为负数。' : undefined}><Graphic title={props.title}>{good.map((d, i) => { const w1 = 220 * (d.value / max), w2 = 220 * ((good[i + 1]?.value ?? d.value) / max), y = 20 + i * h; return <Marker key={i} label={`${d.label}：${fmt(d.value)}${props.unit ?? ''}`}><polygon points={`${300-w1},${y} ${300+w1},${y} ${300+w2},${y+h-2} ${300-w2},${y+h-2}`} fill={color(d.label)} opacity=".8" /><text className="td-ext-mark-label" x="300" y={y + h / 2 + 4} textAnchor="middle">{short(d.label)} {fmt(d.value)}</text></Marker>; })}</Graphic><DataTable title={props.title} columns={['阶段', `数值${props.unit ? `（${props.unit}）` : ''}`]} rows={data.map(d => [d.label, d.value])} /></Frame>;
}
