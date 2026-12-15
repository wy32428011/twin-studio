import { useLayoutEffect, useRef, useState } from 'react';
import { Button, Table } from 'antd';
import { TableOutlined, LineChartOutlined } from '@ant-design/icons';
import type { ChartPoint } from '../types';

export interface TrendChartProps {
  points: ChartPoint[];
  primaryLabel: string;
  secondaryLabel?: string;
  unit?: string;
  height?: number;
  title?: string;
}
export function TrendChart({ points, primaryLabel, secondaryLabel, unit = '', height = 220, title }: TrendChartProps) {
  const [table, setTable] = useState(false);
  const [active, setActive] = useState<number | null>(null);
  const [texture, setTexture] = useState(false);
  const plotRef = useRef<HTMLDivElement>(null);
  const [svgWidth, setSvgWidth] = useState(720);
  useLayoutEffect(() => {
    const plot = plotRef.current;
    if (!plot) return;
    const update = () => setSvgWidth(Math.max(240, Math.round(plot.getBoundingClientRect().width)));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(plot);
    return () => observer.disconnect();
  }, [table]);
  const hasSecond = Boolean(secondaryLabel) && points.some(point => point.secondary !== undefined);
  const max = Math.max(1, ...points.flatMap(point => [point.primary, point.secondary ?? 0]));
  const ceiling = Math.ceil(max / (max > 1000 ? 500 : max > 100 ? 50 : max > 10 ? 10 : 1)) * (max > 1000 ? 500 : max > 100 ? 50 : max > 10 ? 10 : 1);
  const width = svgWidth; const left = 52; const right = 90; const top = 24; const bottom = 37;
  const plotWidth = width - left - right; const plotHeight = height - top - bottom;
  const tickIndices = new Set([0, points.length - 1]);
  const tickIntervals = Math.max(1, Math.floor(plotWidth / 100));
  for (let i = 1; i < tickIntervals; i++) tickIndices.add(Math.round(i * (points.length - 1) / tickIntervals));
  const x = (i: number) => left + i * plotWidth / Math.max(1, points.length - 1);
  const y = (value: number) => top + plotHeight * (1 - value / ceiling);
  const path = (key: 'primary' | 'secondary') => points.map((point, i) => `${i ? 'L' : 'M'}${x(i)},${y(Number(point[key] ?? 0))}`).join(' ');
  const valueLabel = (value: number) => value >= 1000 ? `${(value / 1000).toFixed(value % 1000 ? 1 : 0)}k` : Number(value.toFixed(1)).toString();
  const last = points.at(-1);
  const separate = !hasSecond || (last ? Math.abs(y(last.primary) - y(last.secondary ?? 0)) > 20 : true);
  return <div className="ui-trend">
    <div className="ui-chart-tools">{title ? <strong>{title}</strong> : <span className="muted">{unit ? `单位：${unit}` : '演示趋势'}</span>}<div><Button type="text" size="small" onClick={() => setTexture(!texture)} aria-pressed={texture}>线型辅助</Button><Button type="text" size="small" icon={table ? <LineChartOutlined /> : <TableOutlined />} onClick={() => setTable(!table)}>{table ? '图表' : '数据表'}</Button></div></div>
    {hasSecond ? <div className="ui-chart-legend"><span><i style={{ background: 'var(--series-1)' }} />{primaryLabel}</span><span><i style={{ background: 'var(--series-2)' }} />{secondaryLabel}</span></div> : null}
    {table ? <Table size="small" pagination={{ pageSize: 6, size: 'small' }} rowKey="index" dataSource={points.map((point, index) => ({ ...point, index }))} columns={[{ title: '时间', dataIndex: 'label' }, { title: `${primaryLabel}${unit ? `（${unit}）` : ''}`, dataIndex: 'primary' }, ...(hasSecond ? [{ title: `${secondaryLabel}${unit ? `（${unit}）` : ''}`, dataIndex: 'secondary' }] : [])]} /> : <div className="ui-chart-plot" ref={plotRef}>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${primaryLabel}${hasSecond ? `和${secondaryLabel}` : ''}随时间变化的演示趋势，可用左右方向键查看数值`} tabIndex={0} onKeyDown={event => { if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') { event.preventDefault(); setActive(index => Math.max(0, Math.min(points.length - 1, (index ?? 0) + (event.key === 'ArrowRight' ? 1 : -1)))); } }} onBlur={() => setActive(null)} onPointerMove={event => { const rect = event.currentTarget.getBoundingClientRect(); const value = (event.clientX - rect.left) / rect.width * width; setActive(Math.max(0, Math.min(points.length - 1, Math.round((value - left) / plotWidth * (points.length - 1))))); }} onPointerLeave={() => setActive(null)}>
        {[0, 1, 2, 3, 4].map(i => { const value = ceiling * i / 4; return <g key={i}><line x1={left} x2={width - right} y1={y(value)} y2={y(value)} stroke="var(--chart-grid)" strokeWidth="1" /><text x={left - 10} y={y(value) + 4} textAnchor="end" className="ui-chart-axis">{valueLabel(value)}</text></g>; })}
        {points.filter((_, i) => tickIndices.has(i)).map(point => { const i = points.indexOf(point); return <text key={i} x={x(i)} y={height - 10} textAnchor="middle" className="ui-chart-axis">{point.label}</text>; })}
        {points.length ? <><path d={`${path('primary')}L${x(points.length - 1)},${top + plotHeight}L${left},${top + plotHeight}Z`} fill="var(--series-1)" opacity=".065" /><path d={path('primary')} fill="none" stroke="var(--series-1)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" className="ui-series-primary" />{hasSecond ? <path d={path('secondary')} fill="none" stroke="var(--series-2)" strokeWidth="2" strokeDasharray={texture ? '6 4' : undefined} strokeLinejoin="round" strokeLinecap="round" className="ui-series-secondary" /> : null}</> : null}
        {last ? <><circle cx={x(points.length - 1)} cy={y(last.primary)} r="4" fill="var(--series-1)" stroke="var(--surface)" strokeWidth="2" /><text x={x(points.length - 1) + 10} y={y(last.primary) + 4} className="ui-chart-value">{valueLabel(last.primary)}{unit && unit !== '条/秒' ? unit : ''}</text>{hasSecond ? <circle cx={x(points.length - 1)} cy={y(last.secondary ?? 0)} r="4" fill="var(--series-2)" stroke="var(--surface)" strokeWidth="2" /> : null}{hasSecond && separate ? <text x={x(points.length - 1) + 10} y={y(last.secondary ?? 0) + 4} className="ui-chart-value">{valueLabel(last.secondary ?? 0)}</text> : null}</> : null}
        {active !== null && points[active] ? <g><line x1={x(active)} x2={x(active)} y1={top} y2={top + plotHeight} stroke="var(--muted)" strokeWidth="1" /><circle cx={x(active)} cy={y(points[active].primary)} r="4" fill="var(--series-1)" stroke="var(--surface)" strokeWidth="2" />{hasSecond ? <circle cx={x(active)} cy={y(points[active].secondary ?? 0)} r="4" fill="var(--series-2)" stroke="var(--surface)" strokeWidth="2" /> : null}</g> : null}
      </svg>
      {active !== null && points[active] ? <div className="ui-chart-tooltip" role="status"><span>{points[active].label} · 演示数据</span><div><i style={{ background: 'var(--series-1)' }} /><b>{points[active].primary.toLocaleString()} {unit}</b><span>{primaryLabel}</span></div>{hasSecond ? <div><i style={{ background: 'var(--series-2)' }} /><b>{points[active].secondary?.toLocaleString()} {unit}</b><span>{secondaryLabel}</span></div> : null}</div> : null}
    </div>}
  </div>;
}
