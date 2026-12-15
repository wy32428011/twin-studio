import { useEffect, useRef, useState } from 'react';
import { Alert, App as AntApplication, Button, Checkbox, Form, Input, InputNumber, Modal, Select, Space, Switch, Tabs } from 'antd';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import type { DeviceBinding, MqttSettings } from '@shared/types';
import { editScene } from './sceneOps';
import type { SessionCredentials } from '../runtime/useRealtime';
import { BridgeError, bridge, unwrap, useAppStore } from '../../store/app';

interface MqttModalProps {
  open: boolean;
  onClose(): void;
  credentials: SessionCredentials;
  onCredentials(credentials: SessionCredentials): void;
}

function newBinding(entityId: string): DeviceBinding {
  return {
    bindingId: crypto.randomUUID(), deviceId: '', entityId, topic: '',
    deviceIdPath: 'assetId', statePath: 'state', positionPath: '', rotationPath: '',
    coordinateSpace: 'unknown', ttlMs: null, timestampPath: '', timestampFormat: 'iso-utc', eventIdPath: '', sequencePath: ''
  };
}

export function MqttModal({ open, onClose, credentials, onCredentials }: MqttModalProps) {
  const { message, modal } = AntApplication.useApp();
  const scene = useAppStore((state) => state.scene);
  const session = useAppStore((state) => state.session);
  const readOnly = session?.readOnly ?? true;
  const [draft, setDraft] = useState<MqttSettings | null>(null);
  const [subscriptions, setSubscriptions] = useState('');
  const [password, setPassword] = useState('');
  const [useSavedCredential, setUseSavedCredential] = useState(true);
  const [rememberCredential, setRememberCredential] = useState(false);
  const [savedCredentials, setSavedCredentials] = useState<string[]>([]);
  const [credentialError, setCredentialError] = useState<string | null>(null);
  const [credentialLoading, setCredentialLoading] = useState(false);
  const [removingCredential, setRemovingCredential] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const credentialOperation = useRef(false);

  useEffect(() => {
    if (!open) { setPassword(''); setDraft(null); return; }
    if (!scene || !session) return;
    let alive = true;
    const settings = structuredClone(scene.mqtt);
    settings.username = credentials.username;
    setDraft(settings);
    setSubscriptions(scene.mqtt.subscriptions.join('\n'));
    setPassword(credentials.password);
    setUseSavedCredential(credentials.useSavedCredential);
    setRememberCredential(false);
    setSavedCredentials([]);
    setCredentialError(null);
    setCredentialLoading(true);
    void (async () => {
      try {
        const refs = unwrap(await bridge().mqtt.listCredentials(session.project.projectId, scene.sceneId));
        if (alive) setSavedCredentials(refs);
      } catch (error) {
        if (alive) setCredentialError(error instanceof Error ? error.message : '无法读取本机凭据列表。');
      } finally {
        if (alive) setCredentialLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [open, scene?.sceneId, session?.project.projectId]);

  if (!scene || !draft || !session) return null;
  const projectId = session.project.projectId;
  const sceneId = scene.sceneId;

  function change(update: (value: MqttSettings) => void) {
    setDraft((current) => {
      if (!current) return current;
      const next = structuredClone(current);
      update(next);
      return next;
    });
  }

  function changeBinding(bindingId: string, update: (value: DeviceBinding) => void) {
    change((settings) => {
      const binding = settings.bindings.find((item) => item.bindingId === bindingId);
      if (binding) update(binding);
    });
  }

  async function removeCredential(credentialRef: string) {
    if (readOnly || credentialOperation.current) return;
    credentialOperation.current = true;
    setRemovingCredential(credentialRef);
    try {
      unwrap(await bridge().mqtt.removeCredential(projectId, sceneId, credentialRef));
      setSavedCredentials((current) => current.filter((item) => item !== credentialRef));
      setDraft((current) => current?.credentialRef === credentialRef ? { ...current, credentialRef: null } : current);
      void message.success('本机凭据已删除；场景引用需保存配置和场景后才会清除。');
    } catch (error) {
      if (!(error instanceof BridgeError && error.code === 'CANCELLED')) void message.error(error instanceof Error ? error.message : '无法删除本机凭据。');
    } finally { credentialOperation.current = false; setRemovingCredential(null); }
  }

  async function save() {
    if (!draft || credentialOperation.current) return;
    const username = draft.username.trim();
    if (readOnly) {
      onCredentials({ username, password, useSavedCredential });
      void message.success('本次连接凭据已更新；只读场景未修改。');
      onClose();
      return;
    }
    const next = structuredClone(draft);
    next.subscriptions = [...new Set(subscriptions.split(/\r?\n/).map((value) => value.trim()).filter(Boolean))];
    if (next.enabled && (!next.url.trim() || !next.subscriptions.length)) {
      void message.warning('启用 MQTT 时需要填写服务地址和至少一个订阅主题'); return;
    }
    if (next.bindings.some((binding) => !binding.deviceId.trim() || !binding.topic.trim() || !binding.entityId)) {
      void message.warning('每个设备绑定都需要设备编号、主题和场景对象'); return;
    }
    if (rememberCredential && !username && !password) {
      void message.warning('请输入要保存到本机的用户名或密码'); return;
    }
    credentialOperation.current = true;
    setSaving(true);
    let created: string | null = null;
    let applied = false;
    try {
      if (rememberCredential) {
        created = unwrap(await bridge().mqtt.saveCredential(projectId, sceneId, next.url, username, password));
        next.credentialRef = created;
      }
      next.username = '';
      await editScene((document) => { document.mqtt = next; }, () => undefined);
      applied = true;
      onCredentials(rememberCredential ? { username: '', password: '', useSavedCredential: true } : { username, password, useSavedCredential });
      void message.success('MQTT 配置已更新，请保存场景以持久化');
      onClose();
    } catch (error) {
      const reason = error instanceof Error ? error.message : '无法保存 MQTT 配置';
      if (created && !applied) modal.error({ title: '凭据已保存但未能关联场景', content: `${reason}。本机凭据 ${created} 仍为加密文件，可在项目的本机凭据列表中删除。` });
      else void message.error(reason);
    } finally { credentialOperation.current = false; setSaving(false); }
  }

  const credentialOptions = [
    ...(draft.credentialRef && !savedCredentials.includes(draft.credentialRef)
      ? [{ value: draft.credentialRef, label: `${draft.credentialRef}（${credentialLoading ? '正在检查' : credentialError ? '无法确认' : '本机未找到'}）` }] : []),
    ...savedCredentials.map((credentialRef) => ({ value: credentialRef, label: credentialRef }))
  ];

  const connection = <Form layout="vertical" disabled={readOnly || saving || Boolean(removingCredential)}>
    <div className="settings-grid two-columns"><section>
      <h3>场景连接</h3>
      <Form.Item label="启用 MQTT"><Switch checked={draft.enabled} onChange={(value) => change((settings) => { settings.enabled = value; })} /></Form.Item>
      <Form.Item label="服务地址"><Input value={draft.url} placeholder="mqtts://broker.example.com:8883" onChange={(event) => change((settings) => { settings.url = event.target.value; })} /></Form.Item>
      {readOnly && <Alert type="info" showIcon title="项目为只读" description="场景配置不能修改，但可为本次连接输入或禁用本机凭据。" />}
      <Form.Item label="关联的本机场景凭据"><Select allowClear value={draft.credentialRef ?? undefined} placeholder="未关联本机凭据" loading={credentialLoading} options={credentialOptions}
        onChange={(value: string | undefined) => change((settings) => { settings.credentialRef = value ?? null; })} /></Form.Item>
      {draft.credentialRef && <p className="dialog-hint"><Checkbox disabled={saving || Boolean(removingCredential)} checked={useSavedCredential} onChange={(event) => setUseSavedCredential(event.target.checked)}>未输入本次凭据时使用关联的本机凭据</Checkbox></p>}
      <Form.Item label="本次连接用户名"><Input disabled={saving || Boolean(removingCredential)} value={draft.username} autoComplete="off" onChange={(event) => change((settings) => { settings.username = event.target.value; })} /></Form.Item>
      <Form.Item label="本次连接密码"><Input.Password disabled={saving || Boolean(removingCredential)} value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="new-password" /></Form.Item>
      {/^(?:mqtt|ws):\/\//i.test(draft.url) && (draft.username || password) && <Alert type="warning" showIcon title="本次凭据可能明文传输" description="当前连接未启用 TLS；建议使用 mqtts 或 wss。" />}
      {!readOnly && <Checkbox checked={rememberCredential} onChange={(event) => setRememberCredential(event.target.checked)}>将本次输入加密保存到本机并关联场景</Checkbox>}
      <p className="dialog-hint">本次输入优先于已保存凭据；本机凭据仅允许 mqtts / wss，并绑定当前项目、场景和服务地址。系统保护不防止同一用户下的恶意程序访问。</p>
      <p className="dialog-hint">加密文件立即保存于本机应用数据；场景仍需单独保存。复制或导入场景不会复制凭据；未关联的本机文件可在下方删除。</p>
      {credentialError && <Alert type="warning" showIcon title="无法读取本机凭据列表" description={credentialError} />}
      {savedCredentials.length > 0 && <div className="mqtt-credential-list"><strong>本机场景凭据</strong>{savedCredentials.map((credentialRef) => <div key={credentialRef} className="mqtt-credential-row"><span title={credentialRef}>{credentialRef.slice(0, 8)}…{credentialRef.slice(-4)}{draft.credentialRef === credentialRef ? '（当前选择）' : ''}</span>
        <Button size="small" danger loading={removingCredential === credentialRef} disabled={readOnly || saving || Boolean(removingCredential)} onClick={() => void removeCredential(credentialRef)}>删除</Button></div>)}</div>}
    </section><section>
      <h3>订阅与本地模拟</h3>
      <Form.Item label="订阅主题（每行一个）"><Input.TextArea rows={5} value={subscriptions} onChange={(event) => setSubscriptions(event.target.value)} placeholder="warehouse/+/status" /></Form.Item>
      <Form.Item label="预览时启用本地模拟"><Switch checked={draft.simulator.enabled} onChange={(value) => change((settings) => { settings.simulator.enabled = value; })} /></Form.Item>
      {draft.simulator.enabled && <><Form.Item label="模拟设备编号"><Input value={draft.simulator.deviceId} onChange={(event) => change((settings) => { settings.simulator.deviceId = event.target.value; })} /></Form.Item><Form.Item label="模拟主题"><Input value={draft.simulator.topic} onChange={(event) => change((settings) => { settings.simulator.topic = event.target.value; })} /></Form.Item><Form.Item label="间隔（毫秒）"><InputNumber min={100} max={86400000} value={draft.simulator.intervalMs} onChange={(value) => { if (value !== null) change((settings) => { settings.simulator.intervalMs = value; }); }} /></Form.Item></>}
      <Alert type="info" showIcon title="模拟消息只在本机产生，不会发布到真实设备。" />
    </section></div>
  </Form>;

  const bindings = <div className="bindings-panel">
    <Alert type="info" showIcon title="字段路径支持 a.b、$.a.b 或 JSON Pointer（/a/b）。未指定有效事件时间时，消息可实时显示但不会写入历史。" />
    {draft.bindings.map((binding, index) => <section className="binding-card" key={binding.bindingId}>
      <div className="binding-title"><strong>设备绑定 {index + 1}</strong><Button danger type="text" icon={<DeleteOutlined />} disabled={readOnly} onClick={() => change((settings) => { settings.bindings = settings.bindings.filter((item) => item.bindingId !== binding.bindingId); })}>删除</Button></div>
      {scene.entities.some((entity) => entity.entityId === binding.entityId && entity.kind === 'model-generator') && <Alert type="info" showIcon title="生成器需要完整实例数组快照" description="状态字段须指向实例数组，并配置场景坐标、事件时间和有效期；来源冲突、过期或坐标未知时不显示实例。" />}
      <Form layout="vertical" disabled={readOnly}><div className="binding-grid">
        <Form.Item label="设备编号"><Input value={binding.deviceId} onChange={(event) => changeBinding(binding.bindingId, (item) => { item.deviceId = event.target.value; })} /></Form.Item>
        <Form.Item label="场景对象"><Select value={binding.entityId || undefined} options={scene.entities.map((entity) => ({ value: entity.entityId, label: entity.name }))} onChange={(value) => changeBinding(binding.bindingId, (item) => { item.entityId = value; })} /></Form.Item>
        <Form.Item label="匹配主题"><Input value={binding.topic} onChange={(event) => changeBinding(binding.bindingId, (item) => { item.topic = event.target.value; })} /></Form.Item>
        <Form.Item label="设备编号字段"><Input value={binding.deviceIdPath} onChange={(event) => changeBinding(binding.bindingId, (item) => { item.deviceIdPath = event.target.value; })} /></Form.Item>
        <Form.Item label="状态字段"><Input value={binding.statePath} onChange={(event) => changeBinding(binding.bindingId, (item) => { item.statePath = event.target.value; })} /></Form.Item>
        <Form.Item label="位置字段"><Input value={binding.positionPath} placeholder="数值数组 [x,y,z]" onChange={(event) => changeBinding(binding.bindingId, (item) => { item.positionPath = event.target.value; })} /></Form.Item>
        <Form.Item label="旋转字段"><Input value={binding.rotationPath} placeholder="四元数 [x,y,z,w]" onChange={(event) => changeBinding(binding.bindingId, (item) => { item.rotationPath = event.target.value; })} /></Form.Item>
        <Form.Item label="坐标约定"><Select value={binding.coordinateSpace} options={[{ value: 'unknown', label: '未知，不驱动对象位置' }, { value: 'scene-meters', label: '场景坐标（米）' }]} onChange={(value: DeviceBinding['coordinateSpace']) => changeBinding(binding.bindingId, (item) => { item.coordinateSpace = value; })} /></Form.Item>
        <Form.Item label="实时状态有效期（毫秒）"><InputNumber min={1000} max={86400000} value={binding.ttlMs} placeholder="未配置：仅显示最后观测" onChange={(value) => changeBinding(binding.bindingId, (item) => { item.ttlMs = value; })} /></Form.Item>
        <Form.Item label="事件时间字段"><Input value={binding.timestampPath} placeholder="timestamp" onChange={(event) => changeBinding(binding.bindingId, (item) => { item.timestampPath = event.target.value; })} /></Form.Item>
        <Form.Item label="时间格式"><Select value={binding.timestampFormat} options={[{ value: 'iso-utc', label: 'ISO 8601（含时区）' }, { value: 'unix-ms', label: 'Unix 毫秒' }, { value: 'unix-s', label: 'Unix 秒' }]} onChange={(value: DeviceBinding['timestampFormat']) => changeBinding(binding.bindingId, (item) => { item.timestampFormat = value; })} /></Form.Item>
        <Form.Item label="来源事件 ID 字段"><Input value={binding.eventIdPath} onChange={(event) => changeBinding(binding.bindingId, (item) => { item.eventIdPath = event.target.value; })} /></Form.Item>
        <Form.Item label="来源序号字段"><Input value={binding.sequencePath} onChange={(event) => changeBinding(binding.bindingId, (item) => { item.sequencePath = event.target.value; })} /></Form.Item>
      </div></Form>
    </section>)}
    <Space><Button icon={<PlusOutlined />} disabled={readOnly || !scene.entities.length} onClick={() => change((settings) => { settings.bindings.push(newBinding(scene.entities[0].entityId)); })}>添加设备绑定</Button>{!scene.entities.length && <span className="subtle-text">请先创建场景对象</span>}</Space>
    <p className="dialog-hint">同一设备的不同来源不会被自动认定为可信设备；位置坐标未知时不会驱动对象。</p>
  </div>;

  return <Modal className="mqtt-modal" classNames={{ body: 'mqtt-modal-body' }} title="MQTT 配置与本地模拟" open={open} width={1100} onCancel={() => { if (!credentialOperation.current) onClose(); }} onOk={() => void save()} okText={readOnly ? '应用本次凭据' : '保存配置'} cancelText="取消" confirmLoading={saving} closable={!saving && !removingCredential} mask={{ closable: !saving && !removingCredential }} keyboard={!saving && !removingCredential} okButtonProps={{ disabled: Boolean(removingCredential) }} destroyOnHidden><Tabs items={[{ key: 'connection', label: '连接配置', children: connection }, { key: 'bindings', label: `设备绑定 (${draft.bindings.length})`, children: bindings }]} /></Modal>;
}
