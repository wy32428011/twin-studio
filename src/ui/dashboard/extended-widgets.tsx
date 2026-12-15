import { useEffect, useId, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { GlassPanel, StatusBadge, type DashboardStatus, type DataStateProps } from './components';
import './extended-widgets.css';

export interface WidgetProps extends DataStateProps { title: string }
export interface KeyValueItem { id: string; label: string; value: ReactNode }
export interface TableColumn<T> { key: string; label: string; render: (row: T) => ReactNode }
export interface DataTableProps<T> extends WidgetProps { rows: readonly T[]; columns: readonly TableColumn<T>[]; rowKey: (row: T) => string }

/** 可独立使用的数据状态反馈；ready 时展示调用方内容。 */
export function WidgetState({ state = 'ready', error, onRetry, children }: DataStateProps & { children?: ReactNode }) {
  if (state === 'ready') return <>{children}</>;
  if (state === 'loading') return <div className="tdx-state" role="status">正在加载数据…</div>;
  if (state === 'empty') return <div className="tdx-state">暂无数据</div>;
  return <div className="tdx-state" role="alert"><strong>数据暂不可用</strong><span>{error || '请检查数据来源。'}</span>{onRetry && <button type="button" onClick={onRetry}>重试</button>}</div>;
}
function effectiveState(state: DataStateProps['state'], count: number) { return state && state !== 'ready' ? state : count ? 'ready' : 'empty'; }
export function KeyValueTable({ title, items, state, error, onRetry }: WidgetProps & { items: readonly KeyValueItem[] }) {
  return <GlassPanel title={title}><WidgetState state={effectiveState(state, items.length)} error={error} onRetry={onRetry}><dl className="tdx-key-values">{items.map(item => <div key={item.id}><dt>{item.label}</dt><dd>{item.value ?? '—'}</dd></div>)}</dl></WidgetState></GlassPanel>;
}
export function DataTable<T>({ title, rows, columns, rowKey, state, error, onRetry }: DataTableProps<T>) {
  return <GlassPanel title={title}><WidgetState state={effectiveState(state, rows.length)} error={error} onRetry={onRetry}><div className="tdx-table-wrap"><table className="tdx-table"><caption>{title}</caption><thead><tr>{columns.map(column => <th scope="col" key={column.key}>{column.label}</th>)}</tr></thead><tbody>{rows.map(row => <tr key={rowKey(row)}>{columns.map(column => <td key={column.key}>{column.render(row)}</td>)}</tr>)}</tbody></table></div></WidgetState></GlassPanel>;
}
function useReducedMotion() {
  const [reduced, setReduced] = useState(true);
  useEffect(() => { const media = window.matchMedia('(prefers-reduced-motion: reduce)'); const update = () => setReduced(media.matches); update(); media.addEventListener('change', update); return () => media.removeEventListener('change', update); }, []);
  return reduced;
}
function useThemeReducedMotion(host: RefObject<HTMLDivElement | null>) {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const surface = host.current?.closest('[data-motion]');
    if (!surface) return;
    const update = () => setReduced(surface.getAttribute('data-motion') === 'reduced');
    update();
    const observer = new MutationObserver(update);
    observer.observe(surface, { attributes: true, attributeFilter: ['data-motion'] });
    return () => observer.disconnect();
  }, [host]);
  return reduced;
}
export interface CarouselTableProps<T> extends DataTableProps<T> { pageSize?: number; intervalMs?: number }
export function CarouselTable<T>({ rows, pageSize = 5, intervalMs = 5000, ...props }: CarouselTableProps<T>) {
  const [page, setPage] = useState(0); const [paused, setPaused] = useState(false); const [hovered, setHovered] = useState(false); const [focused, setFocused] = useState(false); const reduced = useReducedMotion(); const host = useRef<HTMLDivElement>(null); const themeReduced = useThemeReducedMotion(host);
  const size = Number.isFinite(pageSize) ? Math.max(1, Math.floor(pageSize)) : 5; const pages = Math.max(1, Math.ceil(rows.length / size)); const current = page % pages;
  useEffect(() => { if (paused || hovered || focused || reduced || themeReduced || pages < 2 || host.current?.closest('[data-motion="reduced"]')) return; const timer = window.setInterval(() => setPage(value => (value + 1) % pages), Number.isFinite(intervalMs) ? Math.max(1000, intervalMs) : 5000); return () => window.clearInterval(timer); }, [paused, hovered, focused, reduced, themeReduced, pages, intervalMs]);
  return <div ref={host} className="tdx-carousel" onFocusCapture={() => setFocused(true)} onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false); }} onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}><DataTable {...props} rows={rows.slice(current * size, (current + 1) * size)} /><div className="tdx-controls"><button type="button" disabled={pages < 2} onClick={() => setPage((current + pages - 1) % pages)}>上一页</button><span aria-live="polite">{current + 1} / {pages}</span><button type="button" disabled={pages < 2} onClick={() => setPage((current + 1) % pages)}>下一页</button><button type="button" disabled={pages < 2 || reduced || themeReduced} onClick={() => setPaused(value => !value)}>{reduced || themeReduced ? '已减少动态' : paused ? '继续轮播' : '暂停轮播'}</button></div></div>;
}

export interface AlarmItem { id: string; title: string; time: string; status: DashboardStatus; statusLabel?: string; source?: string; description?: string }
export interface AlarmCount { id: string; label: string; count: number | null; status: DashboardStatus }
export function AlarmCounts({ title, items, state, error, onRetry }: WidgetProps & { items: readonly AlarmCount[] }) {
  return <GlassPanel title={title}><WidgetState state={effectiveState(state, items.length)} error={error} onRetry={onRetry}><ul className="tdx-counts">{items.map(item => <li key={item.id}><StatusBadge status={item.status}>{item.label}</StatusBadge><strong>{item.count !== null && Number.isFinite(item.count) && item.count >= 0 ? item.count : '—'}</strong></li>)}</ul></WidgetState></GlassPanel>;
}
export interface AlarmListProps extends WidgetProps { items: readonly AlarmItem[]; onSelect?: (item: AlarmItem) => void }
export function AlarmList({ title, items, onSelect, state, error, onRetry }: AlarmListProps) {
  return <GlassPanel title={title}><WidgetState state={effectiveState(state, items.length)} error={error} onRetry={onRetry}><ul className="tdx-list">{items.map(item => <li key={item.id}><div><strong>{item.title}</strong><p>{item.source} {item.time}</p></div><StatusBadge status={item.status}>{item.statusLabel}</StatusBadge>{onSelect && <button type="button" onClick={() => onSelect(item)}>详情</button>}</li>)}</ul></WidgetState></GlassPanel>;
}
export const AlarmHistory = AlarmList;
export function AlarmDetail({ title, item, state, error, onRetry }: WidgetProps & { item: AlarmItem | null }) {
  return <KeyValueTable title={title} state={effectiveState(state, item ? 1 : 0)} error={error} onRetry={onRetry} items={item ? [{ id: 'title', label: '告警', value: item.title }, { id: 'status', label: '状态', value: <StatusBadge status={item.status}>{item.statusLabel}</StatusBadge> }, { id: 'time', label: '时间', value: item.time }, { id: 'source', label: '来源', value: item.source }, { id: 'description', label: '详情', value: item.description }] : []} />;
}
export interface ActivityItem { id: string; title: string; time: string; description?: string; status?: DashboardStatus; statusLabel?: string }
export function ActivityList({ title, items, onSelect, state, error, onRetry }: WidgetProps & { items: readonly ActivityItem[]; onSelect?: (item: ActivityItem) => void }) {
  return <GlassPanel title={title}><WidgetState state={effectiveState(state, items.length)} error={error} onRetry={onRetry}><ul className="tdx-list">{items.map(item => <li key={item.id}><div><strong>{item.title}</strong><p>{item.time}{item.description ? ` · ${item.description}` : ''}</p></div>{item.status && <StatusBadge status={item.status}>{item.statusLabel}</StatusBadge>}{onSelect && <button type="button" onClick={() => onSelect(item)}>查看</button>}</li>)}</ul></WidgetState></GlassPanel>;
}
export const EventList = ActivityList;
export const WorkOrderList = ActivityList;

export interface ImageItem { id: string; src: string; alt: string; caption?: string }
function safeMediaUrl(src: string, allowInlineImage = false) { const value = src.trim(); return !!value && !/^\/\//.test(value) && (!/^[a-z][a-z\d+.-]*:/i.test(value) || /^(https?:|blob:)/i.test(value) || allowInlineImage && /^data:image\/(?:png|jpeg|gif|webp|svg\+xml)(?:;charset=[\w-]+)?(?:;base64)?,/i.test(value)); }
export function DashboardImage({ title, image, state, error, onRetry }: WidgetProps & { image: ImageItem | null }) {
  const [failed, setFailed] = useState(false); useEffect(() => setFailed(false), [image?.src]);
  const invalid = !!image && (!safeMediaUrl(image.src, true) || failed);
  return <GlassPanel title={title}><WidgetState state={state && state !== 'ready' ? state : invalid ? 'error' : image ? 'ready' : 'empty'} error={invalid ? '图片地址不支持或加载失败。' : error} onRetry={onRetry}>{image && !invalid && <figure className="tdx-media"><img src={image.src} alt={image.alt} loading="lazy" onError={() => setFailed(true)} />{image.caption && <figcaption>{image.caption}</figcaption>}</figure>}</WidgetState></GlassPanel>;
}
export function ImageCarousel({ title, images, intervalMs = 5000, state, error, onRetry }: WidgetProps & { images: readonly ImageItem[]; intervalMs?: number }) {
  const [index, setIndex] = useState(0); const [paused, setPaused] = useState(false); const [hovered, setHovered] = useState(false); const [focused, setFocused] = useState(false); const reduced = useReducedMotion(); const host = useRef<HTMLDivElement>(null); const themeReduced = useThemeReducedMotion(host); const current = images.length ? index % images.length : 0;
  useEffect(() => { if (paused || hovered || focused || reduced || themeReduced || images.length < 2 || host.current?.closest('[data-motion="reduced"]')) return; const timer = window.setInterval(() => setIndex(value => (value + 1) % images.length), Number.isFinite(intervalMs) ? Math.max(1000, intervalMs) : 5000); return () => window.clearInterval(timer); }, [paused, hovered, focused, reduced, themeReduced, images.length, intervalMs]);
  return <div ref={host} className="tdx-carousel" onFocusCapture={() => setFocused(true)} onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false); }} onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}><DashboardImage title={title} image={images[current] ?? null} state={state} error={error} onRetry={onRetry} /><div className="tdx-controls"><button type="button" disabled={images.length < 2} onClick={() => setIndex((current + images.length - 1) % images.length)}>上一张</button><span aria-live="polite">{images.length ? current + 1 : 0} / {images.length}</span><button type="button" disabled={images.length < 2} onClick={() => setIndex((current + 1) % images.length)}>下一张</button><button type="button" disabled={images.length < 2 || reduced || themeReduced} onClick={() => setPaused(value => !value)}>{reduced || themeReduced ? '已减少动态' : paused ? '继续轮播' : '暂停轮播'}</button></div></div>;
}
export interface VideoSource { src: string; type?: string }
export function DashboardVideo({ title, source, state, error, onRetry }: WidgetProps & { source: VideoSource | null }) {
  const [failed, setFailed] = useState(false); useEffect(() => setFailed(false), [source?.src, source?.type]);
  const unsupported = !!source && (!safeMediaUrl(source.src) || /\.(m3u8|mpd)(?:[?#]|$)/i.test(source.src) || /(?:mpegurl|dash\+xml)/i.test(source.type ?? ''));
  return <GlassPanel title={title}><WidgetState state={state && state !== 'ready' ? state : unsupported || failed ? 'error' : source ? 'ready' : 'empty'} error={unsupported ? '不支持此协议或流格式，请提供浏览器原生支持的视频源。' : failed ? '视频无法播放，格式或编码可能不受浏览器支持。' : error} onRetry={onRetry}>{source && !unsupported && !failed && <video className="tdx-video" controls preload="metadata" aria-label={title} src={source.src} onError={() => setFailed(true)} />}</WidgetState></GlassPanel>;
}

export interface TimeRange { start: string; end: string }
export function TimeRangeControl({ value, onChange, disabled = false }: { value: TimeRange; onChange: (value: TimeRange) => void; disabled?: boolean }) {
  const invalid = !!value.start && !!value.end && value.start > value.end;
  return <fieldset className="tdx-fields" disabled={disabled}><legend>时间范围</legend><label>开始<input type="datetime-local" value={value.start} onChange={e => onChange({ ...value, start: e.target.value })} /></label><label>结束<input type="datetime-local" value={value.end} onChange={e => onChange({ ...value, end: e.target.value })} /></label>{invalid && <span role="alert">结束时间不能早于开始时间。</span>}</fieldset>;
}
export interface TimelineItem { id: string; time: string; label: string; description?: string }
export function Timeline({ title, items, onSelect, state, error, onRetry }: WidgetProps & { items: readonly TimelineItem[]; onSelect?: (item: TimelineItem) => void }) {
  return <GlassPanel title={title}><WidgetState state={effectiveState(state, items.length)} error={error} onRetry={onRetry}><ol className="tdx-timeline">{items.map(item => <li key={item.id}><time>{item.time}</time>{onSelect ? <button type="button" onClick={() => onSelect(item)}>{item.label}</button> : <strong>{item.label}</strong>}{item.description && <p>{item.description}</p>}</li>)}</ol></WidgetState></GlassPanel>;
}
export interface FilterOption { value: string; label: string }
export function SearchFilter({ query, onQueryChange, filter, onFilterChange, options, disabled = false }: { query: string; onQueryChange: (value: string) => void; filter: string; onFilterChange: (value: string) => void; options: readonly FilterOption[]; disabled?: boolean }) {
  const hasEmptyOption = options.some(option => option.value === '');
  const unavailable = filter !== '' && !options.some(option => option.value === filter);
  return <div className="tdx-fields">
    <label>搜索<input type="search" value={query} disabled={disabled} onChange={e => onQueryChange(e.target.value)} /></label>
    <label>筛选<select value={filter} disabled={disabled} onChange={e => onFilterChange(e.target.value)}>
      {!hasEmptyOption && <option value="">未筛选</option>}
      {unavailable && <option value={filter} disabled>已选值不在当前选项中</option>}
      {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select></label>
  </div>;
}
export function DashboardButton({ children, onClick, disabled = false }: { children: ReactNode; onClick: () => void; disabled?: boolean }) { return <button className="tdx-button" type="button" disabled={disabled} onClick={onClick}>{children}</button>; }

export interface CommandResult { message: string }
export interface CommandControlProps<T> { label: string; value: T; onCommand: (next: T) => Promise<CommandResult>; disabled?: boolean; confirm?: boolean }
function useCommand<T>({ onCommand, confirm = true, disabled = false }: Pick<CommandControlProps<T>, 'onCommand' | 'confirm' | 'disabled'>, constraints?: { values: readonly unknown[]; validate: (value: T) => boolean }) {
  const [pending, setPending] = useState(false); const [candidate, setCandidate] = useState<{ value: T } | null>(null); const [message, setMessage] = useState(''); const [error, setError] = useState(''); const busy = useRef(false);
  const previousCallback = useRef(onCommand);
  const previousConstraints = useRef(constraints?.values);
  const constraintsChanged = !!constraints && (!previousConstraints.current || constraints.values.some((value, index) => !Object.is(value, previousConstraints.current![index])));
  useEffect(() => { if (disabled || previousCallback.current !== onCommand || constraintsChanged) setCandidate(null); previousCallback.current = onCommand; previousConstraints.current = constraints?.values; });
  async function execute(value: T) { if (busy.current || disabled || previousCallback.current !== onCommand || constraintsChanged || (constraints && !constraints.validate(value))) { setCandidate(null); return; } busy.current = true; setPending(true); setCandidate(null); setMessage(''); setError(''); try { const result = await onCommand(value); setMessage(result.message); } catch (reason) { setError(reason instanceof Error ? reason.message : '命令执行失败'); } finally { busy.current = false; setPending(false); } }
  function request(value: T) { if (busy.current || disabled || constraintsChanged || (constraints && !constraints.validate(value))) return; setMessage(''); setError(''); if (confirm) setCandidate({ value }); else void execute(value); }
  return { pending, candidate, message, error, disabled: disabled || previousCallback.current !== onCommand || constraintsChanged || (!!candidate && !!constraints && !constraints.validate(candidate.value)), request, execute, cancel: () => setCandidate(null) };
}
function CommandFeedback<T>({ command, formatCandidate }: { command: ReturnType<typeof useCommand<T>>; formatCandidate: (value: T) => string }) {
  return <div className="tdx-command-feedback">{command.candidate && <div role="group" aria-label="确认命令"><span>确认执行：{formatCandidate(command.candidate.value)}？</span><button type="button" disabled={command.disabled} onClick={() => void command.execute(command.candidate!.value)}>确认</button><button type="button" onClick={command.cancel}>取消</button></div>}{command.pending && <span role="status">命令处理中…</span>}{command.message && <span role="status">{command.message}</span>}{command.error && <span role="alert">{command.error}</span>}</div>;
}
/** value 由调用方维护；成功返回不会自行假定设备状态已改变。 */
export function DeviceSwitch(props: CommandControlProps<boolean>) {
  const command = useCommand(props, { values: [props.value], validate: next => next !== props.value }); return <div className="tdx-command"><button type="button" role="switch" aria-checked={props.value} disabled={props.disabled || command.pending || !!command.candidate} onClick={() => command.request(!props.value)}>{props.label}：{props.value ? '开启' : '关闭'}</button><CommandFeedback command={command} formatCandidate={value => `${props.label}：${value ? '开启' : '关闭'}`} /></div>;
}
export interface ParameterStepperProps extends CommandControlProps<number> { min: number; max: number; step: number; unit?: string }
export function ParameterStepper(props: ParameterStepperProps) {
  const valid = [props.value, props.min, props.max, props.step].every(Number.isFinite) && props.step > 0 && props.min <= props.max && props.value >= props.min && props.value <= props.max;
  const command = useCommand(props, { values: [props.value, props.min, props.max, props.step], validate: next => valid && Number.isFinite(next) && next >= props.min && next <= props.max && (next === Math.min(props.max, Number((props.value + props.step).toPrecision(12))) || next === Math.max(props.min, Number((props.value - props.step).toPrecision(12)))) });
  const change = (direction: number) => { const next = Number((props.value + direction * props.step).toPrecision(12)); command.request(Math.min(props.max, Math.max(props.min, next))); };
  return <div className="tdx-command"><div className="tdx-stepper" role="group" aria-label={props.label}><button type="button" aria-label={`减少${props.label}`} disabled={!valid || props.disabled || command.pending || !!command.candidate || props.value <= props.min} onClick={() => change(-1)}>−</button><output>{valid ? `${props.value}${props.unit ?? ''}` : '参数无效'}</output><button type="button" aria-label={`增加${props.label}`} disabled={!valid || props.disabled || command.pending || !!command.candidate || props.value >= props.max} onClick={() => change(1)}>+</button></div><CommandFeedback command={command} formatCandidate={value => `${props.label}：${value}${props.unit ?? ''}`} /></div>;
}

export function IconDivider({ icon, label }: { icon?: ReactNode; label?: string }) { return <div className="tdx-divider" role="separator" aria-label={label}><span aria-hidden="true">{icon}</span>{label && <span>{label}</span>}</div>; }
export function WidgetContainer({ title, children, extra }: { title: string; children: ReactNode; extra?: ReactNode }) { return <GlassPanel title={title} extra={extra}>{children}</GlassPanel>; }
export interface OverlayProps { open: boolean; title: string; onClose: () => void; children: ReactNode }
export function DashboardDialog({ open, title, onClose, children }: OverlayProps) {
  const ref = useRef<HTMLDialogElement>(null); const id = useId();
  useEffect(() => { const dialog = ref.current; if (!dialog) return; if (open && !dialog.open) dialog.showModal(); else if (!open && dialog.open) dialog.close(); }, [open]);
  return <dialog ref={ref} className="tdx-dialog" aria-labelledby={id} onCancel={event => { event.preventDefault(); onClose(); }} onClose={() => { if (open) onClose(); }}><header><h2 id={id}>{title}</h2><button type="button" onClick={onClose} aria-label="关闭">×</button></header>{children}</dialog>;
}
export function DashboardDrawer(props: OverlayProps) {
  const ref = useRef<HTMLDialogElement>(null); const id = useId();
  useEffect(() => { const dialog = ref.current; if (!dialog) return; if (props.open && !dialog.open) dialog.showModal(); else if (!props.open && dialog.open) dialog.close(); }, [props.open]);
  return <dialog ref={ref} className="tdx-dialog tdx-drawer" aria-labelledby={id} onCancel={event => { event.preventDefault(); props.onClose(); }} onClose={() => { if (props.open) props.onClose(); }}><header><h2 id={id}>{props.title}</h2><button type="button" onClick={props.onClose} aria-label="关闭">×</button></header>{props.children}</dialog>;
}
export function LiveClock({ locale = 'zh-CN', timeZone }: { locale?: string; timeZone?: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return <DateClock value={now} locale={locale} timeZone={timeZone} />;
}

/** 时间由调用方传入，时钟更新频率与时区由调用方决定。 */
export function DateClock({ value, locale = 'zh-CN', timeZone }: { value: Date | number | string; locale?: string; timeZone?: string }) {
  const formatter = useMemo(() => {
    try { return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium', timeZone }); }
    catch { return null; }
  }, [locale, timeZone]);
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return <span>时间无效</span>;
  if (!formatter) return <span>时间格式或时区无效</span>;
  return <time className="tdx-clock" dateTime={date.toISOString()}>{formatter.format(date)}</time>;
}
