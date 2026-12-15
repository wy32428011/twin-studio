import { useState } from 'react';
import { Button, Form, Input, Modal, Popconfirm, Select, Table, Tabs, Tooltip } from 'antd';
import { SearchOutlined, UserAddOutlined } from '@ant-design/icons';
import { DemoHint, EmptyState, PageHeader, Panel, StatusBadge } from '../../components/ui';
import { makeId } from '../../seed';
import { usePrototype } from '../../state';
import type { Member, Role } from '../../types';
import './operations.css';

const roleNames: Record<Role, string> = { admin: '平台管理员', editor: '场景设计师', viewer: '运行观察员' };
const roleOptions = (Object.keys(roleNames) as Role[]).map(value => ({ value, label: roleNames[value] }));
const permissionRows = [
  { id: 'view', capability: '浏览项目、设备与运行数据', admin: '允许', editor: '允许', viewer: '允许' },
  { id: 'edit', capability: '编辑项目、接入、流程与场景', admin: '允许', editor: '允许', viewer: '只读' },
  { id: 'publish', capability: '演示运行与发布', admin: '允许', editor: '允许', viewer: '不可操作' },
  { id: 'alerts', capability: '处理告警与写入备注', admin: '允许', editor: '允许', viewer: '只读' },
  { id: 'settings', capability: '保存平台原型参数', admin: '允许', editor: '允许', viewer: '只读' },
  { id: 'members', capability: '邀请成员与修改角色', admin: '允许', editor: '不可操作', viewer: '不可操作' },
];
interface MemberForm { name: string; email: string; role: Role }

export function AccessPage() {
  const { state } = usePrototype();
  return <AccessWorkspace key={state.selectedProjectId} />;
}

function AccessWorkspace() {
  const { state, readonly, mutate, notify } = usePrototype();
  const project = state.projects.find(item => item.id === state.selectedProjectId);
  const canManage = !readonly && state.role === 'admin';
  const [tab, setTab] = useState('members');
  const [query, setQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState('all');
  const [mode, setMode] = useState<'invite' | 'edit' | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form] = Form.useForm<MemberForm>();
  const activeAdmins = state.members.filter(item => item.role === 'admin' && item.status === 'active').length;
  const editing = state.members.find(item => item.id === editingId);
  const keyword = query.trim().toLowerCase();
  const visibleMembers = state.members.filter(item => item.status === (tab === 'invites' ? 'invited' : 'active') && (roleFilter === 'all' || item.role === roleFilter) && (!keyword || `${item.name} ${item.email}`.toLowerCase().includes(keyword)));

  function requireAdmin(): boolean {
    if (canManage) return true;
    notify('成员与角色管理仅平台管理员可操作。请在顶栏切换预览角色。', 'warning');
    return false;
  }
  function openInvite() {
    if (!requireAdmin()) return;
    form.resetFields();
    form.setFieldsValue({ name: '', email: '', role: 'viewer' });
    setEditingId(null);
    setMode('invite');
  }
  function openEdit(member: Member) {
    if (!requireAdmin()) return;
    form.resetFields();
    form.setFieldsValue({ name: member.name, email: member.email, role: member.role });
    setEditingId(member.id);
    setMode('edit');
  }
  function submit(values: MemberForm) {
    if (!requireAdmin()) return;
    const email = values.email.trim().toLowerCase();
    const name = values.name.trim();
    if (!name) { form.setFields([{ name: 'name', errors: ['请填写成员名称。'] }]); return; }
    if (!roleOptions.some(item => item.value === values.role)) { form.setFields([{ name: 'role', errors: ['请选择有效角色。'] }]); return; }
    if (mode === 'invite') {
      if (state.members.some(item => item.email.toLowerCase() === email)) { form.setFields([{ name: 'email', errors: ['此邮箱已存在于成员或邀请列表。'] }]); return; }
      const id = makeId('member');
      if (mutate('创建成员邀请', draft => draft.members.push({ id, name, email, role: values.role, status: 'invited' }), `[platform] 成员 ${name} (${id})`)) {
        setMode(null);
        setTab('invites');
        setQuery('');
        setRoleFilter('all');
        notify('已创建本地邀请记录，未发送邮件。');
      }
      return;
    }
    if (!editing) { notify('成员记录已不存在，请重新选择。', 'warning'); setMode(null); return; }
    if (editing.role === 'admin' && editing.status === 'active' && values.role !== 'admin' && activeAdmins <= 1) { form.setFields([{ name: 'role', errors: ['至少保留一位有效的平台管理员。'] }]); return; }
    if (mutate('修改成员角色', draft => {
      const item = draft.members.find(member => member.id === editing.id);
      if (item) { item.name = name; item.role = values.role; }
    }, `[platform] 成员 ${name} (${editing.id})`)) {
      setMode(null);
      notify('成员信息与角色已更新；顶栏预览身份保持不变。');
    }
  }
  function removeMember(member: Member) {
    if (!requireAdmin()) return;
    if (member.status === 'active' && member.role === 'admin' && activeAdmins <= 1) { notify('不能移除最后一位有效管理员。', 'warning'); return; }
    if (mutate(member.status === 'invited' ? '撤销成员邀请' : '移除成员', draft => { draft.members = draft.members.filter(item => item.id !== member.id); }, `[platform] 成员 ${member.name} (${member.id})`)) notify(member.status === 'invited' ? '本地邀请记录已撤销，没有发送撤销邮件。' : '成员已从原型目录移除，不影响任何真实账号。');
  }
  function simulateJoin(member: Member) {
    if (!requireAdmin() || member.status !== 'invited') return;
    if (mutate('模拟成员加入', draft => {
      const item = draft.members.find(entry => entry.id === member.id);
      if (item && item.status === 'invited') item.status = 'active';
    }, `[platform] 成员 ${member.name} (${member.id})`)) notify('成员已在原型中加入。没有创建真实账号或验证邮箱。');
  }

  const memberTable = <div className="ops-tab-content">
    <div className="ui-toolbar ops-filterbar">
      <label className="ops-field ops-field-wide"><span>搜索成员</span><Input aria-label="搜索成员姓名或邮箱" prefix={<SearchOutlined />} allowClear placeholder="名称或演示邮箱" value={query} onChange={event => setQuery(event.target.value)} /></label>
      <label className="ops-field ops-field-wide"><span>角色</span><Select aria-label="成员角色筛选" value={roleFilter} onChange={setRoleFilter} options={[{ value: 'all', label: '全部角色' }, ...roleOptions]} /></label>
      <Button onClick={() => { setQuery(''); setRoleFilter('all'); }}>重置筛选</Button>
    </div>
    <Panel title={tab === 'invites' ? '待加入邀请' : '平台成员目录'} extra={<span className="muted">{visibleMembers.length} 位 · 平台级演示数据</span>}>
      <Table<Member> rowKey="id" size="small" dataSource={visibleMembers} scroll={{ x: 900 }} pagination={{ pageSize: 10, hideOnSinglePage: true, showSizeChanger: false }} expandable={{ columnTitle: '详情', columnWidth: 48, expandedRowRender: member => <div className="ops-member-detail"><dl className="ops-definition-list"><div><dt>成员编号</dt><dd>{member.id}</dd></div><div><dt>适用范围</dt><dd>平台级演示成员目录，未保存项目级授权名单</dd></div><div><dt>账号来源</dt><dd>{member.status === 'invited' ? '本地邀请记录；未发送邮件' : '本地示例成员；未连接身份服务'}</dd></div></dl><p className="ops-note">当前查看项目：{project?.name || state.selectedProjectId || '未选择'}。此成员记录不证明已授予该项目的服务端访问权。</p></div> }} locale={{ emptyText: <EmptyState title={tab === 'invites' ? '没有符合条件的邀请' : '没有符合条件的成员'} description="可以清空筛选，管理员也可创建一条不发送邮件的演示邀请。" action={<div className="ops-inline-actions"><Button onClick={() => { setQuery(''); setRoleFilter('all'); }}>清空筛选</Button>{canManage ? <Button type="primary" onClick={openInvite}>邀请成员</Button> : null}</div>} /> }} columns={[
        { title: '成员', key: 'identity', width: 260, render: (_, member) => <div><strong>{member.name}</strong><div className="ops-table-secondary">{member.email}</div></div> },
        { title: '角色', dataIndex: 'role', width: 150, render: (role: Role) => roleNames[role] },
        { title: '成员状态', dataIndex: 'status', width: 130, render: (status: Member['status']) => <StatusBadge status={status} label={status === 'active' ? '已加入 · 演示' : '待加入'} /> },
        { title: '操作', key: 'actions', width: 280, render: (_, member) => {
          const lastAdmin = member.status === 'active' && member.role === 'admin' && activeAdmins <= 1;
          return <div className="ops-inline-actions ops-member-actions"><Button type="link" size="small" disabled={!canManage} onClick={() => openEdit(member)}>编辑角色</Button>{member.status === 'invited' ? <Popconfirm title="模拟此成员加入？" description="只改变本地成员状态，不发送邮件、不创建真实账号。" okText="模拟加入" cancelText="取消" onConfirm={() => simulateJoin(member)} disabled={!canManage}><Button type="link" size="small" disabled={!canManage}>模拟加入</Button></Popconfirm> : null}<Tooltip title={lastAdmin ? '至少保留一位有效管理员' : undefined}><span><Popconfirm title={member.status === 'invited' ? '撤销此演示邀请？' : '从原型目录移除此成员？'} description={`${member.name}：不会影响任何真实账号。`} okText={member.status === 'invited' ? '撤销邀请' : '移除成员'} cancelText="取消" onConfirm={() => removeMember(member)} disabled={!canManage || lastAdmin}><Button type="link" size="small" danger disabled={!canManage || lastAdmin}>{member.status === 'invited' ? '撤销邀请' : '移除'}</Button></Popconfirm></span></Tooltip></div>;
        } },
      ]} />
    </Panel>
    {tab === 'invites' ? <DemoHint>邀请流程只用于 UI 确认：创建本地邀请 → 模拟加入，或撤销邀请。不会发送邮件、申请席位或创建真实账号。</DemoHint> : null}
  </div>;

  return <div className="ui-page ops-page">
    <PageHeader title="成员与权限" description={`当前查看 ${project?.name || '项目'} · 成员是平台级目录，项目授权尚未接入。`} actions={<Button type="primary" icon={<UserAddOutlined />} disabled={!canManage} onClick={openInvite}>邀请成员</Button>} />
    <div className="ops-access-context"><div><strong>当前预览身份：{roleNames[state.role]}</strong><span className="muted">身份切换使用顶栏角色菜单；编辑成员不会改变你的预览身份。</span></div><StatusBadge tone={canManage ? 'info' : 'neutral'} label={canManage ? '可管理成员' : '仅查看成员'} /></div>
    <Tabs activeKey={tab} onChange={setTab} className="ops-page-tabs" items={[
      { key: 'members', label: `成员 (${state.members.filter(item => item.status === 'active').length})`, children: memberTable },
      { key: 'invites', label: `邀请 (${state.members.filter(item => item.status === 'invited').length})`, children: memberTable },
      { key: 'matrix', label: '角色与权限矩阵', children: <div className="ops-tab-content"><Panel title="原型操作权限" extra={<span className="muted">可检查的前端交互边界</span>}>
        <Table rowKey="id" size="small" pagination={false} dataSource={permissionRows} scroll={{ x: 700 }} columns={[
          { title: '能力', dataIndex: 'capability', width: 300 },
          ...(['admin', 'editor', 'viewer'] as Role[]).map(role => ({ title: roleNames[role], dataIndex: role, width: 140, render: (value: string) => <span className={`ops-permission ${value === '允许' ? 'ops-permission-allowed' : ''}`}>{value}</span> })),
        ]} />
      </Panel><div className="ops-role-notes"><section><h3>平台管理员</h3><p>管理演示成员与角色，执行编辑、告警处理和原型参数保存。</p></section><section><h3>场景设计师</h3><p>编辑业务资源并体验运行闭环；不可邀请、移除成员或修改其角色。</p></section><section><h3>运行观察员</h3><p>查看设备、版本、历史、日志与权限说明；所有业务写入操作禁用。</p></section></div><DemoHint>权限矩阵描述本原型的交互限制，不替代服务端鉴权、项目级授权或真实身份认证。</DemoHint></div> },
    ]} />
    {!canManage ? <p className="ops-note">成员和角色写入同时检查管理员身份，不仅依赖观察员只读状态。需要体验管理操作时，请使用顶栏的管理员预览角色。</p> : null}
    <Modal title={mode === 'invite' ? '邀请成员 · UI 演示' : '编辑成员与角色'} open={mode !== null} onCancel={() => setMode(null)} onOk={() => form.submit()} okText={mode === 'invite' ? '创建本地邀请' : '保存角色'} cancelText="取消" okButtonProps={{ disabled: !canManage }} forceRender>
      <Form<MemberForm> form={form} layout="vertical" onFinish={submit} disabled={!canManage} requiredMark="optional">
        <p className="ops-note">{mode === 'invite' ? '不会发送邀请邮件。请用示例邮箱（如 operator@example.invalid），不要填写真实账号或任何凭据。' : '只修改原型成员目录。邮箱保持不变，顶栏预览角色不会随此操作切换。'}</p>
        <Form.Item name="name" label="成员名称" rules={[{ required: true, whitespace: true, message: '请填写成员名称。' }, { max: 40, message: '名称不能超过 40 字。' }]}><Input aria-label="成员名称" maxLength={40} placeholder="例如：泵站值班员" /></Form.Item>
        <Form.Item name="email" label="演示邮箱" rules={[{ required: true, message: '请填写邮箱。' }, { type: 'email', message: '请填写有效的邮箱格式。' }, { max: 160, message: '邮箱不能超过 160 个字符。' }]}><Input aria-label="成员演示邮箱" type="email" autoComplete="off" readOnly={mode === 'edit'} placeholder="operator@example.invalid" maxLength={160} /></Form.Item>
        <Form.Item name="role" label="角色" rules={[{ required: true, message: '请选择角色。' }]}><Select aria-label="成员角色" options={roleOptions} /></Form.Item>
        <p className="muted">{mode === 'edit' && editing?.role === 'admin' && activeAdmins <= 1 ? '至少保留一位有效的平台管理员。' : '角色变更只影响成员记录；可操作性由顶栏当前预览身份决定。'}</p>
      </Form>
    </Modal>
  </div>;
}
