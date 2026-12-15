import { useEffect, useId, useRef, useState, type PointerEvent } from 'react';
import { ApiOutlined, ApartmentOutlined, DatabaseOutlined, DeleteOutlined, ExportOutlined, FilterOutlined, SwapOutlined } from '@ant-design/icons';
import type { Flow, FlowNode, FlowEdge } from '../../types';
import './flow-canvas.css';

type FlowCanvasProps = {
  flow: Flow;
  readonly: boolean;
  selectedNodeId: string | null;
  onSelect: (id: string) => void;
  onMove: (id: string, x: number, y: number) => void;
  onDeleteEdge: (id: string) => void;
  onConnect: (sourceId: string, targetId: string) => void;
};
type Point = { x: number; y: number };
type Drag = Point & { id: string; flowId: string; pointerId: number; ox: number; oy: number; startX: number; startY: number; moved: boolean; element: HTMLButtonElement };
const WIDTH = 180, HEIGHT = 90;
const kinds = {
  source: { label: '数据源', Icon: ApiOutlined },
  map: { label: '字段映射', Icon: SwapOutlined },
  filter: { label: '数据过滤', Icon: FilterOutlined },
  dataset: { label: '数据集', Icon: DatabaseOutlined },
  output: { label: '数据输出', Icon: ExportOutlined },
};

function edgePath(source: FlowNode, target: FlowNode) {
  const a = { x: source.x + WIDTH, y: source.y + HEIGHT / 2 };
  const b = { x: target.x, y: target.y + HEIGHT / 2 };
  const mid = (a.x + b.x) / 2, bottom = Math.max(source.y, target.y) + HEIGHT + 32;
  // 回向连线绕过两端节点，拐角半径随相邻线段缩短，避免短线段反折。
  const route = b.x > a.x
    ? [a, { x: mid, y: a.y }, { x: mid, y: b.y }, b]
    : [a, { x: a.x + 24, y: a.y }, { x: a.x + 24, y: bottom }, { x: b.x - 24, y: bottom }, { x: b.x - 24, y: b.y }, b];
  const points = route.filter((p, i) => !i || p.x !== route[i - 1].x || p.y !== route[i - 1].y);
  let path = `M ${a.x} ${a.y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i - 1], q = points[i], r = points[i + 1];
    const before = Math.hypot(q.x - p.x, q.y - p.y), after = Math.hypot(r.x - q.x, r.y - q.y);
    const radius = Math.min(10, before / 2, after / 2);
    path += ` L ${q.x + (p.x - q.x) * radius / before} ${q.y + (p.y - q.y) * radius / before}`;
    path += ` Q ${q.x} ${q.y} ${q.x + (r.x - q.x) * radius / after} ${q.y + (r.y - q.y) * radius / after}`;
  }
  return `${path} L ${b.x} ${b.y}`;
}

export function FlowCanvas(props: FlowCanvasProps) {
  const { flow, readonly, selectedNodeId, onSelect, onMove, onDeleteEdge, onConnect } = props;
  // 仅保存临时交互状态；流程数据始终由调用方通过回调更新。
  const [preview, setPreview] = useState<(Point & { id: string; flowId: string }) | null>(null);
  const [sourceId, setSourceId] = useState<string | null>(null);
  const [edgeId, setEdgeId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const stage = useRef<HTMLDivElement>(null), drag = useRef<Drag | null>(null);
  const uid = useId(), helpId = `${uid}-help`, arrowId = `${uid}-arrow`;
  useEffect(() => {
    setPreview(null); setSourceId(null); setEdgeId(null); setNotice('');
    return () => {
      const current = drag.current;
      drag.current = null;
      if (current?.element.hasPointerCapture(current.pointerId)) current.element.releasePointerCapture(current.pointerId);
    };
  }, [flow.id, readonly]);
  const nodes = flow.nodes.map(node => !readonly && preview?.flowId === flow.id && preview.id === node.id ? { ...node, x: preview.x, y: preview.y } : node);
  const byId = new Map(nodes.map(node => [node.id, node]));
  const source = !readonly && sourceId ? byId.get(sourceId) : undefined;
  const links = flow.edges.flatMap(edge => {
    const from = byId.get(edge.source), to = byId.get(edge.target);
    return from && to ? [{ edge, from, to, path: edgePath(from, to) }] : [];
  });
  const selectedEdge = links.find(link => link.edge.id === edgeId);
  const width = Math.max(760, ...nodes.map(node => node.x + WIDTH + 96));
  const height = Math.max(400, ...nodes.map(node => node.y + HEIGHT + 96));

  function cancelDrag() {
    const current = drag.current;
    drag.current = null; setPreview(null);
    if (current?.element.hasPointerCapture(current.pointerId)) current.element.releasePointerCapture(current.pointerId);
  }
  function startDrag(event: PointerEvent<HTMLButtonElement>, node: FlowNode) {
    if (readonly || event.button !== 0 || !event.isPrimary || drag.current || !stage.current) return;
    const rect = stage.current.getBoundingClientRect();
    drag.current = { id: node.id, flowId: flow.id, pointerId: event.pointerId, ox: event.clientX - rect.left - node.x, oy: event.clientY - rect.top - node.y, startX: node.x, startY: node.y, x: node.x, y: node.y, moved: false, element: event.currentTarget };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.focus({ preventScroll: true });
  }
  function moveDrag(event: PointerEvent<HTMLButtonElement>) {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId || readonly || current.flowId !== flow.id || !stage.current) return;
    const rect = stage.current.getBoundingClientRect();
    const x = Math.max(0, Math.round(event.clientX - rect.left - current.ox));
    const y = Math.max(0, Math.round(event.clientY - rect.top - current.oy));
    if (!current.moved && Math.hypot(x - current.startX, y - current.startY) < 3) return;
    current.x = x; current.y = y; current.moved = true;
    setPreview({ id: current.id, flowId: flow.id, x, y });
  }
  function endDrag(event: PointerEvent<HTMLButtonElement>, commit: boolean) {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    if (commit) moveDrag(event);
    cancelDrag();
    if (commit && !readonly && current.flowId === flow.id && byId.has(current.id) && current.moved && (current.x !== current.startX || current.y !== current.startY)) onMove(current.id, current.x, current.y);
  }
  function connect(targetId: string) {
    if (readonly || !source || !byId.has(targetId)) return;
    if (source.id === targetId) { setNotice('不能连接自身，请选择其他节点的入端口。'); return; }
    if (flow.edges.some(edge => edge.source === source.id && edge.target === targetId)) { setNotice('该连线已存在，请选择其他节点。'); return; }
    setSourceId(null); setNotice('已提交连线请求。'); onConnect(source.id, targetId);
  }
  function deleteEdge(edge: FlowEdge) {
    if (readonly || !flow.edges.some(item => item.id === edge.id)) return;
    setEdgeId(null); setNotice('已提交删除请求。'); onDeleteEdge(edge.id);
  }

  return <section className={`flow-canvas${readonly ? ' flow-canvas--readonly' : ''}`} aria-label="流程画布" onKeyDown={event => {
    if (event.key === 'Escape' && (sourceId || edgeId || drag.current)) {
      event.preventDefault(); event.stopPropagation(); cancelDrag(); setSourceId(null); setEdgeId(null); setNotice('已取消当前操作。');
    }
  }}>
    <header className="flow-canvas__toolbar">
      <strong>{flow.name || '流程画布'}</strong><span>{nodes.length} 个节点 · {flow.edges.length} 条连线</span>
      {readonly && <span className="flow-canvas__readonly">只读模式</span>}
      {selectedEdge && <div className="flow-canvas__selection">
        <span title={`${selectedEdge.from.label} → ${selectedEdge.to.label}`}>{selectedEdge.from.label} → {selectedEdge.to.label}</span>
        {!readonly && <button type="button" className="flow-canvas__delete" onClick={() => deleteEdge(selectedEdge.edge)} aria-label={`删除 ${selectedEdge.from.label} 到 ${selectedEdge.to.label} 的连线`}><DeleteOutlined aria-hidden />删除连线</button>}
      </div>}
    </header>
    <p id={helpId} className="flow-canvas__help">{readonly ? '只读查看：可滚动画布，点击或用 Tab、Enter / 空格选择节点与连线。' : '拖动节点调整位置；先点右侧出端口，再点目标左侧入端口。Tab 切换焦点，Enter / 空格选择；聚焦连线后按 Delete / Backspace 删除，Escape 取消。'}</p>
    <div className="flow-canvas__viewport" role="region" aria-label="可水平滚动的流程工作区" aria-describedby={helpId} tabIndex={0}>
      <div className="flow-canvas__stage" ref={stage} style={{ width: nodes.length ? width : '100%', height }}>
        {!nodes.length && <div className="flow-canvas__empty"><ApartmentOutlined aria-hidden /><strong>还没有流程节点</strong><span>{readonly ? '此流程尚未配置节点。' : '添加节点后，即可在这里拖动和连接流程。'}</span></div>}
        <svg className="flow-canvas__edges" width="100%" height="100%" aria-label="流程连线">
          <defs><marker id={arrowId} viewBox="0 0 10 10" refX="12" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path className="flow-canvas__arrow" d="M 1 1 L 9 5 L 1 9 Z" /></marker></defs>
          {links.map(({ edge, from, to, path }) => <g key={edge.id} className={`flow-canvas__edge${edgeId === edge.id ? ' is-selected' : ''}`} role="button" tabIndex={0} aria-label={`${from.label} 到 ${to.label} 的连线${readonly ? '，只读' : '，可按 Delete 删除'}`} aria-pressed={edgeId === edge.id}
            onFocus={() => { setEdgeId(edge.id); setSourceId(null); setNotice(''); }}
            onClick={() => { setEdgeId(edge.id); setSourceId(null); setNotice(''); }}
            onKeyDown={event => {
              if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setEdgeId(edge.id); }
              if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); event.stopPropagation(); deleteEdge(edge); }
            }}>
            <title>{from.label} → {to.label}</title>
            <path className="flow-canvas__edge-hit" d={path} />
            <path className="flow-canvas__edge-line" d={path} markerEnd={`url(#${arrowId})`} />
          </g>)}
        </svg>
        {nodes.map(node => {
          const { Icon, label } = kinds[node.type];
          return <div key={node.id} className={`flow-canvas__node${selectedNodeId === node.id ? ' is-selected' : ''}${source?.id === node.id ? ' is-connecting' : ''}${preview?.id === node.id ? ' is-dragging' : ''}`} style={{ left: node.x, top: node.y }}>
            <button type="button" className="flow-canvas__node-body" aria-label={`${label}：${node.label}`} aria-pressed={selectedNodeId === node.id} title={node.label}
              onClick={() => { setEdgeId(null); onSelect(node.id); }}
              onPointerDown={event => startDrag(event, node)} onPointerMove={moveDrag} onPointerUp={event => endDrag(event, true)} onPointerCancel={event => endDrag(event, false)} onLostPointerCapture={event => endDrag(event, false)}>
              <span className="flow-canvas__kind"><Icon aria-hidden />{label}</span><strong className="flow-canvas__node-label">{node.label}</strong>
            </button>
            <button type="button" className="flow-canvas__port flow-canvas__port--in" disabled={readonly || !source} aria-label={`${node.label} 入端口`} title={readonly ? '只读入端口' : source ? '连接到此入端口' : '请先选择出端口'} onClick={() => connect(node.id)} />
            <button type="button" className={`flow-canvas__port flow-canvas__port--out${source?.id === node.id ? ' is-active' : ''}`} disabled={readonly} aria-label={`${node.label} 出端口`} aria-pressed={source?.id === node.id} title={readonly ? '只读出端口' : '从此出端口开始连线'} onClick={() => { setSourceId(source?.id === node.id ? null : node.id); setEdgeId(null); setNotice(''); }} />
          </div>;
        })}
      </div>
    </div>
    <div className="flow-canvas__status" role="status" aria-live="polite">{notice || (source ? `正在从“${source.label}”连线：请选择目标入端口，按 Escape 取消。` : readonly ? '仅查看，不会修改流程。' : '节点右侧为出端口，左侧为入端口；不允许自身连线或重复连线。')}</div>
  </section>;
}
