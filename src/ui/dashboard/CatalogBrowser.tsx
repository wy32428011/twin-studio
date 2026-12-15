import { useMemo, useState, type ReactNode } from 'react';
import { DASHBOARD_CATALOG } from './catalog';
import './catalog-browser.css';

export interface CatalogPreview {
  render: () => ReactNode;
  note?: string;
}

/** 实际演示由组件注册表提供，避免把未实现的组件标为可用。 */
export function CatalogBrowser({ previews }: { previews: Readonly<Record<number, CatalogPreview>> }) {
  const [group, setGroup] = useState('全部');
  const [query, setQuery] = useState('');
  const groups = useMemo(() => ['全部', ...new Set(DASHBOARD_CATALOG.map(item => item.group))], []);
  const items = DASHBOARD_CATALOG.filter(item => (group === '全部' || item.group === group) && `${item.id} ${item.name} ${item.group}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  return <section className="td-catalog" aria-label="大屏组件目录">
    <header className="td-catalog-heading"><div><h2>组件目录</h2><p>所有示例使用演示数据；依赖场景或外部服务的组件需由调用方提供连接。</p></div><label>搜索组件 <input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="输入名称或编号" /></label></header>
    <nav className="td-catalog-tabs" aria-label="组件分类">{groups.map(item => <button type="button" key={item} aria-pressed={group === item} onClick={() => setGroup(item)}>{item}</button>)}</nav>
    <p className="td-catalog-count" role="status">显示 {items.length} 个组件</p>
    {items.length ? <div className="td-catalog-grid">{items.map(item => {
      const preview = previews[item.id];
      return <article className="td-catalog-item" key={item.id}>
        <header><h3><span>{String(item.id).padStart(2, '0')}</span> {item.name}</h3>{item.dependency ? <small>需要：{item.dependency}</small> : null}</header>
        {preview ? <><div className="td-catalog-example">{preview.render()}</div>{preview.note ? <p>{preview.note}</p> : null}</> : <p role="status">该组件暂未接入当前组件目录。</p>}
      </article>;
    })}</div> : <p className="td-catalog-empty">没有匹配的组件，请更换关键词。</p>}
  </section>;
}
