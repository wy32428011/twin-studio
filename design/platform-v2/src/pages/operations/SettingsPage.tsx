import { useState } from 'react';
import { Button, Form, InputNumber, Modal, Popconfirm, Select, Switch, Table, Tabs } from 'antd';
import { DemoHint, EmptyState, PageHeader, Panel, StatusBadge } from '../../components/ui';
import { usePrototype } from '../../state';
import type { PrototypeSettings } from '../../types';
import './operations.css';

type SettingKey = Exclude<keyof PrototypeSettings, 'theme'>;
const settingNames: Record<SettingKey, string> = {
  targetDevices: '目标设备数', reportIntervalMs: '单设备上报间隔', payloadBytes: '单条有效载荷',
  rawRetentionDays: '原始数据保留', archiveRetentionDays: '归档数据保留', displayFps: '视图刷新上限',
  qos: '默认 QoS', recoveryMinutes: '恢复缓存窗口', requireTLS: '要求 TLS',
};
const editableKeys = Object.keys(settingNames) as SettingKey[];
const units: Partial<Record<SettingKey, string>> = { targetDevices: '台', reportIntervalMs: 'ms', payloadBytes: 'Bytes', rawRetentionDays: '天', archiveRetentionDays: '天', displayFps: 'FPS', recoveryMinutes: '分钟' };
const numericRule = (min: number, max: number) => [{ required: true, message: '请填写此参数。' }, { type: 'integer' as const, min, max, message: `请输入 ${min.toLocaleString()}–${max.toLocaleString()} 之间的整数。` }];
const formatNumber = (value: number, digits = 2) => value.toLocaleString('zh-CN', { maximumFractionDigits: digits });
const positive = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0;
function displaySetting(key: SettingKey, value: PrototypeSettings[SettingKey]): string {
  if (typeof value === 'boolean') return value ? '启用' : '停用';
  if (key === 'qos') return `QoS ${value}`;
  return `${formatNumber(value)}${units[key] ? ` ${units[key]}` : ''}`;
}
const components = [
  { id: 'bifromq', name: 'BifroMQ', purpose: 'MQTT 接入候选', license: '开源候选，具体发行版本许可待核对', state: '候选 · 未部署', detail: '保留开源 MQTT 接入候选。此原型没有运行 Broker、建立 MQTT 连接或执行吞吐测试。' },
  { id: 'valkey', name: 'Valkey', purpose: '最新态 / 恢复缓存候选', license: '开源候选，具体发行版本许可待核对', state: '候选 · 未部署', detail: '保留开源缓存候选。容量按载荷字节估算，没有启动集群、测试持久化或验证故障恢复。' },
  { id: 'seaweedfs', name: 'SeaweedFS', purpose: '历史 / 资产存储候选', license: '许可待核定', state: '待核定 · 未部署', detail: '必须按实际版本、发行包和所用功能核定许可与使用边界。本原型不将全部功能标记为已许可或已生产验证。' },
  { id: 'ui', name: 'React / Ant Design / Three.js', purpose: '本地 UI 与场景展示', license: '复用项目现有开源依赖', state: 'UI 原型使用', detail: '只复用既有依赖，没有安装新包。UI 可操作不代表候选后端、真实采集或生产性能已验证。' },
];

export function SettingsPage() {
  const { state } = usePrototype();
  return <SettingsWorkspace key={state.selectedProjectId} />;
}

function SettingsWorkspace() {
  const { state, readonly, mutate, notify, navigate } = usePrototype();
  const project = state.projects.find(item => item.id === state.selectedProjectId);
  const [form] = Form.useForm<PrototypeSettings>();
  const [tab, setTab] = useState('security');
  const [values, setValues] = useState<PrototypeSettings>({ ...state.settings });
  const [pending, setPending] = useState<PrototypeSettings | null>(null);
  const dirty = editableKeys.some(key => values[key] !== state.settings[key]);
  const validCapacity = [
    [values.targetDevices, 1, 10_000_000], [values.reportIntervalMs, 1, 3_600_000], [values.payloadBytes, 1, 1_048_576],
    [values.recoveryMinutes, 1, 1440], [values.rawRetentionDays, 1, 365], [values.archiveRetentionDays, 1, 3650],
  ].every(([value, min, max]) => Number.isInteger(value) && value >= min && value <= max) && values.archiveRetentionDays >= values.rawRetentionDays;
  const rate = validCapacity ? values.targetDevices * 1000 / values.reportIntervalMs : 0;
  const bytesPerSecond = rate * values.payloadBytes;
  const dailyTB = bytesPerSecond * 86400 / 1e12;
  const cacheTB = bytesPerSecond * values.recoveryMinutes * 60 * 3 / 1e12;
  const calculations = validCapacity ? [
    { key: 'rate', name: '理论消息速率', formula: `${formatNumber(values.targetDevices)} × 1000 ÷ ${formatNumber(values.reportIntervalMs)}`, value: `${formatNumber(rate)} 条/秒`, scope: '以每台设备每个间隔发一条消息计算' },
    { key: 'bandwidth', name: '入口有效载荷带宽', formula: '消息/秒 × Bytes × 8 ÷ 10⁹', value: `${formatNumber(bytesPerSecond * 8 / 1e9, 4)} Gbit/s`, scope: '不含协议头、TLS、重试与复制流量' },
    { key: 'daily', name: '每日有效载荷', formula: '消息/秒 × Bytes × 86,400 ÷ 10¹²', value: `${formatNumber(dailyTB, 4)} TB/天`, scope: '单副本、未压缩，仅有效载荷' },
    { key: 'raw', name: '原始保留容量', formula: `每日载荷 × ${formatNumber(values.rawRetentionDays)} 天`, value: `${formatNumber(dailyTB * values.rawRetentionDays, 4)} TB`, scope: '单副本；不含索引、元数据与空间余量' },
    { key: 'archive', name: '归档保留容量', formula: `每日载荷 × ${formatNumber(values.archiveRetentionDays)} 天`, value: `${formatNumber(dailyTB * values.archiveRetentionDays, 4)} TB`, scope: '单副本；不假设压缩率，不与原始保留简单相加' },
    { key: 'cache', name: '三副本恢复缓存', formula: `消息/秒 × Bytes × ${formatNumber(values.recoveryMinutes)} × 60 × 3 ÷ 10¹²`, value: `${formatNumber(cacheTB, 4)} TB`, scope: `${formatNumber(values.recoveryMinutes)} 分钟窗口、三副本，仅载荷下界` },
  ] : [];

  function resetForm() {
    const saved = { ...state.settings };
    form.setFieldsValue(saved);
    form.setFields(editableKeys.map(name => ({ name, errors: [] })));
    setValues(saved);
    notify('已放弃未保存修改，恢复当前原型参数。', 'info');
  }
  function saveSettings() {
    if (readonly || !pending) { notify('当前角色不能保存原型参数。', 'warning'); return; }
    const settings = pending;
    if (mutate('保存平台原型参数', draft => {
      // 顶栏主题由主壳管理，保存业务参数时不能覆盖当前主题。
      draft.settings = {
        ...draft.settings,
        targetDevices: settings.targetDevices, reportIntervalMs: settings.reportIntervalMs, payloadBytes: settings.payloadBytes,
        rawRetentionDays: settings.rawRetentionDays, archiveRetentionDays: settings.archiveRetentionDays, displayFps: settings.displayFps,
        qos: settings.qos, recoveryMinutes: settings.recoveryMinutes, requireTLS: settings.requireTLS,
      };
    }, '[platform] 原型设置')) {
      setPending(null);
      notify('参数已保存在本地原型中，没有变更服务端配置或创建后台任务。');
    }
  }
  function showInvalidField(name: string) {
    setTab(['targetDevices', 'reportIntervalMs', 'payloadBytes'].includes(name) ? 'capacity' : ['rawRetentionDays', 'archiveRetentionDays', 'recoveryMinutes'].includes(name) ? 'retention' : 'security');
    notify('参数尚未保存，请修正标记出的表单内容。', 'warning');
  }

  return <div className="ui-page ops-page">
    <PageHeader title="平台设置" description={`当前项目：${project?.name || '未选择'}。此页保存的是平台级原型参数，不是项目后端配置。`} actions={<div className="ops-inline-actions"><Popconfirm title="放弃尚未保存的参数？" description="恢复为当前已保存的原型设置。" okText="放弃修改" cancelText="继续编辑" onConfirm={resetForm} disabled={!dirty}><Button disabled={!dirty}>放弃修改</Button></Popconfirm><Button type="primary" disabled={readonly || !dirty} onClick={() => form.submit()}>保存原型参数</Button></div>} />
    <div className="ops-settings-status"><StatusBadge tone={dirty ? 'warning' : 'neutral'} label={dirty ? '有未保存的修改' : '参数已同步到原型'} /><span className="muted">仅保存在当前浏览器；不会执行连接、清理、备份或恢复任务。</span></div>
    <Form<PrototypeSettings> form={form} initialValues={state.settings} layout="vertical" disabled={readonly} onValuesChange={(_, next: PrototypeSettings) => setValues(next)} onFinish={next => { if (!readonly) setPending(next); }} onFinishFailed={({ errorFields }) => showInvalidField(String(errorFields[0]?.name[0] || ''))} className="ops-settings-form">
      <Tabs activeKey={tab} onChange={setTab} className="ops-page-tabs" items={[
        { key: 'security', label: '接入与安全', forceRender: true, children: <div className="ops-settings-layout">
          <Panel title="默认接入参数" extra={<StatusBadge tone="info" label="只保存原型偏好" />}>
            <p className="ops-section-intro">这些参数用于审阅接入、安全与展示方式；不会改写已有设备，也不会建立真实连接。</p>
            <div className="ops-settings-fields">
              <Form.Item name="requireTLS" label="要求加密连接（TLS）" valuePropName="checked" extra="保存此开关不会签发证书或改变任何真实服务。"><Switch aria-label="要求 TLS 加密连接" checkedChildren="要求" unCheckedChildren="不要求" /></Form.Item>
              <Form.Item name="qos" label="默认 MQTT QoS" rules={[{ required: true, message: '请选择 QoS。' }]} extra="不改变已有设备设置；QoS 不等于端到端业务恰好一次。"><Select aria-label="默认 MQTT QoS" options={[{ value: 0, label: 'QoS 0 · 至多一次' }, { value: 1, label: 'QoS 1 · 至少一次' }, { value: 2, label: 'QoS 2 · MQTT 协议层恰好一次' }]} /></Form.Item>
              <Form.Item name="displayFps" label="视图刷新上限（FPS）" rules={numericRule(1, 60)} extra="展示刷新参数不等于设备上报频率，也不保证实际渲染帧率。"><InputNumber aria-label="视图刷新上限" min={1} max={60} step={1} /></Form.Item>
            </div>
            {!values.requireTLS ? <p className="ops-warning-note">当前草稿未要求 TLS。此选项仅供原型比较，不应被视为生产环境的安全建议。</p> : null}
            <div className="ops-settings-footnote"><strong>凭据边界</strong><p>勿填写真实账号、密码、Token 或证书。此页不包含密码字段，也不会将任何密码写入原型状态。</p><Button disabled={false} onClick={() => navigate('sources', { projectId: state.selectedProjectId })}>查看接入向导</Button></div>
          </Panel>
          <Panel title="当前能力边界" className="ops-settings-context">
            <dl className="ops-definition-list"><div><dt>连接配置</dt><dd>独立的数据源向导，使用示例地址</dd></div><div><dt>MQTT 连接</dt><dd>未连接真实 Broker</dd></div><div><dt>TLS / 证书</dt><dd>只有设置界面，未实现证书管理</dd></div><div><dt>Topic ACL</dt><dd>未接入服务端授权</dd></div><div><dt>凭据持久化</dt><dd>不支持，也不应输入真实凭据</dd></div></dl>
            <DemoHint>这些边界是原型说明，不是生产安全检查的通过记录。</DemoHint>
          </Panel>
        </div> },
        { key: 'retention', label: '保留与恢复', forceRender: true, children: <div className="ops-settings-layout">
          <Panel title="数据生命周期参数">
            <p className="ops-section-intro">用明确的保留期和缓存窗口讨论恢复流程；保存后只影响本原型的参数展示与容量计算。</p>
            <div className="ops-settings-fields">
              <Form.Item name="rawRetentionDays" label="原始数据保留（天）" rules={numericRule(1, 365)} extra="1–365 天。不会自动删除浏览器中的历史演示记录。"><InputNumber aria-label="原始数据保留天数" min={1} max={365} step={1} /></Form.Item>
              <Form.Item name="archiveRetentionDays" label="归档数据保留（天）" dependencies={['rawRetentionDays']} rules={[...numericRule(1, 3650), ({ getFieldValue }) => ({ validator(_, value) { return typeof value === 'number' && typeof getFieldValue('rawRetentionDays') === 'number' && value < getFieldValue('rawRetentionDays') ? Promise.reject(new Error('归档保留期不能短于原始数据保留期。')) : Promise.resolve(); } })]} extra="必须不短于原始保留期；此处不启动归档作业。"><InputNumber aria-label="归档数据保留天数" min={1} max={3650} step={1} /></Form.Item>
              <Form.Item name="recoveryMinutes" label="恢复缓存窗口（分钟）" rules={numericRule(1, 1440)} extra="用于估算回补窗口的三副本缓存载荷，不是已承诺的 RTO。"><InputNumber aria-label="恢复缓存窗口分钟数" min={1} max={1440} step={1} /></Form.Item>
            </div>
            <div className="ops-retention-flow" aria-label="数据生命周期的方案示意"><span>设备上报</span><span>恢复缓存窗口</span><span>原始记录保留</span><span>归档保留</span></div>
            <p className="ops-note">这是数据生命周期示意，不表示各组件已经接通。没有真实删除、备份、恢复或定时任务。</p>
          </Panel>
          <Panel title="恢复时需要明确的状态" className="ops-settings-context"><dl className="ops-definition-list"><div><dt>有效记录</dt><dd>只展示已保存样本，不推算缺失值</dd></div><div><dt>采集缺口</dt><dd>历史页单独标记，不连接成连续事实</dd></div><div><dt>重新接入</dt><dd>真实重连、回补和幂等策略尚未实施</dd></div><div><dt>容量基准</dt><dd>缓存窗口 × 有效载荷 × 三副本</dd></div></dl><Button disabled={false} onClick={() => setTab('capacity')}>查看容量测算</Button></Panel>
        </div> },
        { key: 'capacity', label: '容量测算', forceRender: true, children: <div className="ops-tab-content">
          <Panel title="测算输入" extra={<Button type="text" size="small" disabled={readonly} onClick={() => { form.setFieldsValue({ targetDevices: 5000, reportIntervalMs: 5 }); setValues(previous => ({ ...previous, targetDevices: 5000, reportIntervalMs: 5 })); }}>载入 5000 台 / 5 ms</Button>}>
            <div className="ops-capacity-inputs">
              <Form.Item name="targetDevices" label="目标设备数（台）" rules={numericRule(1, 10_000_000)}><InputNumber aria-label="容量测算设备数" min={1} max={10_000_000} step={100} /></Form.Item>
              <Form.Item name="reportIntervalMs" label="单设备上报间隔（ms）" rules={numericRule(1, 3_600_000)}><InputNumber aria-label="单设备上报间隔毫秒" min={1} max={3_600_000} step={1} /></Form.Item>
              <Form.Item name="payloadBytes" label="单条有效载荷（Bytes）" rules={numericRule(1, 1_048_576)}><InputNumber aria-label="单条消息有效载荷字节数" min={1} max={1_048_576} step={64} /></Form.Item>
            </div>
            <div className="ops-capacity-assumptions"><span>恢复窗口：{positive(values.recoveryMinutes) ? values.recoveryMinutes : '待填写'} 分钟</span><span>缓存副本：3</span><span>十进制单位：1 TB = 10¹² Bytes</span><Button type="link" size="small" disabled={false} onClick={() => setTab('retention')}>修改保留与恢复</Button></div>
          </Panel>
          <Panel title="理论载荷估算" extra={<StatusBadge tone="warning" label="估算 · 非实测" />}>
            <div className="ops-capacity-baseline"><strong>需求基准</strong><span>5,000 × 1,000 ÷ 5 = 1,000,000 条/秒</span><p className="muted">这是设备数与上报间隔的算术目标，不是 BifroMQ、Valkey、存储或端到端系统的实测能力。</p></div>
            {calculations.length ? <Table rowKey="key" size="small" dataSource={calculations} pagination={false} scroll={{ x: 900 }} columns={[
              { title: '测算项', dataIndex: 'name', width: 175 },
              { title: '计算依据', dataIndex: 'formula', width: 320 },
              { title: '估算值', dataIndex: 'value', width: 180, render: (value: string) => <strong className="ops-calculated-value">{value}</strong> },
              { title: '适用边界', dataIndex: 'scope' },
            ]} /> : <EmptyState title="补齐参数后显示估算" description="设备数、上报间隔、有效载荷、保留天数和恢复窗口都必须是正数。空值不会按零计算或沿用旧结果。" />}
            <p className="ops-warning-note">未包含协议与 TLS 开销、索引、复制元数据、重试、压缩和磁盘余量。以上仅为载荷下界，不是硬件配置建议、集群容量承诺或性能验收结果。</p>
          </Panel>
        </div> },
        { key: 'opensource', label: '免费开源组件', forceRender: true, children: <div className="ops-tab-content">
          <Panel title="组件与许可边界" extra={<StatusBadge tone="neutral" label="仅 UI 审阅" />}>
            <p className="ops-section-intro">保留开源组件候选，不在本轮实施后端。展开查看每个组件当前未完成的验证边界。</p>
            <Table rowKey="id" size="small" dataSource={components} pagination={false} scroll={{ x: 900 }} expandable={{ columnTitle: '详情', columnWidth: 48, expandedRowRender: item => <p className="ops-component-detail">{item.detail}</p> }} columns={[
              { title: '组件', dataIndex: 'name', width: 210 },
              { title: '用途', dataIndex: 'purpose', width: 190 },
              { title: '许可状态', dataIndex: 'license', width: 285, render: (value: string, item) => item.id === 'seaweedfs' ? <StatusBadge tone="warning" label={value} /> : value },
              { title: '实施状态', dataIndex: 'state', render: (value: string) => <span>{value}</span> },
            ]} />
          </Panel>
          <div className="ops-license-boundary"><h3>开源不等于全项已核定</h3><p>BifroMQ、Valkey 保持为开源候选；SeaweedFS 的实际版本、发行包与功能许可仍待核定。此表没有声称所有组件、功能和部署方式均已完成生产验证。</p><p className="muted">没有采购、安装、部署或真实连接操作。基础设施、运维与支持成本也未包含在“开源”标签中。</p></div>
        </div> },
      ]} />
    </Form>
    {readonly ? <p className="ops-note">当前为观察员，只能查看原型参数；不能保存或改变平台设置。</p> : null}
    <Modal title="保存原型参数" open={pending !== null} onCancel={() => setPending(null)} onOk={saveSettings} okText="确认保存到原型" cancelText="继续编辑" okButtonProps={{ disabled: readonly }} width={650} destroyOnHidden>
      <p>以下修改只写入当前浏览器的原型状态，并记录操作审计。不会连接后端、变更真实配置或创建后台任务。</p>
      {pending ? <Table rowKey="key" size="small" pagination={false} dataSource={editableKeys.filter(key => pending[key] !== state.settings[key]).map(key => ({ key, name: settingNames[key], before: displaySetting(key, state.settings[key]), after: displaySetting(key, pending[key]) }))} columns={[{ title: '参数', dataIndex: 'name' }, { title: '保存前', dataIndex: 'before' }, { title: '本次修改', dataIndex: 'after' }]} /> : null}
      {pending && !pending.requireTLS ? <p className="ops-warning-note">本次原型参数不要求 TLS；这不代表真实部署可以省略加密。</p> : null}
    </Modal>
  </div>;
}
