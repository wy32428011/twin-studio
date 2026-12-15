import type { ReactNode } from 'react';
import { Button } from 'antd';
import { CheckCircleOutlined, ClockCircleOutlined, ExclamationCircleOutlined, InboxOutlined, InfoCircleOutlined } from '@ant-design/icons';
import type { Asset, Tone } from '../types';

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return <header className="ui-page-header"><div><h1>{title}</h1>{description ? <p>{description}</p> : null}</div>{actions ? <div className="ui-page-actions">{actions}</div> : null}</header>;
}
export function Panel({ title, extra, children, className = '', bodyClassName = '' }: { title?: ReactNode; extra?: ReactNode; children: ReactNode; className?: string; bodyClassName?: string }) {
  return <section className={`ui-panel ${className}`}>{title || extra ? <div className="ui-panel-heading"><h2>{title}</h2>{extra}</div> : null}<div className={`ui-panel-body ${bodyClassName}`}>{children}</div></section>;
}
export function EmptyState({ title = '暂时没有内容', description, action }: { title?: string; description?: string; action?: ReactNode }) {
  return <div className="ui-empty"><InboxOutlined /><h3>{title}</h3>{description ? <p>{description}</p> : null}{action}</div>;
}
const labels: Record<string, string> = { active: '进行中', draft: '草稿', archived: '已归档', online: '在线', offline: '离线', warning: '预警', critical: '严重', checked: '已校验', enabled: '已启用', disabled: '已停用', published: '已发布', withdrawn: '已撤回', ready: '可查看', empty: '无结果', success: '成功', failed: '失败', open: '待处理', acknowledged: '处理中', resolved: '已解决', invited: '待加入', simulated: '演示来源', gap: '采集缺口' };
export function StatusBadge({ status, label, tone }: { status?: string; label?: string; tone?: Tone }) {
  const resolvedTone = tone || (['active', 'online', 'checked', 'enabled', 'published', 'ready', 'success', 'resolved'].includes(status || '') ? 'success' : ['warning', 'acknowledged', 'invited', 'gap'].includes(status || '') ? 'warning' : ['critical', 'failed', 'open'].includes(status || '') ? 'danger' : ['simulated'].includes(status || '') ? 'info' : 'neutral');
  const Icon = resolvedTone === 'success' ? CheckCircleOutlined : resolvedTone === 'danger' || resolvedTone === 'warning' ? ExclamationCircleOutlined : resolvedTone === 'info' ? InfoCircleOutlined : ClockCircleOutlined;
  return <span className={`ui-status ui-status-${resolvedTone}`}><Icon />{label || labels[status || ''] || status || '未配置'}</span>;
}
export function DemoHint({ children = '此页面使用演示数据，操作不会连接或修改真实设备。' }: { children?: ReactNode }) {
  return <div className="ui-demo-hint"><InfoCircleOutlined /><span>{children}</span></div>;
}
export function AssetGlyph({ asset, size = 160 }: { asset: Pick<Asset, 'shape' | 'color' | 'name'>; size?: number }) {
  const color = asset.color;
  return <svg width={size} viewBox="0 0 180 120" className="ui-asset-glyph" aria-label={`${asset.name}示意图`} role="img">
    <ellipse cx="90" cy="101" rx="65" ry="10" fill="currentColor" opacity=".07" />
    {asset.shape === 'tank' ? <g><path d="M58 31L116 31V87Q87 107 58 87Z" fill={color}/><ellipse cx="87" cy="31" rx="29" ry="13" fill={color} stroke="white" strokeOpacity=".55"/><path d="M64 87V101M110 87V101" stroke={color} strokeWidth="7"/><path d="M70 40V80" stroke="white" strokeOpacity=".28" strokeWidth="5"/><path d="M118 72H142V94" fill="none" stroke={color} strokeWidth="8"/><path d="M84 17V9H103" fill="none" stroke={color} strokeWidth="6"/></g> : asset.shape === 'pump' ? <g><path d="M32 89L124 89L147 100H51Z" fill={color} opacity=".75"/><rect x="53" y="44" width="60" height="40" rx="16" fill={color}/><ellipse cx="55" cy="64" rx="16" ry="20" fill={color} stroke="white" strokeOpacity=".7"/><path d="M45 64H24V44" fill="none" stroke={color} strokeWidth="14"/><path d="M102 49V28H128" fill="none" stroke={color} strokeWidth="11"/><rect x="116" y="48" width="25" height="34" rx="5" fill={color} opacity=".65"/><path d="M72 49V79M82 48V80M92 49V79" stroke="white" strokeOpacity=".3" strokeWidth="3"/><path d="M62 82V92M125 82V92" stroke={color} strokeWidth="7"/></g> : asset.shape === 'conveyor' ? <g><path d="M26 57L124 30L155 49L56 78Z" fill={color}/><path d="M27 66L56 87L155 58V49L56 78L26 57Z" fill={color} opacity=".65"/>{Array.from({length:6},(_,i)=><path key={i} d={`M${39+i*15} ${54-i*4.1}l29 18`} stroke="white" strokeOpacity=".45" strokeWidth="4"/>)}<path d="M41 77V102M71 82V107M136 58V86" stroke={color} strokeWidth="6"/></g> : asset.shape === 'robot' ? <g><path d="M48 94L83 85L116 100L80 112Z" fill={color}/><path d="M80 92V66L109 47L90 23L57 45" fill="none" stroke={color} strokeWidth="19" strokeLinejoin="round"/><circle cx="80" cy="66" r="11" fill={color} stroke="white" strokeOpacity=".5"/><circle cx="109" cy="47" r="9" fill={color} stroke="white" strokeOpacity=".5"/><path d="M56 44L43 55M57 44L59 61" stroke={color} strokeWidth="6" strokeLinecap="round"/></g> : <g><path d="M46 34L103 18L139 40L83 57Z" fill={color} opacity=".7"/><path d="M46 34L83 57V104L46 82Z" fill={color}/><path d="M83 57L139 40V88L83 104Z" fill={color} opacity=".85"/><path d="M94 64L128 54V83L94 93Z" fill="white" opacity=".28"/><path d="M53 47L73 59M53 59L73 71M53 71L73 83" stroke="white" strokeOpacity=".35" strokeWidth="3"/></g>}
  </svg>;
}
export function InlineAction({ children, onClick, disabled }: { children: ReactNode; onClick: () => void; disabled?: boolean }) {
  return <Button type="link" size="small" onClick={onClick} disabled={disabled}>{children}</Button>;
}
