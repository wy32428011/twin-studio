import { useEffect, useId, useRef, useState, type CSSProperties, type HTMLAttributes, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { DASHBOARD_THEMES, DEFAULT_DASHBOARD_THEME, dashboardThemeAttributes, type DashboardThemeId } from './themes';
import './dashboard.css';
import './dashboard-theme-effects.css';

function DropletOpticsDefs() {
  return <svg width="0" height="0" className="td-droplet-defs" aria-hidden="true">
    <defs>
      <filter id="td-droplet-refract" x="-15%" y="-15%" width="130%" height="130%">
        <feTurbulence type="turbulence" baseFrequency="0.014 0.02" numOctaves={2} seed={7} result="wave" />
        <feGaussianBlur in="wave" stdDeviation="1.3" result="smoothWave" />
        <feDisplacementMap in="SourceGraphic" in2="smoothWave" scale="5.5" xChannelSelector="R" yChannelSelector="G" />
      </filter>
      <filter id="td-drop-soft-glow" x="-30%" y="-30%" width="160%" height="160%">
        <feGaussianBlur in="SourceGraphic" stdDeviation="0.8" result="softCore" />
        <feMerge><feMergeNode in="softCore" /><feMergeNode in="SourceGraphic" /></feMerge>
      </filter>
      <filter id="td-drop-meniscus-blur" x="-25%" y="-25%" width="150%" height="150%">
        <feGaussianBlur in="SourceGraphic" stdDeviation="1.2" />
      </filter>
      <radialGradient id="td-drop-caustic" cx="56%" cy="56%" r="50%">
        <stop offset="0%" stopColor="#ffffff" stopOpacity=".96" />
        <stop offset="34%" stopColor="#8cf6ff" stopOpacity=".78" />
        <stop offset="68%" stopColor="#58e4ff" stopOpacity=".28" />
        <stop offset="100%" stopColor="#041828" stopOpacity="0" />
      </radialGradient>
      <radialGradient id="td-drop-body" cx="46%" cy="46%" r="56%" fx="34%" fy="32%">
        <stop offset="0%" stopColor="#ffffff" stopOpacity=".04" />
        <stop offset="44%" stopColor="#dffaff" stopOpacity=".07" />
        <stop offset="70%" stopColor="#b8f4ff" stopOpacity=".12" />
        <stop offset="88%" stopColor="#8cf6ff" stopOpacity=".46" />
        <stop offset="96%" stopColor="#e8fdff" stopOpacity=".82" />
        <stop offset="100%" stopColor="#ffffff" stopOpacity=".94" />
      </radialGradient>
      <linearGradient id="td-drop-belly" x1="26%" y1="30%" x2="88%" y2="92%">
        <stop offset="0%" stopColor="#8cf6ff" stopOpacity="0" />
        <stop offset="52%" stopColor="#8cf6ff" stopOpacity=".64" />
        <stop offset="84%" stopColor="#d8fcff" stopOpacity=".92" />
        <stop offset="100%" stopColor="#ffffff" stopOpacity=".98" />
      </linearGradient>
      <linearGradient id="td-drop-rim" x1="14%" y1="10%" x2="88%" y2="92%">
        <stop offset="0%" stopColor="#ffffff" stopOpacity=".98" />
        <stop offset="28%" stopColor="#bef8ff" stopOpacity=".34" />
        <stop offset="66%" stopColor="#8cf6ff" stopOpacity=".78" />
        <stop offset="100%" stopColor="#ffffff" stopOpacity=".98" />
      </linearGradient>
      <linearGradient id="td-wet-trail-grad" x1="0%" y1="0%" x2="0%" y2="100%">
        <stop offset="0%" stopColor="#ffffff" stopOpacity="0" />
        <stop offset="35%" stopColor="#d8fcff" stopOpacity=".78" />
        <stop offset="80%" stopColor="#72ecff" stopOpacity=".94" />
        <stop offset="100%" stopColor="#ffffff" stopOpacity=".98" />
      </linearGradient>
      <symbol id="td-sculpted-drop" viewBox="0 0 64 64" overflow="visible">
        <path d="M26 53 C38 58, 52 51, 56 38 C60 49, 49 61, 34 61 C24 61, 19 56, 26 53 Z" fill="url(#td-drop-caustic)" filter="url(#td-drop-soft-glow)" />
        <path d="M31 7 C46 7, 56 19, 55 34 C54 48, 42 56, 28 55 C14 54, 7 43, 8 29 C9 15, 18 7, 31 7 Z" fill="url(#td-drop-body)" stroke="url(#td-drop-rim)" strokeWidth="1.25" />
        <path d="M9.8 29 C10.4 16.5, 19 9.2, 31 8.8 C20.5 11.2, 13.2 18.4, 12.2 29.5 C11.6 35.5, 13.4 40.5, 16.8 44.2 C11.8 40.4, 9.4 35, 9.8 29 Z" fill="rgba(4,24,40,0.42)" filter="url(#td-drop-meniscus-blur)" />
        <path d="M20 46.5 C31 53.5, 46.5 48.5, 51.5 34.5 C53 45.5, 42.5 54, 29 53.2 C21.5 52.6, 17.5 49, 20 46.5 Z" fill="url(#td-drop-belly)" filter="url(#td-drop-soft-glow)" />
        <path d="M15.5 23.5 C18 15.8, 25 11.8, 32.5 12.2 C25.8 14.2, 20.2 18.2, 17.8 25 C16.4 26.2, 14.8 25.4, 15.5 23.5 Z" fill="#ffffff" fillOpacity=".92" filter="url(#td-drop-soft-glow)" />
        <circle cx="21.5" cy="16.2" r="1.45" fill="#ffffff" fillOpacity=".99" />
        <circle cx="15.2" cy="27.2" r=".95" fill="#ffffff" fillOpacity=".86" />
        <path d="M33 50.2 C40.5 50.8, 46.8 46.2, 49.4 39.8 C48.2 46.6, 41.8 51.8, 33.8 51.6 Z" fill="#ffffff" fillOpacity=".88" />
      </symbol>
      <symbol id="td-teardrop-bead" viewBox="0 0 68 84" overflow="visible">
        <path d="M27 72 C40 78, 54 69, 58 54 C62 67, 50 81, 35 81 C24 81, 20 75, 27 72 Z" fill="url(#td-drop-caustic)" filter="url(#td-drop-soft-glow)" />
        <path d="M33 9 C45 9, 55 24, 56 44 C57 62, 45 74, 31 74 C17 74, 8 62, 9 45 C10 25, 21 9, 33 9 Z" fill="url(#td-drop-body)" stroke="url(#td-drop-rim)" strokeWidth="1.25" />
        <path d="M10.8 44 C11.5 26, 20.5 12.5, 32.5 11 C22.5 14.5, 14.8 27.5, 13.5 44.5 C12.8 52.5, 15 58.5, 18.8 62.5 C13.2 58, 10.4 51.5, 10.8 44 Z" fill="rgba(4,24,40,0.42)" filter="url(#td-drop-meniscus-blur)" />
        <path d="M20 63.5 C31.5 71.5, 47 65.5, 52 48.5 C53.8 61.5, 43 72, 30 71.5 C21.5 71, 17.5 66.5, 20 63.5 Z" fill="url(#td-drop-belly)" filter="url(#td-drop-soft-glow)" />
        <path d="M17.2 33.5 C19.8 23.2, 26.2 16.8, 33.2 16.5 C27 19.5, 21.8 25.8, 19.6 35 C18.2 36.4, 16.5 35.6, 17.2 33.5 Z" fill="#ffffff" fillOpacity=".92" filter="url(#td-drop-soft-glow)" />
        <circle cx="23.2" cy="23.5" r="1.5" fill="#ffffff" fillOpacity=".99" />
        <circle cx="16.8" cy="37.8" r="1" fill="#ffffff" fillOpacity=".86" />
        <path d="M34 68.2 C42 68.8, 48.2 63.2, 50.8 55.5 C49.5 63.8, 43 70, 34.8 69.8 Z" fill="#ffffff" fillOpacity=".9" />
      </symbol>
    </defs>
  </svg>;
}

function DropletField() {
  return <svg className="td-droplet-field" viewBox="0 0 900 560" preserveAspectRatio="xMaxYMin meet" aria-hidden="true">
    <line className="td-wet-trail" x1="691" y1="4" x2="691" y2="54" />
    <use href="#td-teardrop-bead" x="668" y="8" width="46" height="58" />
    <use href="#td-sculpted-drop" x="632" y="14" width="28" height="28" />
    <use href="#td-sculpted-drop" x="610" y="28" width="15" height="15" />
    <circle cx="598" cy="37" r="3" fill="#e8fcff" fillOpacity=".75" />
    <use href="#td-sculpted-drop" x="582" y="148" width="38" height="38" />
    <use href="#td-sculpted-drop" x="624" y="166" width="20" height="20" />
    <use href="#td-sculpted-drop" x="648" y="178" width="10.5" height="10.5" />
    <circle cx="663" cy="186" r="2.8" fill="#e8fcff" fillOpacity=".72" />
    <line className="td-wet-trail" x1="862" y1="236" x2="862" y2="286" />
    <use href="#td-teardrop-bead" x="842" y="242" width="40" height="50" />
    <use href="#td-sculpted-drop" x="850" y="298" width="21" height="21" />
    <use href="#td-sculpted-drop" x="858" y="323" width="10.5" height="10.5" />
    <use href="#td-sculpted-drop" x="552" y="418" width="36" height="36" />
    <use href="#td-sculpted-drop" x="592" y="436" width="19" height="19" />
    <use href="#td-sculpted-drop" x="614" y="447" width="9.5" height="9.5" />
    <circle cx="628" cy="455" r="2.6" fill="#e8fcff" fillOpacity=".7" />
  </svg>;
}

function DropletPanelBeads() {
  return <svg className="td-droplet-beads" aria-hidden="true">
    <use href="#td-sculpted-drop" x="calc(100% - 86px)" y="3" width="26" height="26" />
    <use href="#td-sculpted-drop" x="calc(100% - 57px)" y="5" width="14.5" height="14.5" />
    <use href="#td-sculpted-drop" x="calc(100% - 40px)" y="8" width="8" height="8" />
    <circle className="td-mist" cx="calc(100% - 29px)" cy="11" r="1.7" />
    <line className="td-wet-trail" x1="calc(100% - 11px)" y1="30" x2="calc(100% - 11px)" y2="72" />
    <use href="#td-teardrop-bead" x="calc(100% - 19px)" y="38" width="15" height="19" />
    <use href="#td-sculpted-drop" x="calc(100% - 15px)" y="61" width="8.5" height="8.5" />
    <circle className="td-mist" cx="calc(100% - 9px)" cy="74" r="1.5" />
  </svg>;
}

const numberFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const format = (value: number) => numberFormat.format(value);
export type DashboardDataState = 'ready' | 'loading' | 'empty' | 'error';
export interface DataStateProps {
  state?: DashboardDataState;
  error?: string;
  emptyText?: string;
  onRetry?: () => void;
}

export interface DashboardSurfaceProps extends HTMLAttributes<HTMLElement> {
  theme?: DashboardThemeId;
  motion?: boolean;
  transparency?: boolean;
  background?: 'atmosphere' | 'transparent';
  widgetUsesDroplet?: boolean;
}

/** 每张画布共用一份水滴图形定义。切换主题属性保留组件的焦点和运行状态。 */
export function DashboardSurface({ theme = DEFAULT_DASHBOARD_THEME, motion = true, transparency = true, background = 'atmosphere', widgetUsesDroplet = false, className = '', children, ...rest }: DashboardSurfaceProps) {
  return <section {...rest} className={`td-surface ${background === 'transparent' ? 'td-surface-transparent' : ''} ${className}`}
    {...dashboardThemeAttributes(theme, motion, transparency)}>
    {theme === 'droplet' || widgetUsesDroplet ? <DropletOpticsDefs /> : null}
    {background === 'atmosphere' ? <div className="td-atmosphere" aria-hidden="true"><i className="td-orb" />{theme === 'droplet' ? <DropletField /> : null}</div> : null}
    <div className="td-content">{children}</div>
  </section>;
}

export function DashboardThemeSwitcher({ value, onChange, disabled = false }: { value: DashboardThemeId; onChange: (theme: DashboardThemeId) => void; disabled?: boolean }) {
  return <div className="td-theme-switcher" role="group" aria-label="一键切换大屏主题">
    {DASHBOARD_THEMES.map(theme => <button type="button" className="td-theme-option" key={theme.id} data-theme-option={theme.id}
      aria-pressed={value === theme.id} disabled={disabled} onClick={() => onChange(theme.id)}>
      <span className="td-theme-swatch" aria-hidden="true" style={{ background: theme.swatch }} />
      <span className="td-theme-name">{theme.name}</span><span className="td-theme-caption">{theme.description}</span>
      <span className="td-theme-check" aria-hidden="true">{value === theme.id ? '✓' : ''}</span>
    </button>)}
  </div>;
}

export interface GlassPanelProps {
  title?: string;
  extra?: ReactNode;
  children: ReactNode;
  className?: string;
  label?: string;
}

let reducedMotionQuery: MediaQueryList | null | undefined;
function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  if (reducedMotionQuery === undefined) reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  return Boolean(reducedMotionQuery?.matches);
}

export function GlassPanel({ title, extra, children, className = '', label }: GlassPanelProps) {
  const titleId = useId();
  const frame = useRef<number | null>(null);
  const pointer = useRef({ x: 0, y: 0 });
  useEffect(() => () => { if (frame.current !== null) cancelAnimationFrame(frame.current); }, []);
  const rippleLayer = useRef<HTMLSpanElement | null>(null);
  function triggerRipple(element: HTMLElement, clientX?: number, clientY?: number) {
    const surface = element.closest('.td-surface');
    if (!surface || surface.getAttribute('data-dashboard-theme') !== 'droplet' || surface.getAttribute('data-motion') === 'reduced' || prefersReducedMotion()) return;
    const layer = rippleLayer.current;
    if (!layer) return;
    const rect = element.getBoundingClientRect();
    const ripple = document.createElement('span');
    ripple.className = 'td-water-ripple';
    ripple.style.setProperty('--td-rx', `${clientX !== undefined ? clientX - rect.left : rect.width * 0.62}px`);
    ripple.style.setProperty('--td-ry', `${clientY !== undefined ? clientY - rect.top : rect.height * 0.48}px`);
    layer.appendChild(ripple);
    element.classList.remove('td-bead-shiver');
    void element.offsetWidth;
    element.classList.add('td-bead-shiver');
    ripple.addEventListener('animationend', () => ripple.remove(), { once: true });
  }
  function move(event: PointerEvent<HTMLElement>) {
    const element = event.currentTarget;
    if (event.pointerType === 'touch' || prefersReducedMotion()) return;
    const surface = element.closest('.td-surface');
    if (surface?.matches('[data-motion="reduced"], [data-transparency="solid"], [data-fixed-frame]')) return;
    pointer.current = { x: event.clientX, y: event.clientY };
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      const rect = element.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const px = Math.max(0, Math.min(100, (pointer.current.x - rect.left) / rect.width * 100));
      const py = Math.max(0, Math.min(100, (pointer.current.y - rect.top) / rect.height * 100));
      element.style.setProperty('--td-mx', `${px.toFixed(1)}%`);
      element.style.setProperty('--td-my', `${py.toFixed(1)}%`);
      element.style.setProperty('--td-cx', `${(100 - px).toFixed(1)}%`);
      element.style.setProperty('--td-cy', `${(100 - py * 0.6).toFixed(1)}%`);
      element.style.setProperty('--td-tilt-x', `${((px - 50) * 0.04).toFixed(2)}px`);
      element.style.setProperty('--td-tilt-y', `${((py - 50) * 0.04).toFixed(2)}px`);
    });
  }
  function enter(event: PointerEvent<HTMLElement>) {
    if (event.pointerType === 'touch') return;
    triggerRipple(event.currentTarget, event.clientX, event.clientY);
  }
  function click(event: MouseEvent<HTMLElement>) {
    triggerRipple(event.currentTarget, event.clientX, event.clientY);
  }
  return <article className={`td-panel ${className}`} aria-labelledby={title ? titleId : undefined} aria-label={title ? undefined : label} onPointerMove={move} onPointerEnter={enter} onClick={click}>
    <DropletPanelBeads />
    <span ref={rippleLayer} className="td-ripple-layer" aria-hidden="true" />
    {title || extra ? <header className="td-panel-heading">{title ? <h3 id={titleId}>{title}</h3> : <span />}{extra}</header> : null}
    <div className="td-panel-content">{children}</div>
  </article>;
}

function DataState({ state, error, emptyText, onRetry }: DataStateProps) {
  if (state === 'loading') return <div className="td-state" data-state="loading" role="status"><span className="td-skeleton" aria-hidden="true" /><span>正在加载数据…</span></div>;
  if (state === 'error') return <div className="td-state" data-state="error" role="alert"><strong>数据暂不可用</strong><span>{error || '请检查数据来源后重试。'}</span>{onRetry ? <button type="button" className="td-utility-button" onClick={onRetry}>重试</button> : null}</div>;
  return <div className="td-state" data-state="empty"><strong>暂无数据</strong><span>{emptyText || '等待有效数据传入后显示。'}</span></div>;
}

export function DashboardHeader({ title, subtitle, extra }: { title: string; subtitle?: string; extra?: ReactNode }) {
  return <header className="td-header"><div className="td-header-title"><h2>{title}</h2>{subtitle ? <p>{subtitle}</p> : null}</div>{extra ? <div className="td-header-meta">{extra}</div> : null}</header>;
}

export interface MetricCardProps extends DataStateProps {
  title: string;
  value: number | string | null;
  unit?: string;
  description?: string;
  change?: { value: number; label: string; tone?: 'positive' | 'negative' | 'neutral' };
}
export function MetricCard({ title, value, unit, description, change, state = 'ready', error, emptyText, onRetry }: MetricCardProps) {
  const hasValue = finite(value) || (typeof value === 'string' && value.trim().length > 0);
  const displayState = state === 'ready' && !hasValue ? 'empty' : state;
  return <GlassPanel title={title} className="td-metric">
    {displayState !== 'ready' ? <DataState state={displayState} error={error} emptyText={emptyText} onRetry={onRetry} /> : <>
      <div className="td-metric-value"><strong>{finite(value) ? format(value) : value}</strong>{unit ? <span>{unit}</span> : null}</div>
      {change && finite(change.value) ? <div className="td-metric-change" data-tone={change.tone ?? 'neutral'}><span>{change.value > 0 ? '↑' : change.value < 0 ? '↓' : '—'} {format(Math.abs(change.value))}%</span> {change.label}</div> : null}
      {description ? <p className="td-metric-description">{description}</p> : null}
    </>}
  </GlassPanel>;
}

export interface TrendPoint { label: string; value: number | null }
export interface TrendChartProps extends DataStateProps { title: string; data: readonly TrendPoint[]; unit?: string; description?: string }
export function TrendChart({ title, data, unit = '', description, state = 'ready', error, emptyText, onRetry }: TrendChartProps) {
  const id = useId();
  const [active, setActive] = useState<number | null>(null);
  const [tableOpen, setTableOpen] = useState(false);
  let minimum = 0;
  let maximum = 0;
  let count = 0;
  for (const point of data) if (finite(point.value)) { minimum = Math.min(minimum, point.value); maximum = Math.max(maximum, point.value); count++; }
  if (minimum === maximum) maximum = minimum + 1;
  const x = (index: number) => data.length === 1 ? 319 : 48 + index / (data.length - 1) * 542;
  const y = (value: number) => 190 - (value - minimum) / (maximum - minimum) * 160;
  const segments: Array<Array<{ x: number; y: number }>> = [];
  let segment: Array<{ x: number; y: number }> = [];
  // 缺失观测必须断线，不能用连线伪造缺失时段的数据。
  data.forEach((point, index) => {
    if (finite(point.value)) segment.push({ x: x(index), y: y(point.value) });
    else if (segment.length) { segments.push(segment); segment = []; }
  });
  if (segment.length) segments.push(segment);
  const line = segments.map(points => points.map((point, index) => `${index ? 'L' : 'M'}${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(' ')).join(' ');
  const area = segments.filter(points => points.length > 1).map(points => `M${points[0].x},${y(0)} ${points.map(point => `L${point.x},${point.y}`).join(' ')} L${points.at(-1)!.x},${y(0)} Z`).join(' ');
  const displayState = state === 'ready' && !count ? 'empty' : state;
  const selected = active === null ? undefined : data[active];
  const ticks = [minimum, minimum + (maximum - minimum) / 2, maximum];
  const labelEvery = Math.max(1, Math.ceil((data.length - 1) / 6));
  return <GlassPanel title={title} extra={unit ? <small>单位：{unit}</small> : null} className="td-trend">
    {displayState !== 'ready' ? <DataState state={displayState} error={error} emptyText={emptyText} onRetry={onRetry} /> : <>
      {description ? <p className="td-metric-description">{description}</p> : null}
      <svg className="td-chart" viewBox="0 0 600 240" role="group" aria-labelledby={`${id}-title`}>
        <title id={`${id}-title`}>{title}，可聚焦数据点查看数值，完整数据见下方表格。</title>
        <defs><linearGradient id={`${id}-area`} x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="var(--td-accent)" stopOpacity=".2" /><stop offset="100%" stopColor="var(--td-accent)" stopOpacity=".01" /></linearGradient></defs>
        {ticks.map((tick, index) => <g key={index}><line className="td-chart-grid" x1="48" x2="590" y1={y(tick)} y2={y(tick)} /><text className="td-chart-axis" x="38" y={y(tick) + 4} textAnchor="end">{format(tick)}</text></g>)}
        <path className="td-chart-area" d={area} fill={`url(#${id}-area)`} />
        <path className="td-chart-line" d={line} />
        {line ? <path className="td-chart-line-pulse" d={line} /> : null}
        {segments.at(-1)?.at(-1) ? <>
          <circle className="td-chart-point-ripple" cx={segments.at(-1)!.at(-1)!.x} cy={segments.at(-1)!.at(-1)!.y} r="7" />
          <circle className="td-chart-point-ripple td-delay" cx={segments.at(-1)!.at(-1)!.x} cy={segments.at(-1)!.at(-1)!.y} r="7" />
        </> : null}
        {active !== null && selected && finite(selected.value) ? <line className="td-chart-grid" x1={x(active)} x2={x(active)} y1="24" y2="194" /> : null}
        {data.map((point, index) => <g key={`${index}-${point.label}`}>
          {finite(point.value) ? <><circle className="td-chart-point" cx={x(index)} cy={y(point.value)} r={active === index ? 5 : 4} />
            <circle className="td-chart-target" role="img" tabIndex={0} aria-label={`${point.label}：${format(point.value)}${unit}`} cx={x(index)} cy={y(point.value)} r="14"
              onPointerEnter={() => setActive(index)} onPointerLeave={() => setActive(null)} onFocus={() => setActive(index)} onBlur={() => setActive(null)} />
          </> : null}
          {index % labelEvery === 0 || index === data.length - 1 ? <text className="td-chart-axis" x={x(index)} y="220" textAnchor={index === 0 ? 'start' : index === data.length - 1 ? 'end' : 'middle'}>{point.label.length > 12 ? `${point.label.slice(0, 11)}…` : point.label}</text> : null}
        </g>)}
      </svg>
      {selected && finite(selected.value) ? <div className="td-chart-tooltip" role="status">{selected.label}：{format(selected.value)} {unit}</div> : null}
      <details className="td-data-table" onToggle={event => setTableOpen(event.currentTarget.open)}><summary>查看数据表</summary>{tableOpen ? <table><caption>{title}{unit ? `（${unit}）` : ''}</caption><thead><tr><th scope="col">时间</th><th scope="col">数值</th></tr></thead><tbody>{data.map((point, index) => <tr key={`${index}-${point.label}`}><th scope="row">{point.label}</th><td>{finite(point.value) ? format(point.value) : '缺失'}</td></tr>)}</tbody></table> : null}</details>
    </>}
  </GlassPanel>;
}

export interface RankingItem { id: string; label: string; value: number }
export interface RankingListProps extends DataStateProps { title: string; items: readonly RankingItem[]; unit?: string }
export function RankingList({ title, items, unit = '', state = 'ready', error, onRetry }: RankingListProps) {
  const invalid = items.some(item => !finite(item.value) || item.value < 0);
  const displayState = state === 'ready' ? invalid ? 'error' : items.length ? 'ready' : 'empty' : state;
  const sorted = [...items].sort((a, b) => b.value - a.value);
  const max = sorted[0]?.value ?? 0;
  return <GlassPanel title={title} extra={unit ? <small>单位：{unit}</small> : null} className="td-ranking">
    {displayState !== 'ready' ? <DataState state={displayState} error={invalid ? '排行需要有效的非负数值。' : error} onRetry={onRetry} /> : <ol className="td-ranking-list">
      {sorted.map(item => <li key={item.id}><div className="td-ranking-label"><span>{item.label}</span><strong>{format(item.value)}</strong></div><div className="td-track" aria-hidden="true"><span style={{ width: `${max > 0 ? item.value / max * 100 : 0}%` }} /></div></li>)}
    </ol>}
  </GlassPanel>;
}

export interface ProgressGaugeProps extends DataStateProps { title: string; value: number | null; total: number; unit?: string; description?: string }
export function ProgressGauge({ title, value, total, unit = '项', description, state = 'ready', error, onRetry }: ProgressGaugeProps) {
  const invalid = value !== null && (!finite(value) || value < 0 || !finite(total) || total <= 0 || !Number.isFinite(value / total * 100));
  const displayState = state === 'ready' ? invalid ? 'error' : value === null ? 'empty' : 'ready' : state;
  const percent = !invalid && value !== null ? value / total * 100 : 0;
  const clamped = Math.max(0, Math.min(100, percent));
  const circumference = 2 * Math.PI * 46;
  return <GlassPanel title={title} className="td-progress">
    {displayState !== 'ready' ? <DataState state={displayState} error={invalid ? '进度需要非负数值和大于零的总量。' : error} onRetry={onRetry} /> : <div className="td-progress-meta">
      <div className="td-gauge" role="progressbar" aria-label={title} aria-valuemin={0} aria-valuemax={100} aria-valuenow={clamped} aria-valuetext={`${format(percent)}%，${format(value!)} / ${format(total)} ${unit}`}>
        <svg viewBox="0 0 120 120" aria-hidden="true"><circle className="td-gauge-track" cx="60" cy="60" r="46" /><circle className="td-gauge-fill" cx="60" cy="60" r="46" strokeDasharray={`${clamped / 100 * circumference} ${circumference}`} /></svg><span className="td-gauge-value">{format(percent)}<small>%</small></span>
      </div>
      <div><strong>{format(value!)} / {format(total)} {unit}</strong>{description ? <p>{description}</p> : null}{percent > 100 ? <p>已超过目标值</p> : null}</div>
    </div>}
  </GlassPanel>;
}

export type DashboardStatus = 'success' | 'warning' | 'error' | 'info' | 'offline';
const statusLabels: Record<DashboardStatus, { icon: string; label: string }> = {
  success: { icon: '✓', label: '正常' }, warning: { icon: '!', label: '注意' }, error: { icon: '×', label: '异常' }, info: { icon: 'i', label: '提示' }, offline: { icon: '−', label: '离线' },
};
export function StatusBadge({ status, children }: { status: DashboardStatus; children?: ReactNode }) {
  const entry = statusLabels[status];
  return <span className="td-badge" data-status={status}><span aria-hidden="true">{entry.icon}</span><span>{children ?? entry.label}</span></span>;
}

export function DashboardText({ title, children, extra }: { title: string; children: ReactNode; extra?: ReactNode }) {
  return <GlassPanel title={title} extra={extra} className="td-text-card">{children}</GlassPanel>;
}

export function SegmentedControl<T extends string>({ label, value, options, onChange, disabled = false }: { label: string; value: T; options: readonly { value: T; label: string }[]; onChange: (value: T) => void; disabled?: boolean }) {
  const selected = options.findIndex(option => option.value === value);
  const [phase, setPhase] = useState<'idle' | 'stretching' | 'flash'>('idle');
  useEffect(() => {
    if (phase === 'stretching') {
      const timer = window.setTimeout(() => setPhase('flash'), 150);
      return () => window.clearTimeout(timer);
    }
    if (phase === 'flash') {
      const timer = window.setTimeout(() => setPhase('idle'), 540);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [phase]);
  return <div className={`td-segmented ${phase === 'stretching' ? 'is-stretching' : ''} ${phase === 'flash' ? 'caustic-flash' : ''}`} role="group" aria-label={label} data-selected={selected >= 0} style={{ '--td-options': Math.max(1, options.length), '--td-selected': Math.max(0, selected) } as CSSProperties}>
    {options.map(option => <button type="button" key={option.value} aria-pressed={option.value === value} disabled={disabled} onClick={() => { if (option.value !== value) setPhase('stretching'); onChange(option.value); }}>{option.label}</button>)}
  </div>;
}
