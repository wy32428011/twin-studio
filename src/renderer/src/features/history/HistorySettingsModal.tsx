import { useEffect, useRef, useState } from 'react';
import { Alert, App as AntApplication, Button, Modal, Spin, Switch, Tag } from 'antd';
import type { HistorySettings, HistoryStorageStatus, Id } from '@shared/types';
import { bridge, unwrap, useAppStore } from '../../store/app';
import { errorText } from './historyUtils';
import './history.css';

export interface HistorySettingsModalProps {
  projectId: Id;
  open: boolean;
  onClose: () => void;
}

function formatSpace(bytes: string): string {
  const value = BigInt(bytes);
  const unit = value >= 1024n ** 3n ? 1024n ** 3n : 1024n ** 2n;
  const hundredths = (value * 100n + unit / 2n) / unit;
  return `${hundredths / 100n}.${String(hundredths % 100n).padStart(2, '0')} ${unit === 1024n ** 3n ? 'GiB' : 'MiB'}`;
}

export function HistorySettingsModal({ projectId, open, onClose }: HistorySettingsModalProps) {
  const theme = useAppStore((state) => state.theme);
  const { message } = AntApplication.useApp();
  const [settings, setSettings] = useState<HistorySettings | null>(null);
  const [retention, setRetention] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [storage, setStorage] = useState<{ projectId: Id; value: HistoryStorageStatus } | null>(null);
  const [checkingStorage, setCheckingStorage] = useState(false);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [storageAttempt, setStorageAttempt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const revision = useRef(0);
  const scope = useRef({ projectId, open });
  scope.current = { projectId, open };

  useEffect(() => {
    revision.current += 1;
    if (!open) return;
    let active = true;
    setSettings(null);
    setLoading(true);
    setSaving(false);
    setError(null);
    void (async () => {
      try {
        const value = unwrap(await bridge().history.getSettings(projectId));
        if (active) {
          setSettings(value);
          setRetention(value.retentionDays === null ? '' : String(value.retentionDays));
        }
      } catch (failure) {
        if (active) setError(errorText(failure));
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; revision.current += 1; };
  }, [open, projectId]);

  useEffect(() => {
    if (!open || !settings?.localEnabled) {
      setStorage(null);
      setStorageError(null);
      setCheckingStorage(false);
      return;
    }
    let active = true;
    setStorage(null);
    setStorageError(null);
    setCheckingStorage(true);
    void (async () => {
      try {
        const value = unwrap(await bridge().history.getStorageStatus(projectId));
        if (active) setStorage({ projectId, value });
      } catch (failure) {
        if (active) setStorageError(errorText(failure));
      } finally {
        if (active) setCheckingStorage(false);
      }
    })();
    return () => { active = false; };
  }, [open, projectId, settings?.localEnabled, storageAttempt]);

  async function save() {
    if (!settings || saving) return;
    if (settings.localEnabled && (checkingStorage || !storage || storage.projectId !== projectId || storage.value.readOnly || storage.value.locationError)) {
      setError('请先完成存储预检，并确保项目可写且存储位置受支持。');
      return;
    }
    const text = retention.trim();
    const days = text === '' ? null : Number(text);
    if (days !== null && (!/^\d+$/.test(text) || !Number.isSafeInteger(days) || days <= 0)) {
      setError('保留期限须为空或正整数天数。');
      return;
    }
    setSaving(true);
    setError(null);
    const requestRevision = revision.current;
    const isCurrent = () => requestRevision === revision.current && scope.current.open && scope.current.projectId === projectId;
    try {
      unwrap(await bridge().history.setSettings(projectId, { ...settings, retentionDays: days }));
      if (isCurrent()) {
        void message.success('历史设置已保存');
        onClose();
      }
    } catch (failure) {
      if (isCurrent()) setError(errorText(failure));
    } finally {
      if (isCurrent()) setSaving(false);
    }
  }

  function update<K extends keyof HistorySettings>(key: K, value: HistorySettings[K]) {
    setSettings((current) => current ? { ...current, [key]: value } : current);
  }

  const storageValue = storage?.projectId === projectId ? storage.value : null;
  const storageBlocked = Boolean(settings?.localEnabled && (checkingStorage || !storageValue || storageValue.readOnly || storageValue.locationError));

  return <Modal title="历史记录设置" open={open} onCancel={() => { if (!saving) onClose(); }} onOk={() => void save()}
    okText="保存设置" cancelText="取消" confirmLoading={saving} okButtonProps={{ disabled: loading || !settings || storageBlocked }} destroyOnHidden>
    <div className={`history-content history-theme-${theme}`}>
      <p className="history-intro">选择是否在本机记录此项目后续的运行数据。关闭时不会补录过去的数据。</p>
      {error && <Alert type="error" showIcon title="历史设置未完成" description={error} className="history-alert" />}
      {loading ? <div className="history-loading"><Spin /> 正在读取历史设置</div> : settings && <>
        <div className="history-setting-row">
          <div><strong id="history-local-label">本地历史记录</strong><p>仅记录启用后收到的数据，默认关闭；关闭本地记录会停止当前项目的采集。缺少设备时间时按接收时刻留存并标记发生时间未知，不作为已确认状态。后续采集写入会将旧历史库升级至格式 3，旧版应用不能读取，建议先备份。</p></div>
          <Switch className="history-setting-switch" aria-labelledby="history-local-label" disabled={saving} checked={settings.localEnabled} onChange={(value) => update('localEnabled', value)} />
        </div>
        <div className="history-setting-row">
          <div><strong id="history-version-label">保存场景版本与资源</strong><p>启用本地记录且正在采集时，更改此选项须先停止采集。关闭后可能无法还原历史场景。</p></div>
          <Switch className="history-setting-switch" aria-labelledby="history-version-label" disabled={saving} checked={settings.recordSceneVersions} onChange={(value) => update('recordSceneVersions', value)} />
        </div>
        <div className="history-setting-row">
          <div><strong id="history-simulation-label">记录模拟数据</strong> {settings.recordSimulation && <Tag color="gold">模拟历史</Tag>}<p>默认不记录；更改仅影响后续消息，模拟历史将在回放中单独标注。</p></div>
          <Switch className="history-setting-switch" aria-labelledby="history-simulation-label" disabled={saving} checked={settings.recordSimulation} onChange={(value) => update('recordSimulation', value)} />
        </div>
        <div className="history-setting-column">
          <label htmlFor="history-retention">保留期限（天）</label>
          <input className="history-text-input" id="history-retention" type="number" min="1" step="1" value={retention} disabled={saving} placeholder="留空表示未设置" onChange={(event) => setRetention(event.target.value)} />
          <p className="history-hint">留空表示未设置期限。不会自动清理；可在历史归档中按此期限建议范围，再单独确认删除。一天按 24 小时计算。</p>
        </div>
        {settings.localEnabled && <div className="history-setting-column">
          <strong>本地存储预检</strong>
          <p>运行预览期间仅记录绑定设备实际收到的状态、位置和旋转等数据；不补录过去的数据，来源身份可能未验证。</p>
          {checkingStorage ? <div className="history-preflight-progress" role="status"><Spin size="small" /><span>正在检查项目存储位置和可用空间</span></div> : <>
            {storageError && <Alert type="error" showIcon title="存储预检失败" description={storageError} className="history-alert" />}
            {storageValue && <>
              <p>存储位置：项目目录下的 history/。项目会话：{storageValue.readOnly ? '只读，不能写入历史' : '可写，实际写入仍可能失败'}。</p>
              {storageValue.locationError ? <Alert type="warning" showIcon title="当前位置不能启用本地记录" description={storageValue.locationError} className="history-alert" /> : <p>位置支持：已确认符合当前本地 WAL 存储策略。</p>}
              {storageValue.readOnly && <Alert type="warning" showIcon title="只读项目不能启用本地记录" className="history-alert" />}
              <p>检查时项目卷可用空间：{storageValue.availableBytes === null ? `未知${storageValue.spaceError ? `（${storageValue.spaceError}）` : ''}` : formatSpace(storageValue.availableBytes)}。</p>
              <p>可用空间会变化，也不代表已预留或足以保存未来数据；写入失败会停止采集并提示。</p>
            </>}
            <Button size="small" disabled={saving} onClick={() => setStorageAttempt((value) => value + 1)}>重新检查</Button>
          </>}
        </div>}
        <Alert type="warning" showIcon title="采集可能存在缺口" description="应用或记录服务停止、设备断线、电脑休眠或记录失败期间可能无法采集。" className="history-alert" />
        <p className="history-hint">当前仅支持本地记录，不表示已连接远端历史源。密码不会写入场景或历史导出。</p>
      </>}
    </div>
  </Modal>;
}
