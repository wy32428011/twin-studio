import { useId, useRef, useState, type DragEvent } from 'react';
import { HolderOutlined } from '@ant-design/icons';
import { App, Button, Input, Popconfirm } from 'antd';
import { MAX_REGION_VIEW_NAME_LENGTH, MAX_REGION_VIEWS } from '@shared/schema';
import type { Id, SceneDocument, SceneRegionView } from '@shared/types';
import { getRuntime } from './runtimeRef';
import { editScene } from './sceneOps';
import { applyRegionViewEdit, regionCamera, regionNameError, type RegionViewEdit } from './RegionViews.operations';
import './RegionViews.css';

interface NameFormProps {
  views: SceneRegionView[];
  current?: SceneRegionView;
  disabled: boolean;
  submit(name: string): Promise<boolean>;
}

function NameForm({ views, current, disabled, submit }: NameFormProps) {
  const inputId = useId();
  const [value, setValue] = useState(current?.name ?? '');
  const error = regionNameError(views, value, current?.id);
  const showError = Boolean(error && value);
  return <form className="region-name-form" onSubmit={(event) => {
    event.preventDefault();
    if (disabled || error || value.trim() === current?.name) return;
    void submit(value).then((saved) => { if (saved && !current) setValue(''); });
  }}>
    <label htmlFor={inputId}>{current ? '区域名称' : '新区域名称'}</label>
    <div className="region-name-entry">
      <Input id={inputId} value={value} onChange={(event) => setValue(event.target.value)} maxLength={MAX_REGION_VIEW_NAME_LENGTH}
        disabled={disabled} status={showError ? 'error' : undefined} aria-invalid={showError} aria-describedby={showError ? `${inputId}-error` : undefined} />
      <Button htmlType="submit" disabled={disabled || Boolean(error) || value.trim() === current?.name}>{current ? '重命名' : '保存为区域视角'}</Button>
    </div>
    {showError && <span id={`${inputId}-error`} className="region-name-error" role="status">{error}</span>}
  </form>;
}

interface RegionViewsProps {
  scene: SceneDocument;
  selectedId: Id | null;
  onSelect(id: Id): void;
  onLocated(): void;
  readOnly: boolean;
  busy: boolean;
}

export function RegionViews({ scene, selectedId, onSelect, onLocated, readOnly, busy }: RegionViewsProps) {
  const { message } = App.useApp();
  const views = scene.regionViews;
  const selected = views.find((view) => view.id === selectedId) ?? views[0];
  const index = selected ? views.indexOf(selected) : -1;
  const dragId = useRef<Id | null>(null);
  const submitting = useRef(false);
  const [drop, setDrop] = useState<{ id: Id; side: 'before' | 'after' } | null>(null);
  const writeDisabled = readOnly || busy;

  function runtime() {
    const instance = getRuntime();
    if (!instance || instance.getLoadedSceneId() !== scene.sceneId) throw new Error('当前场景尚未加载完成。');
    return instance;
  }

  async function save(makeEdit: () => RegionViewEdit): Promise<boolean> {
    if (writeDisabled || submitting.current) return false;
    submitting.current = true;
    try {
      const edit = makeEdit();
      await editScene((draft) => applyRegionViewEdit(draft.regionViews, edit));
      if (edit.kind !== 'delete') onSelect(edit.id);
      else if (views.length > 1) onSelect(views[index + 1]?.id ?? views[index - 1].id);
      return true;
    } catch (error) {
      void message.error(error instanceof Error ? error.message : '区域视角修改失败。');
      return false;
    } finally { submitting.current = false; }
  }

  function locate(view: SceneRegionView) {
    if (busy) return;
    try {
      runtime().restoreRegionCamera(view.camera);
      onLocated();
    } catch (error) { void message.error(error instanceof Error ? error.message : '区域视角定位失败。'); }
  }

  function place(event: DragEvent<HTMLLIElement>, targetId: Id, commit: boolean) {
    const id = dragId.current;
    if (writeDisabled || !id) return;
    if (targetId === id) { setDrop(null); return; }
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const rect = event.currentTarget.getBoundingClientRect();
    const side = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
    if (commit) {
      dragId.current = null;
      setDrop(null);
      void save(() => ({ kind: 'move', id, targetId, side }));
    } else {
      setDrop((previous) => previous?.id === targetId && previous.side === side ? previous : { id: targetId, side });
    }
  }

  return <div className="region-views">
    <section>
      <h3>已保存的区域 <span className="region-count">{views.length} / {MAX_REGION_VIEWS}</span></h3>
      {views.length ? <ol className="region-list" aria-label="区域视角顺序" onDragLeave={(event) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDrop(null);
      }}>
        {views.map((view, order) => <li key={view.id} className={drop?.id === view.id ? `region-drop-${drop.side}` : undefined}
          onDragOver={(event) => place(event, view.id, false)} onDrop={(event) => place(event, view.id, true)}>
          <span className="region-grip" aria-hidden="true" title="拖动调整顺序" draggable={!writeDisabled && views.length > 1}
            onDragStart={(event) => { dragId.current = view.id; event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('application/x-twin-region-view', view.id); }}
            onDragEnd={() => { dragId.current = null; setDrop(null); }}><HolderOutlined /></span>
          <button type="button" className="region-choice" aria-pressed={view.id === selected?.id} onClick={() => onSelect(view.id)}>
            <span aria-hidden="true">{order + 1}.</span> {view.name}
          </button>
        </li>)}
      </ol> : <p className="dialog-hint">当前场景还没有区域视角。</p>}
      <NameForm views={views} disabled={writeDisabled || views.length >= MAX_REGION_VIEWS} submit={(name) => save(() => ({ kind: 'add', id: crypto.randomUUID(), name, camera: regionCamera(runtime().captureCamera()) }))} />
    </section>
    {selected && <section className="region-detail" aria-label="所选区域">
      <h3>{selected.name}</h3>
      <p className="dialog-hint">{selected.camera.projection === 'perspective' ? '透视' : '正交'}投影 · 缩放 {Number(selected.camera.zoom.toPrecision(4))} 倍</p>
      <div className="button-row">
        <Button type="primary" disabled={busy} onClick={() => locate(selected)}>定位</Button>
        <Button disabled={writeDisabled} onClick={() => void save(() => ({ kind: 'update', id: selected.id, camera: regionCamera(runtime().captureCamera()) }))}>更新为当前视角</Button>
      </div>
      <NameForm key={`${selected.id}:${selected.name}`} views={views} current={selected} disabled={writeDisabled} submit={(name) => save(() => ({ kind: 'rename', id: selected.id, name }))} />
      <div className="button-row">
        <Button disabled={writeDisabled || index === 0} onClick={() => void save(() => ({ kind: 'move', id: selected.id, targetId: views[index - 1].id, side: 'before' }))}>上移</Button>
        <Button disabled={writeDisabled || index === views.length - 1} onClick={() => void save(() => ({ kind: 'move', id: selected.id, targetId: views[index + 1].id, side: 'after' }))}>下移</Button>
        <Popconfirm title={`删除区域视角“${selected.name}”？`} okText="删除" cancelText="取消" disabled={writeDisabled} onConfirm={() => save(() => ({ kind: 'delete', id: selected.id }))}>
          <Button danger disabled={writeDisabled}>删除</Button>
        </Popconfirm>
      </div>
    </section>}
    <p className="region-help dialog-hint">在视口调整取景后，可新增区域或更新所选区域。保存场景并重新导出 Viewer，即可按列表顺序查看。</p>
  </div>;
}
