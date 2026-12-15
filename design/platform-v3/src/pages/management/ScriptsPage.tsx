import { useEffect, useRef, useState } from 'react';
import { Button, Checkbox, Drawer, Form, Input, Modal, Select, Table, Tag } from 'antd';
import { CheckCircleOutlined, CodeOutlined, EditOutlined, HistoryOutlined, PlayCircleOutlined, PlusOutlined, SafetyCertificateOutlined, SearchOutlined } from '@ant-design/icons';
import { DemoHint, EmptyState, PageHeader, Panel, StatusBadge } from '../../components/ui';
import { usePrototype } from '../../state';
import './scripts.css';

type ScriptKind = 'model' | 'flow';
type ScriptStatus = 'draft' | 'checked';
interface ScriptFields {
  name: string;
  kind: ScriptKind;
  association?: string;
  description?: string;
  source: string;
}
interface ScriptVersion extends ScriptFields {
  version: number;
  savedAt: string;
}
interface DemoScript extends ScriptFields {
  id: string;
  status: ScriptStatus;
  version: number;
  savedAt: string;
  versions: ScriptVersion[];
}
interface RunRequest {
  scriptId: string;
  source: string;
  kind: ScriptKind;
  version: number;
  digest: string | null;
  digestError: boolean;
}

const kindLabels: Record<ScriptKind, string> = { model: '模型参数脚本', flow: '数据流程脚本' };
const associationOptions: Record<ScriptKind, string[]> = {
  model: ['演示模型 A', '演示模型 B'],
  flow: ['演示流程 A', '演示流程 B'],
};

function demoScripts(): DemoScript[] {
  const modelOld: ScriptVersion = {
    version: 1, savedAt: '演示初始版本', name: '模型参数示例', kind: 'model', association: '演示模型 A',
    description: '演示模型参数的输入与输出约定。', source: '// twin-studio:model-parameters-v1\nfunction updateModel(parameters, message) {\n  return { width: parameters.width };\n}',
  };
  const modelCurrent: ScriptVersion = { ...modelOld, version: 2, source: '// twin-studio:model-parameters-v1\nfunction updateModel(parameters, message) {\n  return { width: message?.state?.width ?? parameters.width };\n}' };
  const flow: ScriptVersion = {
    version: 1, savedAt: '演示初始版本', name: '数据字段示例', kind: 'flow', association: '演示流程 A',
    description: '演示数据流程中的字段处理约定。', source: '// 演示内容，不会执行\nreturn { value: input.value };',
  };
  const unlinked: ScriptVersion = {
    version: 1, savedAt: '演示初始版本', name: '待关联参数示例', kind: 'model', association: '',
    description: '演示尚未关联对象的草稿。', source: '// twin-studio:model-parameters-v1\nfunction updateModel(parameters, message) {\n  return { width: parameters.width };\n}',
  };
  return [
    { ...modelCurrent, id: 'demo-model', status: 'checked', versions: [modelCurrent, modelOld] },
    { ...flow, id: 'demo-flow', status: 'checked', versions: [flow] },
    { ...unlinked, id: 'demo-unlinked', status: 'draft', versions: [unlinked] },
  ];
}

function validationMessages(script: ScriptFields): string[] {
  const messages: string[] = [];
  if (!script.name.trim()) messages.push('请填写脚本名称。');
  if (!script.association) messages.push('请选择一个演示关联对象。');
  if (!script.source.trim()) messages.push('请填写演示脚本内容。');
  return messages;
}

async function sourceDigest(source: string): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error('摘要不可用');
  const bytes = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(source));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function ScriptsPage() {
  const { state } = usePrototype();
  // 切换项目时卸载页面会话，避免演示数据和摘要授权跨项目复用。
  return <ScriptsWorkspace key={state.selectedProjectId} />;
}

function ScriptsWorkspace() {
  const { state, project, readonly, notify } = usePrototype();
  const available = Boolean(project && project.id === state.selectedProjectId);
  const locked = !available || readonly || state.role === 'viewer';
  const [scripts, setScripts] = useState<DemoScript[]>(demoScripts);
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<'all' | ScriptKind>('all');
  const [selectedId, setSelectedId] = useState('demo-model');
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form] = Form.useForm<ScriptFields>();
  const formKind = Form.useWatch('kind', form) || 'model';
  const [versionsId, setVersionsId] = useState<string | null>(null);
  const [versionDetail, setVersionDetail] = useState<ScriptVersion | null>(null);
  const [validation, setValidation] = useState<{ name: string; messages: string[] } | null>(null);
  const [runRequest, setRunRequest] = useState<RunRequest | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [authorized, setAuthorized] = useState<Set<string>>(() => new Set());
  const [hashingId, setHashingId] = useState<string | null>(null);
  const [runResult, setRunResult] = useState<string | null>(null);
  const sequence = useRef(0);
  useEffect(() => () => { sequence.current += 1; }, []);

  const keyword = query.trim().toLowerCase();
  const visible = available ? scripts.filter(script => (kind === 'all' || script.kind === kind) && `${script.name} ${script.description || ''} ${script.association || ''}`.toLowerCase().includes(keyword)) : [];
  const selected = visible.find(script => script.id === selectedId) || visible[0];
  const versionsScript = available ? scripts.find(script => script.id === versionsId) : undefined;
  const requestedScript = available ? scripts.find(script => script.id === runRequest?.scriptId) : undefined;
  const authorizationKey = runRequest?.digest && requestedScript ? `${requestedScript.id}:${runRequest.digest}` : '';
  const alreadyAuthorized = Boolean(authorizationKey && authorized.has(authorizationKey));
  const runStale = Boolean(runRequest && (!requestedScript || requestedScript.source !== runRequest.source || requestedScript.kind !== runRequest.kind || requestedScript.version !== runRequest.version || requestedScript.status !== 'checked' || validationMessages(requestedScript).length));

  function openForm(script?: DemoScript) {
    if (locked) return;
    setEditingId(script?.id || null);
    form.resetFields();
    form.setFieldsValue(script ? { name: script.name, kind: script.kind, association: script.association, description: script.description, source: script.source } : { name: '', kind: 'model', association: '', description: '', source: '// 演示内容，不会执行\n' });
    setFormOpen(true);
  }

  function saveScript(values: ScriptFields) {
    if (locked) return;
    const fields: ScriptFields = { name: values.name.trim(), kind: values.kind, association: values.association || '', description: values.description?.trim() || '', source: values.source };
    if (!fields.name || !fields.source.trim()) return;
    if (fields.association && !associationOptions[fields.kind].includes(fields.association)) {
      notify('请选择当前脚本类型的演示关联对象。', 'warning');
      return;
    }
    const savedAt = `本次会话 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`;
    if (editingId) {
      const original = scripts.find(script => script.id === editingId);
      if (!original) return;
      const version = original.version + 1;
      const snapshot: ScriptVersion = { ...fields, version, savedAt };
      setScripts(previous => previous.map(script => script.id === editingId ? { ...script, ...fields, status: 'draft', version, savedAt, versions: [snapshot, ...script.versions] } : script));
      setSelectedId(editingId);
      notify('演示修改已保存为新版本，请重新进行模拟校验。');
    } else {
      const id = `demo-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const snapshot: ScriptVersion = { ...fields, version: 1, savedAt };
      setScripts(previous => [{ ...snapshot, id, status: 'draft', versions: [snapshot] }, ...previous]);
      setSelectedId(id);
      notify('演示脚本已创建，请关联对象并进行模拟校验。');
    }
    setQuery('');
    setKind('all');
    setFormOpen(false);
  }

  function validate(script: DemoScript) {
    if (locked) return;
    const messages = validationMessages(script);
    setScripts(previous => previous.map(item => item.id === script.id ? { ...item, status: messages.length ? 'draft' : 'checked' } : item));
    setValidation({ name: script.name, messages });
  }

  async function prepareRun(script: DemoScript) {
    if (locked || hashingId) return;
    if (script.status !== 'checked' || validationMessages(script).length) {
      setValidation({ name: script.name, messages: [...validationMessages(script), '请先完成模拟校验，再演示试运行。'] });
      return;
    }
    setAgreed(false);
    if (script.kind === 'flow') {
      setRunRequest({ scriptId: script.id, source: script.source, kind: script.kind, version: script.version, digest: null, digestError: false });
      return;
    }
    const request = ++sequence.current;
    setHashingId(script.id);
    try {
      const digest = await sourceDigest(script.source);
      if (request === sequence.current) setRunRequest({ scriptId: script.id, source: script.source, kind: script.kind, version: script.version, digest, digestError: false });
    } catch {
      if (request === sequence.current) setRunRequest({ scriptId: script.id, source: script.source, kind: script.kind, version: script.version, digest: null, digestError: true });
    } finally {
      if (request === sequence.current) setHashingId(null);
    }
  }

  function confirmRun() {
    if (locked || !runRequest || !requestedScript) return;
    if (requestedScript.source !== runRequest.source || requestedScript.kind !== runRequest.kind || requestedScript.version !== runRequest.version || requestedScript.status !== 'checked' || validationMessages(requestedScript).length) {
      setRunRequest(null);
      notify('脚本内容或状态已变化，请重新校验后演示试运行。', 'warning');
      return;
    }
    if (requestedScript.kind === 'model') {
      if (!authorizationKey || runRequest.digestError || (!alreadyAuthorized && !agreed)) return;
      if (!alreadyAuthorized) setAuthorized(previous => new Set(previous).add(authorizationKey));
    }
    setRunResult(requestedScript.name);
    setRunRequest(null);
  }

  return <div className="ui-page scripts-page">
    <PageHeader title="脚本管理" description="管理模型参数与数据流程脚本的演示草稿、关联和版本。" actions={<Button type="primary" icon={<PlusOutlined />} disabled={locked} onClick={() => openForm()}>新建脚本</Button>} />
    <div className="scripts-context">
      <span className="scripts-context-icon"><SafetyCertificateOutlined /></span>
      <div><strong>仅供设计确认的演示工作区</strong><p>列表、关联对象和对话框均为虚构样例，不读取当前项目数据。</p></div>
      <span className="scripts-context-scope">{available ? '当前项目演示范围' : '未选择有效项目'}</span>
    </div>
    <DemoHint>不会连接后端、执行 JavaScript 或发布脚本。演示修改和授权只保留在本页面会话；切换项目或离开页面后重置。历史版本仅供查看，不执行。</DemoHint>
    {state.role === 'viewer' ? <div className="scripts-readonly">当前为观察员，只能查看脚本和版本；新建、编辑、校验与试运行不可用。</div> : null}
    <div className="scripts-filterbar">
      <label className="scripts-filter scripts-filter-search"><span>搜索脚本</span><Input aria-label="搜索脚本" prefix={<SearchOutlined />} placeholder="名称、说明或关联对象" allowClear value={query} onChange={event => setQuery(event.target.value)} /></label>
      <label className="scripts-filter"><span>脚本类型</span><Select aria-label="筛选脚本类型" value={kind} onChange={setKind} options={[{ value: 'all', label: '全部类型' }, { value: 'model', label: kindLabels.model }, { value: 'flow', label: kindLabels.flow }]} /></label>
      <Button onClick={() => { setQuery(''); setKind('all'); }}>重置筛选</Button>
    </div>
    <div className="scripts-workspace">
      <Panel className="scripts-list-panel" title="脚本列表" extra={<span className="muted">{visible.length} 条演示脚本</span>} bodyClassName="scripts-list-body">
        <Table<DemoScript> rowKey="id" size="middle" dataSource={visible} pagination={false} scroll={{ x: 680 }} rowClassName={script => script.id === selected?.id ? 'scripts-selected-row' : ''} locale={{ emptyText: <EmptyState title={!available ? '请先选择有效项目' : scripts.length ? '没有匹配的脚本' : '还没有演示脚本'} description={!available ? '选择项目后，才能体验独立的演示脚本范围。' : '调整筛选条件，或新建一个演示脚本。'} action={available ? <Button onClick={() => { setQuery(''); setKind('all'); }}>清空筛选</Button> : undefined} /> }} columns={[
          { title: '脚本名称', key: 'name', width: 220, render: (_, script) => <div className="scripts-name-cell"><Button type="link" className="scripts-name-button" onClick={() => setSelectedId(script.id)}>{script.name}</Button><span>{script.description || '无说明'}</span></div> },
          { title: '类型', key: 'kind', width: 155, render: (_, script) => <span className="scripts-type"><CodeOutlined />{kindLabels[script.kind]}</span> },
          { title: '演示关联', key: 'association', width: 135, render: (_, script) => script.association || <span className="muted">未关联</span> },
          { title: '状态', key: 'status', width: 115, render: (_, script) => <StatusBadge status={script.status} label={script.status === 'checked' ? '模拟已校验' : '待校验'} /> },
          { title: '操作', key: 'actions', width: 100, render: (_, script) => <Button type="link" size="small" onClick={() => setSelectedId(script.id)}>查看</Button> },
        ]} />
      </Panel>
      <Panel className="scripts-detail-panel" title="脚本详情" extra={selected ? <Button size="small" icon={<EditOutlined />} disabled={locked} onClick={() => openForm(selected)}>编辑</Button> : null}>
        {selected ? <div className="scripts-detail">
          <div className="scripts-detail-title"><span className="scripts-script-icon"><CodeOutlined /></span><div><h3>{selected.name}</h3><p>{kindLabels[selected.kind]} · 演示样例</p></div></div>
          <p className="scripts-description">{selected.description || '暂无说明。'}</p>
          <dl className="scripts-meta"><div><dt>关联对象</dt><dd>{selected.association || '未关联'}</dd></div><div><dt>当前版本</dt><dd>v{selected.version}</dd></div><div><dt>校验状态</dt><dd><StatusBadge status={selected.status} label={selected.status === 'checked' ? '模拟已校验' : '待校验'} /></dd></div><div><dt>保存时间</dt><dd>{selected.savedAt}</dd></div></dl>
          <div className="scripts-source-heading"><strong>内容预览</strong><span>仅展示，不执行</span></div>
          <pre className="scripts-code">{selected.source}</pre>
          <div className="scripts-detail-actions"><Button icon={<HistoryOutlined />} onClick={() => setVersionsId(selected.id)}>版本详情</Button><Button icon={<CheckCircleOutlined />} disabled={locked} onClick={() => validate(selected)}>模拟校验</Button><Button type="primary" icon={<PlayCircleOutlined />} loading={hashingId === selected.id} disabled={locked || Boolean(hashingId)} onClick={() => void prepareRun(selected)}>演示试运行</Button></div>
          <p className="scripts-detail-note">{selected.kind === 'model' ? '模型脚本需要按内容摘要进行本页面会话授权。' : '数据流程脚本只展示固定的试运行演示结果。'}{selected.status !== 'checked' ? ' 请先完成模拟校验。' : ''}</p>
        </div> : <EmptyState title="没有可查看的脚本" description="选择项目或调整筛选条件后，在列表中选择脚本。" />}
      </Panel>
    </div>
    <Modal className="scripts-modal" title={editingId ? '编辑演示脚本' : '新建演示脚本'} open={formOpen} onCancel={() => setFormOpen(false)} onOk={() => form.submit()} okText={editingId ? '保存演示版本' : '创建演示脚本'} cancelText="取消" okButtonProps={{ disabled: locked }} destroyOnHidden>
      <Form form={form} layout="vertical" disabled={locked} onFinish={saveScript} preserve={false}>
        <Form.Item name="name" label="脚本名称" rules={[{ required: true, whitespace: true, message: '请输入脚本名称。' }]}><Input maxLength={60} placeholder="例如：模型参数示例" /></Form.Item>
        <Form.Item name="kind" label="脚本类型" rules={[{ required: true }]}><Select options={[{ value: 'model', label: kindLabels.model }, { value: 'flow', label: kindLabels.flow }]} onChange={() => form.setFieldValue('association', '')} /></Form.Item>
        <Form.Item name="association" label="演示关联对象" extra="可先保存未关联的草稿；模拟校验需要选择演示对象。"><Select allowClear placeholder="选择虚构的演示对象" options={associationOptions[formKind].map(value => ({ value, label: value }))} /></Form.Item>
        <Form.Item name="description" label="说明"><Input maxLength={120} placeholder="简要说明此演示脚本的用途" /></Form.Item>
        <Form.Item name="source" label="演示脚本内容" rules={[{ required: true, whitespace: true, message: '请输入演示内容。' }]}><Input.TextArea className="scripts-source-input" rows={7} maxLength={10000} spellCheck={false} /></Form.Item>
        <DemoHint>这里仅保存文本快照。不要填写真实项目数据；保存不会执行或发布脚本。</DemoHint>
      </Form>
    </Modal>
    <Drawer className="scripts-drawer" title="演示版本" open={Boolean(versionsScript)} onClose={() => setVersionsId(null)} size={520}>
      {versionsScript ? <div className="scripts-version-list"><div className="scripts-version-intro"><strong>{versionsScript.name}</strong><p>每次保存生成一个本地演示快照，不代表发布。历史版本只可查看，不会执行。</p></div>{versionsScript.versions.map(version => <div className="scripts-version-row" key={version.version}><span className="scripts-version-number">v{version.version}</span><div><strong>{version.version === versionsScript.version ? '当前演示版本' : '历史演示版本'}</strong><p>{version.savedAt}</p></div><Button size="small" onClick={() => setVersionDetail(version)}>查看详情</Button></div>)}</div> : null}
    </Drawer>
    <Modal className="scripts-modal" title={`版本详情${versionDetail ? ` · v${versionDetail.version}` : ''}`} open={Boolean(versionDetail)} onCancel={() => setVersionDetail(null)} footer={<Button onClick={() => setVersionDetail(null)}>关闭</Button>}>
      {versionDetail ? <><dl className="scripts-meta scripts-version-meta"><div><dt>名称</dt><dd>{versionDetail.name}</dd></div><div><dt>类型</dt><dd>{kindLabels[versionDetail.kind]}</dd></div><div><dt>演示关联</dt><dd>{versionDetail.association || '未关联'}</dd></div><div><dt>保存时间</dt><dd>{versionDetail.savedAt}</dd></div></dl><pre className="scripts-code">{versionDetail.source}</pre><DemoHint>这是保存时的文本快照，历史版本仅供查看，不执行或恢复。</DemoHint></> : null}
    </Modal>
    <Modal className="scripts-modal" title="模拟校验结果" open={Boolean(validation)} onCancel={() => setValidation(null)} footer={<Button onClick={() => setValidation(null)}>关闭</Button>}>
      {validation ? <div className="scripts-validation"><StatusBadge status={validation.messages.length ? 'warning' : 'success'} label={validation.messages.length ? '需要完善' : '演示检查通过'} /><p><strong>{validation.name}</strong></p>{validation.messages.length ? <ul>{validation.messages.map(message => <li key={message}>{message}</li>)}</ul> : <p>名称、演示关联对象和内容均已填写。</p>}<DemoHint>仅检查上述字段是否填写，不解析或执行 JavaScript，也不代表代码正确或安全。</DemoHint></div> : null}
    </Modal>
    <Modal className="scripts-modal" title="确认演示试运行" open={Boolean(runRequest)} onCancel={() => setRunRequest(null)} onOk={confirmRun} okText="展示演示结果" cancelText="取消" okButtonProps={{ disabled: locked || runStale || !requestedScript || Boolean(runRequest?.digestError) || Boolean(requestedScript?.kind === 'model' && !alreadyAuthorized && !agreed) }}>
      {runRequest && requestedScript ? <div className="scripts-run-confirm"><p>脚本：<strong>{requestedScript.name}</strong> <Tag>v{requestedScript.version}</Tag></p><p>只展示固定样例结果，不会执行 JavaScript、连接后端或处理项目数据。</p>{runStale ? <p className="scripts-error">脚本内容或状态已变化，请取消并重新校验。</p> : null}{requestedScript.kind === 'model' ? <div className="scripts-authorization"><div className="scripts-auth-heading"><SafetyCertificateOutlined /><strong>模型脚本摘要授权</strong></div>{runRequest.digestError ? <p className="scripts-error">当前环境无法计算 SHA-256 摘要，不能进行授权演示。请使用支持 Web Crypto 的安全环境。</p> : <><p>内容 SHA-256 摘要</p><code className="scripts-digest">{runRequest.digest}</code>{alreadyAuthorized ? <p><StatusBadge status="checked" label="此摘要已在本页面会话授权" /></p> : <Checkbox checked={agreed} onChange={event => setAgreed(event.target.checked)}>我同意仅在本页面会话中按此摘要授权演示；不执行脚本。</Checkbox>}<p className="muted">内容变化后需重新校验；未授权的摘要需要授权。切换项目或离开页面后授权失效。</p></>}</div> : <DemoHint>数据流程脚本的此操作也只展示固定样例，不执行脚本。</DemoHint>}</div> : null}
    </Modal>
    <Modal className="scripts-modal" title="演示试运行结果" open={Boolean(runResult)} onCancel={() => setRunResult(null)} footer={<Button type="primary" onClick={() => setRunResult(null)}>关闭</Button>}>
      <div className="scripts-result"><StatusBadge status="simulated" label="固定样例已展示" /><p><strong>{runResult}</strong></p><pre className="scripts-code">{'{\n  "结果": "演示样例",\n  "实际执行": false\n}'}</pre><DemoHint>结果与脚本内容无关；没有执行 JavaScript，也没有发送或保存真实业务数据。</DemoHint></div>
    </Modal>
  </div>;
}
