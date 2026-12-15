import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, App as AntApplication, Button, Checkbox, Empty, Input, Modal, Select, Space, Table, Tag } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  CheckCircleOutlined,
  CodeOutlined,
  LinkOutlined,
  PlusOutlined,
  ReloadOutlined,
  SyncOutlined
} from '@ant-design/icons';
import type {
  DesktopConnectionProfile,
  PlatformAssetSyncPreview,
  PlatformAssetSyncPreviewItem,
  PlatformAssetSyncResult,
  RemoteProjectAssetKind,
  RemoteProjectSummary
} from '@shared/publish';
import type { Id } from '@shared/types';
import { bridge, commitLoadedScene, reloadProject, unwrap, useAppStore } from '../../store/app';
import { errorText } from './types';

export interface SyncFromPlatformModalProps {
  open: boolean;
  projectId: Id;
  projectName: string;
  onClose(): void;
}

const remoteKindLabels: Record<RemoteProjectAssetKind, string> = {
  model: '三维模型',
  script: '参数脚本',
  combo: '组合模型',
  environment: '环境模型',
  skybox: '天空盒',
  image: '图片素材'
};

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

export function SyncFromPlatformModal({ open, projectId, projectName, onClose }: SyncFromPlatformModalProps) {
  const { message } = AntApplication.useApp();
  const dirty = useAppStore((state) => state.dirty);
  const readOnly = useAppStore((state) => Boolean(state.session?.readOnly));

  const [connections, setConnections] = useState<DesktopConnectionProfile[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<string>('');
  const [addingConnection, setAddingConnection] = useState(false);
  const [newConnName, setNewConnName] = useState('本地数据中台');
  const [newConnUrl, setNewConnUrl] = useState('http://127.0.0.1:8080');
  const [savingConn, setSavingConn] = useState(false);

  const [remoteProjects, setRemoteProjects] = useState<RemoteProjectSummary[]>([]);
  const [remoteProjectId, setRemoteProjectId] = useState<string>('');
  const [loadingProjects, setLoadingProjects] = useState(false);

  const [preview, setPreview] = useState<PlatformAssetSyncPreview | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [selectedAssetIds, setSelectedAssetIds] = useState<string[]>([]);
  const [includeBoundScripts, setIncludeBoundScripts] = useState(true);
  const [upgradeScenesToLatest, setUpgradeScenesToLatest] = useState(true);
  const [onlyModelsAndScripts, setOnlyModelsAndScripts] = useState(false);

  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [syncResult, setSyncResult] = useState<PlatformAssetSyncResult | null>(null);

  const loadConnections = useCallback(async () => {
    setError(null);
    try {
      const list = unwrap(await bridge().publish.listConnections());
      setConnections(list);
      if (list.length > 0) {
        const preferred = list.find((item) => Boolean(item.lastVerifiedAt)) ?? list[0];
        setSelectedProfileId((prev) => (prev && list.some((c) => c.profileId === prev) ? prev : preferred.profileId));
        setAddingConnection(false);
      } else {
        setSelectedProfileId('');
        setAddingConnection(true);
      }
    } catch (err) {
      setError(errorText(err));
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setSyncResult(null);
    setPreview(null);
    setSelectedAssetIds([]);
    void loadConnections();
  }, [open, loadConnections]);

  const loadRemoteProjects = useCallback(
    async (profileId: string) => {
      if (!profileId) return;
      setLoadingProjects(true);
      setError(null);
      setPreview(null);
      try {
        const [projects, binding] = await Promise.all([
           bridge().publish.listRemoteProjects(profileId).then(unwrap),
          bridge().publish.getProjectBinding(projectId, profileId).then(unwrap).catch(() => null)
        ]);
        setRemoteProjects(projects);
        if (binding && projects.some((p) => p.id.toLowerCase() === binding.remoteProjectId.toLowerCase())) {
          setRemoteProjectId(binding.remoteProjectId);
        } else if (projects.length > 0) {
          const sameName = projects.find((p) => p.name.trim() === projectName.trim());
          setRemoteProjectId(sameName ? sameName.id : projects[0].id);
        } else {
          setRemoteProjectId('');
        }
      } catch (err) {
        setRemoteProjects([]);
        setRemoteProjectId('');
        setError(errorText(err));
      } finally {
        setLoadingProjects(false);
      }
    },
    [projectId, projectName]
  );

  useEffect(() => {
    if (!open || !selectedProfileId) return;
    void loadRemoteProjects(selectedProfileId);
  }, [open, selectedProfileId, loadRemoteProjects]);

  const loadPreview = useCallback(
    async (profileId: string, targetRemoteProjectId: string) => {
      if (!profileId || !targetRemoteProjectId) return;
      setLoadingPreview(true);
      setError(null);
      try {
        const report = unwrap(await bridge().publish.previewAssetSync(projectId, profileId, targetRemoteProjectId));
        setPreview(report);
        // 默认自动勾选全部“新增”与“有新版本”的资源
        const changedIds = report.items
          .filter((item) => item.action === 'create' || item.action === 'update')
          .map((item) => item.remote.id);
        setSelectedAssetIds(changedIds);
      } catch (err) {
        setPreview(null);
        setError(errorText(err));
      } finally {
        setLoadingPreview(false);
      }
    },
    [projectId]
  );

  useEffect(() => {
    if (!open || !selectedProfileId || !remoteProjectId) return;
    void loadPreview(selectedProfileId, remoteProjectId);
  }, [open, selectedProfileId, remoteProjectId, loadPreview]);

  async function handleSaveConnection() {
    if (!newConnName.trim() || !newConnUrl.trim()) {
      setError('请填写中台连接名称与服务地址。');
      return;
    }
    setSavingConn(true);
    setError(null);
    try {
      const saved = unwrap(
        await bridge().publish.saveConnection({
          name: newConnName.trim(),
          baseUrl: newConnUrl.trim()
        })
      );
      const list = unwrap(await bridge().publish.listConnections());
      setConnections(list);
      setSelectedProfileId(saved.profileId);
      setAddingConnection(false);
      void message.success(`已保存中台连接「${saved.name}」`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSavingConn(false);
    }
  }

  const displayedItems = useMemo(() => {
    if (!preview) return [];
    if (!onlyModelsAndScripts) return preview.items;
    return preview.items.filter(
      (item) => item.remote.kind === 'model' || item.remote.kind === 'combo' || item.remote.kind === 'script'
    );
  }, [preview, onlyModelsAndScripts]);

  const changedCount = useMemo(
    () => (preview ? preview.items.filter((i) => i.action !== 'unchanged').length : 0),
    [preview]
  );

  async function handleExecuteSync() {
    if (!selectedProfileId || !remoteProjectId || syncing) return;
    if (dirty) {
      setError('当前场景存在未保存的修改，请先关闭弹窗并保存当前场景后再执行同步。');
      return;
    }
    if (readOnly) {
      setError('当前本地项目处于只读模式，无法写入同步资源。');
      return;
    }
    if (selectedAssetIds.length === 0) {
      setError('请至少勾选一项要同步的模型或参数脚本资源。');
      return;
    }
    setSyncing(true);
    setError(null);
    try {
      const result = unwrap(
        await bridge().publish.syncAssets({
          projectId,
          profileId: selectedProfileId,
          remoteProjectId,
          assetIds: selectedAssetIds,
          includeBoundScripts,
          upgradeScenesToLatest
        })
      );
      setSyncResult(result);

      // 刷新项目资源列表，若当前正在编辑或预览某个场景，热重载最新场景以立即呈现最新三维模型与最新脚本
      await reloadProject();
      const activeState = useAppStore.getState();
      if (
        activeState.scene &&
        activeState.session?.project.projectId === projectId &&
        (activeState.page === 'editor' || activeState.page === 'preview')
      ) {
        const freshScene = unwrap(await bridge().scenes.load(projectId, activeState.scene.sceneId));
        await commitLoadedScene(freshScene);
      }

      await loadPreview(selectedProfileId, remoteProjectId);
      void message.success(
        `同步完成：新增 ${result.createdCount} 项、更新 ${result.updatedCount} 项` +
          (result.upgradedSceneCount > 0 ? `，已自动升级 ${result.upgradedSceneCount} 个场景至最新模型与脚本` : '')
      );
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSyncing(false);
    }
  }

  const columns: ColumnsType<PlatformAssetSyncPreviewItem> = [
    {
      title: '资源名称',
      key: 'name',
      render: (_, row) => (
        <div>
          <strong>{row.remote.name}</strong>
          <div style={{ fontSize: 12, opacity: 0.72 }}>{row.remote.fileName} · {formatByteSize(row.remote.byteSize)}</div>
        </div>
      )
    },
    {
      title: '类型 / 版本',
      key: 'kind',
      width: 150,
      render: (_, row) => (
        <Space size={4} wrap>
          <Tag color={row.remote.kind === 'script' ? 'purple' : 'blue'} icon={row.remote.kind === 'script' ? <CodeOutlined /> : undefined}>
            {remoteKindLabels[row.remote.kind]}
          </Tag>
          <Tag>v{row.remote.revision}</Tag>
        </Space>
      )
    },
    {
      title: '关联参数脚本',
      key: 'boundScript',
      width: 190,
      render: (_, row) =>
        row.remote.boundScriptAssetId ? (
          <Tag color="purple" icon={<LinkOutlined />}>
            {row.remoteBoundScriptName ?? row.remote.boundScriptAssetId.slice(0, 8)}
          </Tag>
        ) : (
          <span style={{ opacity: 0.45 }}>—</span>
        )
    },
    {
      title: '本地对比状态',
      key: 'status',
      width: 220,
      render: (_, row) => (
        <div>
          {row.action === 'create' ? (
            <Tag color="success">新增资源</Tag>
          ) : row.action === 'update' ? (
            <Tag color="warning">可升级新版本</Tag>
          ) : (
            <Tag icon={<CheckCircleOutlined />}>已是最新</Tag>
          )}
          <div style={{ fontSize: 12, opacity: 0.78, marginTop: 2 }}>{row.reason}</div>
        </div>
      )
    }
  ];

  return (
    <Modal
      open={open}
      title={`从数据中台同步模型与参数脚本 · ${projectName}`}
      width={880}
      closable={!syncing}
      keyboard={!syncing}
      mask={{ closable: false }}
      onCancel={() => {
        if (!syncing) onClose();
      }}
      footer={
        <Space>
          <Button disabled={syncing} onClick={onClose}>关闭</Button>
          <Button
            type="primary"
            icon={<SyncOutlined />}
            loading={syncing}
            disabled={readOnly || dirty || !selectedProfileId || !remoteProjectId || selectedAssetIds.length === 0}
            onClick={() => void handleExecuteSync()}
          >
            同步所选资源 ({selectedAssetIds.length})
          </Button>
        </Space>
      }
      destroyOnHidden
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {dirty && (
          <Alert
            type="warning"
            showIcon
            title="当前场景有未保存的修改"
            description="为防止覆盖内存中的编辑草稿，请先关闭此窗口并点击「保存」场景，然后再从中台同步最新模型与脚本。"
          />
        )}
        {readOnly && (
          <Alert type="info" showIcon title="当前项目为只读模式，仅可查看中台资源对比状态。" />
        )}
        {error && <Alert type="error" showIcon title="同步提示" description={error} />}

        {syncResult && (
          <Alert
            type="success"
            showIcon
            title={`同步成功：新增 ${syncResult.createdCount} 项，升级更新 ${syncResult.updatedCount} 项，已是最新 ${syncResult.unchangedCount} 项`}
            description={
              syncResult.upgradedSceneCount > 0
                ? `已自动将 ${syncResult.upgradedSceneCount} 个项目场景升级至最新资源（共替换 ${syncResult.upgradedEntityCount} 个模型实例、更新/挂载 ${syncResult.upgradedScriptCount} 处参数脚本）。`
                : '本地资源清单已更新至中台最新版本。'
            }
          />
        )}

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 10, alignItems: 'end' }}>
          <div>
            <div style={{ fontSize: 12, marginBottom: 4, fontWeight: 500 }}>数据中台连接</div>
            <Space.Compact style={{ width: '100%' }}>
              <Select
                style={{ width: '100%' }}
                placeholder="选择已保存的中台服务"
                value={selectedProfileId || undefined}
                disabled={syncing}
                options={connections.map((c) => ({
                  value: c.profileId,
                  label: `${c.name} (${c.baseUrl})`
                }))}
                onChange={(val) => setSelectedProfileId(val)}
              />
              <Button icon={<PlusOutlined />} disabled={syncing} onClick={() => setAddingConnection((v) => !v)}>
                新建连接
              </Button>
            </Space.Compact>
          </div>

          <div>
            <div style={{ fontSize: 12, marginBottom: 4, fontWeight: 500 }}>目标中台项目</div>
            <Select
              style={{ width: '100%' }}
              placeholder="选择要拉取资源的中台项目"
              loading={loadingProjects}
              value={remoteProjectId || undefined}
              disabled={syncing || !selectedProfileId}
              showSearch={{ optionFilterProp: 'label' }}
              options={remoteProjects.map((p) => ({
                value: p.id,
                label: `${p.name} (${p.code})`
              }))}
              onChange={(val) => setRemoteProjectId(val)}
            />
          </div>

          <Button
            icon={<ReloadOutlined />}
            loading={loadingPreview}
            disabled={syncing || !selectedProfileId || !remoteProjectId}
            onClick={() => void loadPreview(selectedProfileId, remoteProjectId)}
          >
            刷新对比
          </Button>
        </div>

        {addingConnection && (
          <div style={{ padding: 12, border: '1px solid rgba(128,128,128,0.25)', borderRadius: 8 }}>
            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8 }}>新增数据中台连接</div>
            <div style={{ display: 'grid', gridTemplateColumns: '180px 1fr auto auto', gap: 8 }}>
              <Input
                placeholder="连接名称"
                value={newConnName}
                disabled={savingConn}
                onChange={(e) => setNewConnName(e.target.value)}
              />
              <Input
                placeholder="http://127.0.0.1:8080"
                value={newConnUrl}
                disabled={savingConn}
                onChange={(e) => setNewConnUrl(e.target.value)}
              />
              <Button type="primary" loading={savingConn} onClick={() => void handleSaveConnection()}>
                保存连接
              </Button>
              {connections.length > 0 && (
                <Button disabled={savingConn} onClick={() => setAddingConnection(false)}>取消</Button>
              )}
            </div>
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <Space wrap>
            <Checkbox checked={onlyModelsAndScripts} disabled={syncing} onChange={(e) => setOnlyModelsAndScripts(e.target.checked)}>
              仅显示模型与参数脚本
            </Checkbox>
            <Checkbox checked={includeBoundScripts} disabled={syncing} onChange={(e) => setIncludeBoundScripts(e.target.checked)}>
              同步模型时自动连带同步关联的参数脚本
            </Checkbox>
            <Checkbox checked={upgradeScenesToLatest} disabled={syncing} onChange={(e) => setUpgradeScenesToLatest(e.target.checked)}>
              <strong>场景内自动使用最新的模型和脚本</strong>（保留已有兼容变形参数）
            </Checkbox>
          </Space>
          {preview && (
            <Space size={6}>
              <Button
                size="small"
                disabled={syncing || changedCount === 0}
                onClick={() =>
                  setSelectedAssetIds(
                    preview.items.filter((i) => i.action !== 'unchanged').map((i) => i.remote.id)
                  )
                }
              >
                勾选全部变更 ({changedCount})
              </Button>
              <Button
                size="small"
                disabled={syncing || displayedItems.length === 0}
                onClick={() => setSelectedAssetIds(displayedItems.map((i) => i.remote.id))}
              >
                全选列表 ({displayedItems.length})
              </Button>
            </Space>
          )}
        </div>

        <Table<PlatformAssetSyncPreviewItem>
          size="small"
          rowKey={(row) => row.remote.id}
          loading={loadingPreview}
          columns={columns}
          dataSource={displayedItems}
          pagination={{ pageSize: 8, showSizeChanger: false }}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={remoteProjectId ? '该中台项目资源中心暂无模型或参数脚本' : '请先连接并选择数据中台项目'}
              />
            )
          }}
          rowSelection={{
            selectedRowKeys: selectedAssetIds,
            onChange: (keys) => {
              const nextIds = new Set(keys.map(String));
              if (includeBoundScripts && preview) {
                for (const item of preview.items) {
                  if (nextIds.has(item.remote.id) && item.remote.boundScriptAssetId) {
                    nextIds.add(item.remote.boundScriptAssetId);
                  }
                }
              }
              setSelectedAssetIds([...nextIds]);
            }
          }}
        />
      </div>
    </Modal>
  );
}
