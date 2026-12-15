import { useState, type ReactNode } from 'react';
import { Button, Drawer, Modal, Select } from 'antd';
import {
  ApiOutlined, ArrowRightOutlined, ClockCircleOutlined, CloudOutlined,
  DatabaseOutlined, FileOutlined, HddOutlined, SafetyCertificateOutlined,
  SettingOutlined, SyncOutlined,
} from '@ant-design/icons';
import { DemoHint, EmptyState, PageHeader, Panel, StatusBadge } from '../../components/ui';
import { usePrototype } from '../../state';
import './storage.css';

type Retention = 'undecided' | 'indefinite' | '7' | '30' | '90';
type BackupPlan = 'undecided' | 'manual' | 'daily';
type StorageConfig = { raw: Retention; history: Retention; backup: BackupPlan; threshold: number };
type StorageId = 'objects' | 'metadata' | 'events' | 'history' | 'latest';

const retentionLabels: Record<Retention, string> = {
  undecided: '未设定', indefinite: '长期保留（提案）', '7': '7 天（提案）', '30': '30 天（提案）', '90': '90 天（提案）',
};
const backupLabels: Record<BackupPlan, string> = {
  undecided: '未设定', manual: '手动备份提案', daily: '每日备份提案',
};
const defaultConfig: StorageConfig = { raw: 'undecided', history: 'undecided', backup: 'undecided', threshold: 80 };
const retentionOptions = (Object.keys(retentionLabels) as Retention[]).map(value => ({ value, label: retentionLabels[value] }));
const backupOptions = (Object.keys(backupLabels) as BackupPlan[]).map(value => ({ value, label: backupLabels[value] }));

// 容量是固定的界面示例，不与项目数据、真实存储或容量测算关联。
const storageRoles = [
  { id: 'objects', title: '对象资源', icon: <FileOutlined />, summary: '模型、图片等文件资源', contents: '模型文件、图片及其他资源文件的示意存放位置。', boundary: '资源文件与描述它们的业务元数据是不同职责，不表示已部署对象存储。', used: 28, total: 100 },
  { id: 'metadata', title: '业务元数据', icon: <DatabaseOutlined />, summary: '项目、场景及配置的结构化信息', contents: '项目、场景、资源引用等业务信息的示意存放位置。', boundary: '业务记录不等同于资源文件本身，也不代表数据库已连接。', used: 8, total: 50 },
  { id: 'events', title: '原始事件流', icon: <ApiOutlined />, summary: '接入后的原始事件记录', contents: '用于讨论未经业务聚合的输入事件如何保存。', boundary: '外部数据源产生事件；此处仅表示平台内部承接记录的职责，不保证事件完整或已接入。', used: 86, total: 100 },
  { id: 'history', title: '历史数据', icon: <ClockCircleOutlined />, summary: '面向历史查询的时序记录', contents: '用于回看设备数据和历史变化的记录示意。', boundary: '历史数据与原始事件是不同职责，查询和保留规则均未实施。', used: 63, total: 100 },
  { id: 'latest', title: '最新状态', icon: <SyncOutlined />, summary: '供实时展示使用的状态快照', contents: '用于展示最近一次状态的快照示意。', boundary: '最新态不是完整历史，也不承诺实时性、持久化或恢复能力。', used: 4, total: 20 },
] satisfies { id: StorageId; title: string; icon: ReactNode; summary: string; contents: string; boundary: string; used: number; total: number }[];

function percent(used: number, total: number) {
  return Math.round(used / total * 100);
}

export function StoragePage() {
  const { state } = usePrototype();
  // 项目变化时卸载本页临时状态，避免把配置或检查结果带入其他项目。
  return <StorageWorkspace key={state.selectedProjectId || 'no-project'} />;
}

function StorageWorkspace() {
  const { state, project, readonly, notify } = usePrototype();
  const [config, setConfig] = useState<StorageConfig>({ ...defaultConfig });
  const [draft, setDraft] = useState<StorageConfig>({ ...defaultConfig });
  const [configOpen, setConfigOpen] = useState(false);
  const [detailId, setDetailId] = useState<StorageId | null>(null);
  const [checked, setChecked] = useState(false);
  const hasProject = Boolean(project && project.id === state.selectedProjectId);
  const canManage = hasProject && !readonly && state.role === 'admin';
  const sources = state.sources.filter(item => item.projectId === state.selectedProjectId);
  const detail = storageRoles.find(item => item.id === detailId);
  const exceeded = storageRoles.filter(item => percent(item.used, item.total) >= config.threshold).length;

  function openConfig() {
    if (!canManage) return;
    setDraft({ ...config });
    setConfigOpen(true);
  }
  function saveConfig() {
    if (!canManage) {
      notify('仅平台管理员可以修改本页演示配置。', 'warning');
      return;
    }
    setConfig({ ...draft });
    setChecked(false);
    setConfigOpen(false);
    notify('演示配置已保存到当前页面，未更改真实存储或创建任务。');
  }
  function runExampleCheck() {
    if (!canManage) {
      notify('仅平台管理员可以运行模拟健康检查。', 'warning');
      return;
    }
    setChecked(true);
    notify('模拟检查完成：仅比较固定示例容量和演示阈值，未连接任何服务。');
  }
  function retentionFor(id: StorageId) {
    if (id === 'events') return retentionLabels[config.raw];
    if (id === 'history') return retentionLabels[config.history];
    return id === 'latest' ? '最新快照示意，策略未设定' : '策略未设定';
  }

  if (!hasProject) return <div className="ui-page storage-page">
    <PageHeader title="存储管理" description="按项目查看存储职责与生命周期的界面方案。" />
    <DemoHint>此页面仅供 UI 演示，不连接真实数据源或存储服务。</DemoHint>
    <Panel><EmptyState title="尚未选择项目" description="请先在项目选择器中选择一个项目，再查看该项目的存储演示。" /></Panel>
  </div>;

  return <div className="ui-page storage-page">
    <PageHeader title="存储管理" description={`当前项目：${project?.name}。区分外部输入与平台内部存储职责，讨论保留和恢复方案。`} actions={<div className="storage-header-actions">
      <Button icon={<SafetyCertificateOutlined />} disabled={!canManage} onClick={runExampleCheck}>模拟健康检查</Button>
      <Button type="primary" icon={<SettingOutlined />} disabled={!canManage} onClick={openConfig}>演示配置</Button>
    </div>} />
    <DemoHint>界面与容量均为示例，不代表真实容量或服务状态。配置只存在于本页内存，切换项目或离开页面后重置；不会访问后端、执行备份、恢复或删除。</DemoHint>
    <div className="storage-permission-line"><StatusBadge tone={canManage ? 'info' : 'neutral'} label={canManage ? '平台管理员 · 可操作演示' : '只读 · 仅平台管理员可配置或检查'} /><span>当前范围：{project?.name}</span></div>

    <Panel title="数据边界" extra={<StatusBadge tone="neutral" label="架构示意 · 未验证连接" />}>
      <div className="storage-boundary">
        <div className="storage-boundary-source"><div className="storage-boundary-label"><CloudOutlined /> 外部数据源</div><strong>设备与外部系统</strong><p>MQTT、HTTP 等输入位于平台存储之外；本页不配置或连接外部系统。</p><span>{sources.length ? `当前项目有 ${sources.length} 个数据源原型记录` : '当前项目尚无数据源原型记录'}</span></div>
        <div className="storage-boundary-arrow" aria-label="数据进入平台的示意"><ArrowRightOutlined /><span>输入示意</span></div>
        <div className="storage-boundary-internal"><div className="storage-boundary-label"><HddOutlined /> 平台内部</div><strong>按职责管理数据</strong><p>原始事件、历史和最新状态各有用途；对象资源与业务元数据分别管理。本图不表示这些组件已经部署或接通。</p></div>
      </div>
    </Panel>

    <div className="storage-workspace">
      <Panel title="内部存储职责" extra={<StatusBadge tone="info" label="容量示例 · 非实测" />} className="storage-roles-panel">
        <div className="storage-panel-intro"><p>以下容量是独立的虚构样例，用于展示信息层级，不表示当前项目真实用量，也不应相加为平台总量。</p><span>示例阈值：{config.threshold}%</span></div>
        <div className="storage-column-head" aria-hidden="true"><span>职责</span><span>示例使用量</span><span>模拟检查</span><span>操作</span></div>
        <div className="storage-role-list">
          {storageRoles.map(item => {
            const amount = percent(item.used, item.total);
            const over = amount >= config.threshold;
            return <div className="storage-role-row" key={item.id}>
              <div className="storage-role-name"><span className="storage-role-icon" aria-hidden="true">{item.icon}</span><div><strong>{item.title}</strong><p>{item.summary}</p></div></div>
              <div className="storage-capacity"><div><strong>{item.used} / {item.total} GB</strong><span>{amount}%</span></div><div className="storage-meter" role="meter" aria-label={`${item.title}示例使用量`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={amount} aria-valuetext={`${item.used} / ${item.total} GB，${amount}%，仅为示例`}><span style={{ width: `${amount}%` }} /></div></div>
              <div className="storage-check"><StatusBadge tone={!checked ? 'neutral' : over ? 'warning' : 'info'} label={!checked ? '尚未模拟检查' : over ? '示例达到阈值' : '示例低于阈值'} /></div>
              <Button type="link" size="small" aria-label={`查看${item.title}详情`} onClick={() => setDetailId(item.id)}>查看详情</Button>
            </div>;
          })}
        </div>
        <div className="storage-check-summary" aria-live="polite">{checked ? `模拟结果：${exceeded} 项示例达到或超过 ${config.threshold}% 阈值。未检查真实服务。` : '尚无模拟检查结果；真实存储健康状态未知。'}</div>
      </Panel>
      <div className="storage-side-stack">
        <Panel title="保留策略" extra={<StatusBadge tone="neutral" label="仅讨论" />}>
          <p className="storage-side-intro">原始事件和历史数据的保留期需明确决定；本页不会自动清理。</p>
          <dl className="storage-definition-list"><div><dt>原始事件</dt><dd>{retentionLabels[config.raw]}</dd></div><div><dt>历史数据</dt><dd>{retentionLabels[config.history]}</dd></div><div><dt>自动删除</dt><dd><StatusBadge tone="neutral" label="未启用" /></dd></div></dl>
          <p className="storage-side-note">即使选择保留期提案，也不会执行到期删除或修改现有数据。</p>
        </Panel>
        <Panel title="备份与恢复" extra={<StatusBadge tone="neutral" label="未执行" />}>
          <dl className="storage-definition-list"><div><dt>备份计划</dt><dd>{backupLabels[config.backup]}</dd></div><div><dt>备份记录</dt><dd>暂无演示备份</dd></div><div><dt>恢复记录</dt><dd>暂无演示恢复</dd></div></dl>
          <p className="storage-side-note">计划仅作为界面提案，不会创建备份任务、恢复点或执行恢复。</p>
        </Panel>
      </div>
    </div>

    <Drawer className="storage-drawer" title={detail ? `${detail.title} · 职责详情` : '职责详情'} open={Boolean(detail)} size={520} onClose={() => setDetailId(null)}>
      {detail ? <div className="storage-detail">
        <StatusBadge tone="info" label="示例说明 · 非真实服务" />
        <p>{detail.contents}</p>
        <dl className="storage-definition-list"><div><dt>所属范围</dt><dd>{project?.name}（当前演示项目）</dd></div><div><dt>示例容量</dt><dd>{detail.used} / {detail.total} GB（{percent(detail.used, detail.total)}%，非实测）</dd></div><div><dt>保留策略</dt><dd>{retentionFor(detail.id)}</dd></div><div><dt>自动删除</dt><dd>未启用</dd></div><div><dt>备份与恢复</dt><dd>暂无演示备份及恢复记录</dd></div><div><dt>部署状态</dt><dd>未验证</dd></div></dl>
        <div className="storage-detail-boundary"><strong>职责边界</strong><p>{detail.boundary}</p></div>
        <DemoHint>详情为固定示例，不读取真实存储、凭据或服务状态。</DemoHint>
        <Button icon={<SettingOutlined />} disabled={!canManage} onClick={() => { setDetailId(null); openConfig(); }}>演示配置</Button>
      </div> : null}
    </Drawer>

    <Modal className="storage-modal" title="演示配置" open={configOpen} onCancel={() => setConfigOpen(false)} footer={<><Button onClick={() => setConfigOpen(false)}>取消</Button><Button type="primary" disabled={!canManage} onClick={saveConfig}>保存到本页（演示）</Button></>} destroyOnHidden>
      <p className="storage-modal-intro">这些选项仅用于当前项目的 UI 讨论，不连接服务、不保存凭据，也不会生成任何后台任务。离开页面或切换项目后恢复初始值。</p>
      {!canManage ? <p className="storage-permission-warning">当前角色只读，不能保存演示配置。</p> : null}
      <div className="storage-config-fields">
        <label><span>原始事件保留期提案</span><Select aria-label="原始事件保留期提案" disabled={!canManage} value={draft.raw} options={retentionOptions} onChange={(value: Retention) => setDraft(previous => ({ ...previous, raw: value }))} /><small>默认为未设定，选择天数不触发到期删除。</small></label>
        <label><span>历史数据保留期提案</span><Select aria-label="历史数据保留期提案" disabled={!canManage} value={draft.history} options={retentionOptions} onChange={(value: Retention) => setDraft(previous => ({ ...previous, history: value }))} /><small>独立于原始事件；仅记录本页的讨论选项。</small></label>
        <label><span>备份计划提案</span><Select aria-label="备份计划提案" disabled={!canManage} value={draft.backup} options={backupOptions} onChange={(value: BackupPlan) => setDraft(previous => ({ ...previous, backup: value }))} /><small>不会创建备份计划或恢复点。</small></label>
        <label><span>示例容量提醒阈值</span><Select aria-label="示例容量提醒阈值" disabled={!canManage} value={draft.threshold} options={[80, 85, 90, 95].map(value => ({ value, label: `${value}%` }))} onChange={(value: number) => setDraft(previous => ({ ...previous, threshold: value }))} /><small>仅供模拟检查比较固定样例，不代表生产告警规则。</small></label>
      </div>
      <div className="storage-protection"><strong>保护边界</strong><span>自动删除始终未启用；没有真实密码、密钥或连接地址输入项。</span></div>
    </Modal>
  </div>;
}
