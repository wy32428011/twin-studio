import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  App as AntApplication,
  Button,
  Checkbox,
  Descriptions,
  Divider,
  Empty,
  Input,
  Modal,
  Progress,
  Radio,
  Select,
  Space,
  Spin,
  Steps,
  Tag,
  Tooltip
} from 'antd';
import {
  CheckCircleOutlined,
  CloudUploadOutlined,
  DeleteOutlined,
  ExportOutlined,
  PlusOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined
} from '@ant-design/icons';
import type { DashboardSummary } from '@shared/bridge';
import {
  PUBLISH_ERROR_CODES,
  isValidPlatformBaseUrl,
  type DesktopConnectionProfile,
  type DesktopConnectionTestResult,
  type DesktopProjectBinding,
  type PublishOptions,
  type PublishPreflightReport,
  type PublishProgress,
  type PublishReceipt,
  type RemoteProjectSummary
} from '@shared/publish';
import type { Id, SceneListItem } from '@shared/types';
import { BridgeError, bridge, unwrap } from '../../store/app';
import { formatBytes } from '../editor/SceneSettingsModal';
import { errorText } from './types';

export interface PublishToPlatformModalProps {
  open: boolean;
  projectId: Id;
  projectName: string;
  scenes: SceneListItem[];
  defaultSceneId: Id | null;
  onClose(): void;
}

const DEFAULT_OPTIONS: PublishOptions = {
  includeMqttBindings: false,
  includeBake: true,
  includeEditorDxf: false,
  includeModelScripts: false,
  dashboardPolicy: 'strict-static',
  syncToDrafts: false,
  activateOnCommit: true,
  accessScope: 'project_members'
};

function formatByteSize(bytes: number): string {
  return formatBytes(BigInt(Math.max(0, Math.round(bytes))));
}

function phaseLabel(phase: PublishProgress['phase'] | 'idle'): string {
  switch (phase) {
    case 'preflighting': return '本地冻结与指纹校验';
    case 'initializing': return '初始化会话与秒传比对';
    case 'uploading': return '4 MiB 流式分块上传';
    case 'validating': return '中台跨文档安全校验';
    case 'committing': return '原子提交（不可取消）';
    case 'completed': return '发布完成';
    case 'cancelled': return '已取消';
    case 'error': return '发布失败';
    default: return '准备就绪';
  }
}

function suggestProjectCode(projectName: string): string {
  const ascii = projectName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 20);
  const suffix = Math.random().toString(36).slice(2, 6);
  return /^[a-z]/.test(ascii) ? `${ascii}-${suffix}`.slice(0, 32) : `twin-${ascii || 'proj'}-${suffix}`.slice(0, 32);
}

export function PublishToPlatformModal({
  open,
  projectId,
  projectName,
  scenes,
  defaultSceneId,
  onClose
}: PublishToPlatformModalProps) {
  const { message } = AntApplication.useApp();

  // Wizard step: 0 连接与项目, 1 范围与选项, 2 预检与差异, 3 上传与回执
  const [step, setStep] = useState(0);

  // Step 0: Connections & Remote Projects
  const [profiles, setProfiles] = useState<DesktopConnectionProfile[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<Id | null>(null);
  const [loadingProfiles, setLoadingProfiles] = useState(false);
  const [addingConnection, setAddingConnection] = useState(false);
  const [newConnName, setNewConnName] = useState('');
  const [newConnUrl, setNewConnUrl] = useState('http://127.0.0.1:8080');
  const [savingConn, setSavingConn] = useState(false);

  const [testingConn, setTestingConn] = useState(false);
  const [testResult, setTestResult] = useState<DesktopConnectionTestResult | null>(null);

  const [remoteProjects, setRemoteProjects] = useState<RemoteProjectSummary[]>([]);
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [selectedRemoteProjectId, setSelectedRemoteProjectId] = useState<Id | null>(null);
  const [binding, setBinding] = useState<DesktopProjectBinding | null>(null);
  const [useResume, setUseResume] = useState(true);

  const [creatingProject, setCreatingProject] = useState(false);
  const [newProjName, setNewProjName] = useState('');
  const [newProjCode, setNewProjCode] = useState('');
  const [newProjCategory, setNewProjCategory] = useState<'factory' | 'water' | 'energy'>('factory');
  const [newProjDesc, setNewProjDesc] = useState('');
  const [submittingNewProj, setSubmittingNewProj] = useState(false);

  // Step 1: Scope & Options
  const [selectedSceneIds, setSelectedSceneIds] = useState<Id[]>([]);
  const [entrySceneId, setEntrySceneId] = useState<Id | null>(null);
  const [localDashboards, setLocalDashboards] = useState<DashboardSummary[]>([]);
  const [selectedDashboardIds, setSelectedDashboardIds] = useState<Id[]>([]);
  const [versionName, setVersionName] = useState('');
  const [remark, setRemark] = useState('');
  const [options, setOptions] = useState<PublishOptions>(DEFAULT_OPTIONS);

  // Step 2: Preflight
  const [preflightLoading, setPreflightLoading] = useState(false);
  const [preflightError, setPreflightError] = useState<string | null>(null);
  const [preflightReport, setPreflightReport] = useState<PublishPreflightReport | null>(null);

  // Step 3: Publish Execution & Receipt
  const [publishing, setPublishing] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [progress, setProgress] = useState<PublishProgress | null>(null);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<PublishReceipt | null>(null);

  const activeOperationRef = useRef<{ projectId: Id; operationId: Id } | null>(null);
  const cancelRequestedRef = useRef(false);
  const wasOpenRef = useRef(false);

  const selectedProfile = profiles.find((item) => item.profileId === selectedProfileId) ?? null;
  const selectedRemoteProject = remoteProjects.find((item) => item.id === selectedRemoteProjectId) ?? null;
  const canCloseModal = !publishing;

  const loadRemoteStateForProfile = useCallback(
    async (profileId: Id) => {
      setTestingConn(true);
      setLoadingProjects(true);
      setTestResult(null);
      setRemoteProjects([]);
      setBinding(null);
      try {
        const test = unwrap(await bridge().publish.testConnection({ profileId }));
        setTestResult(test);
        if (test.ok) {
          const [projectsList, projectBinding] = await Promise.all([
            bridge().publish.listRemoteProjects(profileId).then(unwrap),
            bridge().publish.getProjectBinding(projectId, profileId).then(unwrap)
          ]);
          setRemoteProjects(projectsList);
          setBinding(projectBinding);
          setUseResume(Boolean(projectBinding?.resumableSession));
          if (
            projectBinding &&
            projectsList.some((p) => p.id.toLowerCase() === projectBinding.remoteProjectId.toLowerCase() && p.status !== 'archived')
          ) {
            setSelectedRemoteProjectId(projectBinding.remoteProjectId);
          } else {
            const firstActive = projectsList.find((p) => p.status !== 'archived');
            setSelectedRemoteProjectId(firstActive ? firstActive.id : null);
          }
        }
      } catch (error) {
        void message.error(errorText(error));
      } finally {
        setTestingConn(false);
        setLoadingProjects(false);
      }
    },
    [message, projectId]
  );

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      const allSceneIds = scenes.map((item) => item.sceneId);
      const initialEntry = defaultSceneId && allSceneIds.includes(defaultSceneId)
        ? defaultSceneId
        : allSceneIds[0] ?? null;

      setStep(0);
      setSelectedSceneIds(allSceneIds);
      setEntrySceneId(initialEntry);
      setSelectedDashboardIds([]);
      setVersionName('');
      setRemark('');
      setOptions(DEFAULT_OPTIONS);
      setPreflightReport(null);
      setPreflightError(null);
      setProgress(null);
      setPublishError(null);
      setReceipt(null);
      setAddingConnection(false);
      setCreatingProject(false);
      setNewProjName(projectName.slice(0, 50));
      setNewProjCode(suggestProjectCode(projectName));
      setNewProjDesc('');

      setLoadingProfiles(true);
      void Promise.all([
        bridge().publish.listConnections().then(unwrap),
        bridge().dashboards.list(projectId).then(unwrap).catch(() => [] as DashboardSummary[])
      ])
        .then(([conns, dashes]) => {
          setProfiles(conns);
          setLocalDashboards(dashes);
          const initialId = conns[0]?.profileId ?? null;
          setSelectedProfileId(initialId);
          if (initialId) {
            void loadRemoteStateForProfile(initialId);
          }
        })
        .catch((error: unknown) => {
          void message.error(`无法初始化发布向导：${errorText(error)}`);
        })
        .finally(() => setLoadingProfiles(false));
    }
    wasOpenRef.current = open;
  }, [open, scenes, defaultSceneId, projectId, projectName, loadRemoteStateForProfile, message]);

  useEffect(() => {
    if (!publishing) return;
    const preventReload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', preventReload);
    return () => window.removeEventListener('beforeunload', preventReload);
  }, [publishing]);

  async function handleSelectProfile(profileId: Id) {
    setSelectedProfileId(profileId);
    setSelectedRemoteProjectId(null);
    await loadRemoteStateForProfile(profileId);
  }

  async function handleSaveConnection() {
    const cleanName = newConnName.trim();
    const cleanUrl = newConnUrl.trim();
    if (!cleanName) {
      void message.warning('请输入连接名称');
      return;
    }
    if (!isValidPlatformBaseUrl(cleanUrl)) {
      void message.warning('请输入有效的 http:// 或 https:// 中台地址（不含账号密码、查询参数或锚点）');
      return;
    }
    setSavingConn(true);
    try {
      const saved = unwrap(await bridge().publish.saveConnection({ name: cleanName, baseUrl: cleanUrl }));
      const next = unwrap(await bridge().publish.listConnections());
      setProfiles(next);
      setSelectedProfileId(saved.profileId);
      setAddingConnection(false);
      setNewConnName('');
      void message.success(`已保存中台连接「${saved.name}」`);
      await loadRemoteStateForProfile(saved.profileId);
    } catch (error) {
      void message.error(errorText(error));
    } finally {
      setSavingConn(false);
    }
  }

  async function handleTestCustomUrl() {
    const cleanUrl = newConnUrl.trim();
    if (!isValidPlatformBaseUrl(cleanUrl)) {
      void message.warning('请输入有效的 http:// 或 https:// 中台地址');
      return;
    }
    setTestingConn(true);
    try {
      const result = unwrap(await bridge().publish.testConnection({ baseUrl: cleanUrl }));
      setTestResult(result);
      if (result.ok) {
        void message.success(`连接测试通过（${result.latencyMs} ms）`);
      } else {
        void message.warning(result.message ?? '连接测试未通过');
      }
    } catch (error) {
      void message.error(errorText(error));
    } finally {
      setTestingConn(false);
    }
  }

  async function handleRemoveConnection(profileId: Id) {
    try {
      unwrap(await bridge().publish.removeConnection(profileId));
      const next = unwrap(await bridge().publish.listConnections());
      setProfiles(next);
      const fallback = next[0]?.profileId ?? null;
      setSelectedProfileId(fallback);
      setTestResult(null);
      setRemoteProjects([]);
      setSelectedRemoteProjectId(null);
      setBinding(null);
      if (fallback) await loadRemoteStateForProfile(fallback);
      void message.success('已移除中台连接');
    } catch (error) {
      void message.error(errorText(error));
    }
  }

  async function handleCreateRemoteProject() {
    if (!selectedProfileId) return;
    const name = newProjName.trim();
    const code = newProjCode.trim();
    if (!name || !/^[A-Za-z][A-Za-z0-9_-]{2,31}$/.test(code)) {
      void message.warning('请输入项目名称与合规编码（3-32 位，字母开头，仅含字母数字下划线或连字符）');
      return;
    }
    setSubmittingNewProj(true);
    try {
      const created = unwrap(
        await bridge().publish.createRemoteProject(selectedProfileId, {
          name,
          code,
          category: newProjCategory,
          description: newProjDesc.trim()
        })
      );
      const list = unwrap(await bridge().publish.listRemoteProjects(selectedProfileId));
      setRemoteProjects(list);
      setSelectedRemoteProjectId(created.id);
      setCreatingProject(false);
      void message.success(`已在中台创建项目「${created.name}」`);
    } catch (error) {
      void message.error(errorText(error));
    } finally {
      setSubmittingNewProj(false);
    }
  }

  async function handleDiscardResume() {
    if (!selectedProfileId) return;
    try {
      unwrap(await bridge().publish.discardResume(projectId, selectedProfileId));
      setBinding((prev) => (prev ? { ...prev, resumableSession: null } : null));
      setUseResume(false);
      void message.success('已丢弃断点续传会话，本次发布将从头发起');
    } catch (error) {
      void message.error(errorText(error));
    }
  }

  const runPreflight = useCallback(async () => {
    if (!selectedProfileId || !selectedRemoteProjectId || !entrySceneId || !selectedSceneIds.length) return;
    setPreflightLoading(true);
    setPreflightError(null);
    setPreflightReport(null);
    try {
      const report = unwrap(
        await bridge().publish.preflight({
          projectId,
          profileId: selectedProfileId,
          remoteProjectId: selectedRemoteProjectId,
          sceneIds: selectedSceneIds,
          entrySceneId,
          dashboardIds: selectedDashboardIds,
          versionName: versionName.trim(),
          remark: remark.trim(),
          options
        })
      );
      setPreflightReport(report);
    } catch (error) {
      setPreflightError(errorText(error));
    } finally {
      setPreflightLoading(false);
    }
  }, [
    selectedProfileId,
    selectedRemoteProjectId,
    entrySceneId,
    selectedSceneIds,
    projectId,
    selectedDashboardIds,
    versionName,
    remark,
    options
  ]);

  async function goToPreflight() {
    setStep(2);
    await runPreflight();
  }

  async function startPublish(resumeMode = useResume) {
    if (!selectedProfileId || !selectedRemoteProjectId || !entrySceneId || !selectedSceneIds.length || !preflightReport) return;
    if (activeOperationRef.current) return;

    const operationId = crypto.randomUUID();
    const task = { projectId, operationId };
    activeOperationRef.current = task;
    cancelRequestedRef.current = false;

    setStep(3);
    setPublishing(true);
    setCancelling(false);
    setPublishError(null);
    setReceipt(null);
    setProgress({
      operationId,
      projectId,
      phase: 'preflighting',
      completedBytes: 0,
      totalBytes: preflightReport.totalBytes,
      skippedBytes: 0,
      completedChunks: 0,
      totalChunks: preflightReport.chunkCount,
      cancellable: true,
      message: '正在启动发布任务…'
    });

    let unsubscribe = () => {};
    try {
      unsubscribe = bridge().publish.onProgress((nextProgress) => {
        if (activeOperationRef.current !== task || nextProgress.operationId !== task.operationId) return;
        setProgress(nextProgress);
      });

      const result = unwrap(
        await bridge().publish.start({
          operationId,
          projectId,
          profileId: selectedProfileId,
          remoteProjectId: selectedRemoteProjectId,
          sceneIds: selectedSceneIds,
          entrySceneId,
          dashboardIds: selectedDashboardIds,
          versionName: versionName.trim(),
          remark: remark.trim(),
          options,
          expectedProjectRevision: preflightReport.remoteProjectRevision,
          ...(resumeMode && binding?.resumableSession ? { resumeSessionId: binding.resumableSession.sessionId } : {})
        })
      );
      setReceipt(result);
      void message.success(`已成功发布版本 v${result.release.version}`);
    } catch (error) {
      if (error instanceof BridgeError && error.code === PUBLISH_ERROR_CODES.PUBLISH_CANCELLED) {
        setPublishError('发布已取消，本地项目未修改。');
      } else {
        setPublishError(errorText(error));
      }
    } finally {
      unsubscribe();
      try {
        unwrap(await bridge().publish.acknowledge(task.projectId, task.operationId));
      } catch {
        // 忽略确认清理失败，避免覆盖主状态
      }
      if (activeOperationRef.current === task) {
        activeOperationRef.current = null;
        cancelRequestedRef.current = false;
        setCancelling(false);
        setPublishing(false);
      }
    }
  }

  async function cancelPublish() {
    const task = activeOperationRef.current;
    if (!task || cancelRequestedRef.current) return;
    cancelRequestedRef.current = true;
    setCancelling(true);
    try {
      const outcome = unwrap(await bridge().publish.cancel(task.projectId, task.operationId));
      if (activeOperationRef.current !== task) return;
      if (outcome === 'committing') {
        cancelRequestedRef.current = false;
        setCancelling(false);
        void message.warning('已进入不可取消的原子提交阶段，请等待中台落库完成。');
      } else if (outcome === 'requested') {
        setProgress((prev) => (prev ? { ...prev, message: '正在取消发布并清理中台暂存会话…' } : prev));
      }
    } catch (error) {
      if (activeOperationRef.current === task) {
        cancelRequestedRef.current = false;
        setCancelling(false);
        void message.error(errorText(error));
      }
    }
  }

  async function openReleaseInBrowser() {
    if (!receipt || !selectedProfileId) return;
    try {
      unwrap(await bridge().publish.openReleaseUrl(selectedProfileId, receipt.webPreviewPath));
    } catch (error) {
      void message.error(errorText(error));
    }
  }

  const canNextFromStep0 = Boolean(
    selectedProfileId &&
    testResult?.ok &&
    selectedRemoteProject &&
    selectedRemoteProject.status !== 'archived'
  );
  const canNextFromStep1 = Boolean(selectedSceneIds.length > 0 && entrySceneId && selectedSceneIds.includes(entrySceneId));
  const percent = progress && progress.totalBytes > 0
    ? Math.min(100, Math.round((progress.completedBytes / progress.totalBytes) * 100))
    : progress?.phase === 'completed'
      ? 100
      : 0;

  const renderFooter = () => {
    if (step === 0) {
      return (
        <Space>
          <Button onClick={onClose}>取消</Button>
          <Button type="primary" disabled={!canNextFromStep0} onClick={() => setStep(1)}>
            下一步：选择发布范围
          </Button>
        </Space>
      );
    }
    if (step === 1) {
      return (
        <Space>
          <Button onClick={() => setStep(0)}>上一步</Button>
          <Button type="primary" disabled={!canNextFromStep1} onClick={() => void goToPreflight()}>
            下一步：执行本地预检
          </Button>
        </Space>
      );
    }
    if (step === 2) {
      return (
        <Space>
          <Button disabled={preflightLoading} onClick={() => setStep(1)}>
            上一步
          </Button>
          <Button icon={<ReloadOutlined />} loading={preflightLoading} onClick={() => void runPreflight()}>
            重新预检
          </Button>
          <Button
            type="primary"
            icon={<CloudUploadOutlined />}
            disabled={preflightLoading || !preflightReport?.canPublish}
            onClick={() => void startPublish(useResume)}
          >
            开始发布
          </Button>
        </Space>
      );
    }
    if (publishing) {
      const locked = cancelling || !progress?.cancellable || progress.phase === 'committing';
      return (
        <Space>
          <Button danger loading={cancelling} disabled={locked} onClick={() => void cancelPublish()}>
            {progress?.phase === 'committing' ? '原子提交中（不可取消）' : '取消发布'}
          </Button>
        </Space>
      );
    }
    if (receipt) {
      return (
        <Space>
          <Button onClick={onClose}>完成并关闭</Button>
          <Button type="primary" icon={<ExportOutlined />} onClick={() => void openReleaseInBrowser()}>
            在中台浏览器打开 3D 预览
          </Button>
        </Space>
      );
    }
    return (
      <Space>
        <Button onClick={() => setStep(2)}>返回预检</Button>
        <Button type="primary" icon={<ReloadOutlined />} onClick={() => void startPublish(true)}>
          断点续传 / 重试
        </Button>
        <Button onClick={onClose}>关闭</Button>
      </Space>
    );
  };

  return (
    <Modal
      title="发布到 Go 数据中台"
      open={open}
      width={780}
      onCancel={() => {
        if (canCloseModal) onClose();
      }}
      closable={canCloseModal}
      mask={{ closable: canCloseModal }}
      keyboard={canCloseModal}
      footer={renderFooter()}
      destroyOnHidden
    >
      <div className="publish-wizard">
        <Steps
          size="small"
          current={step}
          items={[
            { title: '中台连接与项目' },
            { title: '发布范围与选项' },
            { title: '本地预检与差异' },
            { title: '流式上传与回执' }
          ]}
        />

        {step === 0 && (
          <div className="publish-step-body">
            <div className="publish-section">
              <div className="publish-section-header">
                <strong>目标中台服务地址（一体化内部免鉴权直连，支持任意 HTTP / HTTPS）</strong>
                <Space size="small">
                  <Button
                    size="small"
                    icon={<PlusOutlined />}
                    onClick={() => {
                      setAddingConnection((v) => !v);
                      setNewConnName('');
                      setNewConnUrl('http://127.0.0.1:8080');
                    }}
                  >
                    {addingConnection ? '收起添加' : '添加连接'}
                  </Button>
                </Space>
              </div>

              {loadingProfiles ? (
                <Spin />
              ) : (
                <div className="publish-row">
                  <Select
                    aria-label="选择中台连接"
                    style={{ flex: 1 }}
                    value={selectedProfileId ?? undefined}
                    placeholder="选择已保存的中台地址"
                    onChange={(value: Id) => void handleSelectProfile(value)}
                    options={profiles.map((p) => ({
                      value: p.profileId,
                      label: `${p.name}（${p.baseUrl}）`
                    }))}
                  />
                  <Button
                    icon={<ReloadOutlined />}
                    loading={testingConn}
                    disabled={!selectedProfileId}
                    onClick={() => selectedProfileId && void loadRemoteStateForProfile(selectedProfileId)}
                  >
                    测试连接
                  </Button>
                  {selectedProfile && profiles.length > 1 && (
                    <Tooltip title="移除此中台地址">
                      <Button
                        danger
                        icon={<DeleteOutlined />}
                        aria-label="移除当前连接"
                        onClick={() => void handleRemoveConnection(selectedProfile.profileId)}
                      />
                    </Tooltip>
                  )}
                </div>
              )}

              {addingConnection && (
                <div className="publish-subcard">
                  <div className="publish-grid-2">
                    <div>
                      <label className="field-label" htmlFor="publish-conn-name">连接名称</label>
                      <Input
                        id="publish-conn-name"
                        maxLength={80}
                        placeholder="如：工厂内网中台 / 公网演示中台"
                        value={newConnName}
                        onChange={(e) => setNewConnName(e.target.value)}
                      />
                    </div>
                    <div>
                      <label className="field-label" htmlFor="publish-conn-url">中台地址（支持 http:// 与 https://）</label>
                      <Input
                        id="publish-conn-url"
                        maxLength={500}
                        placeholder="http://192.168.10.25:8080 或 https://twin.example.com"
                        value={newConnUrl}
                        onChange={(e) => setNewConnUrl(e.target.value)}
                      />
                    </div>
                  </div>
                  <div className="publish-inline-actions">
                    <Button size="small" loading={testingConn} onClick={() => void handleTestCustomUrl()}>
                      测试地址
                    </Button>
                    <Button size="small" type="primary" loading={savingConn} onClick={() => void handleSaveConnection()}>
                      保存并选中
                    </Button>
                  </div>
                </div>
              )}

              {testResult && (
                <Alert
                  type={testResult.ok ? 'success' : 'error'}
                  showIcon
                  title={
                    <Space size="small" wrap>
                      <span>{testResult.ok ? `中台直连已就绪（${testResult.latencyMs} ms）` : '中台连接测试未通过'}</span>
                      {testResult.isPlainHttp && <Tag color="gold">HTTP 明文直连</Tag>}
                      {testResult.capabilities && (
                        <>
                          <Tag color="blue">运行时 v{testResult.capabilities.runtimeVersion}</Tag>
                          <Tag color="cyan">零配额本机流式存储</Tag>
                        </>
                      )}
                    </Space>
                  }
                  description={
                    testResult.capabilities
                      ? `${testResult.message ?? ''} 宿主磁盘物理可用空间：${formatByteSize(testResult.capabilities.diskAvailableBytes)} / ${formatByteSize(testResult.capabilities.diskTotalBytes)}（硬件保护余量 ${formatByteSize(testResult.capabilities.diskMinReserveBytes)}）。`
                      : testResult.message
                  }
                />
              )}
            </div>

            <Divider style={{ margin: '12px 0' }} />

            <div className="publish-section">
              <div className="publish-section-header">
                <strong>目标中台项目</strong>
                <Button
                  size="small"
                  icon={<PlusOutlined />}
                  disabled={!testResult?.ok}
                  onClick={() => setCreatingProject((v) => !v)}
                >
                  {creatingProject ? '取消新建' : '在中台新建项目'}
                </Button>
              </div>

              {loadingProjects ? (
                <Spin />
              ) : remoteProjects.length > 0 ? (
                <Select
                  aria-label="选择目标中台项目"
                  style={{ width: '100%' }}
                  showSearch={{ optionFilterProp: 'label' }}
                  value={selectedRemoteProjectId ?? undefined}
                  placeholder="选择发布目标中台项目"
                  onChange={(value: Id) => setSelectedRemoteProjectId(value)}
                  options={remoteProjects.map((proj) => ({
                    value: proj.id,
                    disabled: proj.status === 'archived',
                    label: `${proj.name}（${proj.code} · rev.${proj.revision}${proj.activeReleaseVersion ? ` · 当前 v${proj.activeReleaseVersion}` : ''}${proj.status === 'archived' ? ' · 已归档' : ''}）`
                  }))}
                />
              ) : testResult?.ok ? (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="中台尚无可用项目，请点击右上角新建中台项目" />
              ) : null}

              {binding && selectedRemoteProject && binding.remoteProjectId.toLowerCase() === selectedRemoteProject.id.toLowerCase() && (
                <Alert
                  type="info"
                  showIcon
                  title={`已自动匹配上次发布绑定项目「${binding.remoteProjectName}」`}
                  description={
                    binding.lastReleaseVersion
                      ? `上次发布版本 v${binding.lastReleaseVersion}，将自动复用稳定场景/大屏映射与 SHA-256 秒传去重。`
                      : '将自动复用稳定映射与 SHA-256 秒传去重。'
                  }
                />
              )}

              {binding?.resumableSession && (
                <Alert
                  type="warning"
                  showIcon
                  title={`检测到可续传的未完成发布会话（已完成 ${binding.resumableSession.completedChunks}/${binding.resumableSession.totalChunks} 块）`}
                  description="若本地项目未做修改，发布将自动从上次断点位置继续上传缺失分块。"
                  action={
                    <Space orientation="vertical" size={4}>
                      <Checkbox checked={useResume} onChange={(e) => setUseResume(e.target.checked)}>
                        自动断点续传
                      </Checkbox>
                      <Button size="small" danger onClick={() => void handleDiscardResume()}>
                        丢弃断点
                      </Button>
                    </Space>
                  }
                />
              )}

              {creatingProject && (
                <div className="publish-subcard">
                  <div className="publish-grid-2">
                    <div>
                      <label className="field-label" htmlFor="remote-proj-name">中台项目名称</label>
                      <Input
                        id="remote-proj-name"
                        maxLength={50}
                        value={newProjName}
                        onChange={(e) => setNewProjName(e.target.value)}
                      />
                    </div>
                    <div>
                      <label className="field-label" htmlFor="remote-proj-code">项目编码（字母开头 3-32 位）</label>
                      <Input
                        id="remote-proj-code"
                        maxLength={32}
                        value={newProjCode}
                        onChange={(e) => setNewProjCode(e.target.value)}
                      />
                    </div>
                  </div>
                  <div className="publish-grid-2">
                    <div>
                      <label className="field-label">业务分类</label>
                      <Select
                        style={{ width: '100%' }}
                        value={newProjCategory}
                        onChange={(value: 'factory' | 'water' | 'energy') => setNewProjCategory(value)}
                        options={[
                          { value: 'factory', label: '智慧工厂（factory）' },
                          { value: 'water', label: '智慧水务（water）' },
                          { value: 'energy', label: '能源电力（energy）' }
                        ]}
                      />
                    </div>
                    <div>
                      <label className="field-label" htmlFor="remote-proj-desc">项目说明（可选）</label>
                      <Input
                        id="remote-proj-desc"
                        maxLength={250}
                        value={newProjDesc}
                        onChange={(e) => setNewProjDesc(e.target.value)}
                      />
                    </div>
                  </div>
                  <div className="publish-inline-actions">
                    <Button
                      size="small"
                      type="primary"
                      loading={submittingNewProj}
                      onClick={() => void handleCreateRemoteProject()}
                    >
                      确认创建中台项目
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {step === 1 && (
          <div className="publish-step-body">
            <div className="publish-section">
              <label className="field-label">选择本次发布的场景（多选）</label>
              <Checkbox.Group
                className="export-scene-list"
                value={selectedSceneIds}
                options={scenes.map((item) => ({ label: item.name, value: item.sceneId }))}
                onChange={(values) => {
                  const next = values as Id[];
                  setSelectedSceneIds(next);
                  setEntrySceneId((curr) => (curr && next.includes(curr) ? curr : next[0] ?? null));
                }}
              />
            </div>

            <div className="publish-grid-2">
              <div>
                <label className="field-label">默认入口场景（必选）</label>
                <Select
                  aria-label="发布入口场景"
                  style={{ width: '100%' }}
                  value={entrySceneId ?? undefined}
                  disabled={!selectedSceneIds.length}
                  onChange={(value: Id) => setEntrySceneId(value)}
                  options={scenes
                    .filter((item) => selectedSceneIds.includes(item.sceneId))
                    .map((item) => ({ value: item.sceneId, label: item.name }))}
                />
              </div>
              <div>
                <label className="field-label">访问范围（accessScope）</label>
                <Radio.Group
                  value={options.accessScope}
                  onChange={(e) => setOptions((prev) => ({ ...prev, accessScope: e.target.value }))}
                  options={[
                    { value: 'project_members', label: '项目成员可见' },
                    { value: 'private', label: '仅管理员/编辑者' }
                  ]}
                />
              </div>
            </div>

            {localDashboards.length > 0 && (
              <div className="publish-section">
                <label className="field-label">关联本地大屏（可选 · Phase 1 仅放行 48 项纯静态组件与 static 数据源）</label>
                <Checkbox.Group
                  className="export-scene-list"
                  value={selectedDashboardIds}
                  options={localDashboards.map((d) => ({ label: `${d.name}（rev.${d.revision}）`, value: d.dashboardId }))}
                  onChange={(values) => setSelectedDashboardIds(values as Id[])}
                />
              </div>
            )}

            <div className="publish-grid-2">
              <div>
                <label className="field-label" htmlFor="publish-version-name">版本名称（可选，最多 128 字）</label>
                <Input
                  id="publish-version-name"
                  maxLength={128}
                  placeholder="留空由中台按版本号自动命名"
                  value={versionName}
                  onChange={(e) => setVersionName(e.target.value)}
                />
              </div>
              <div>
                <label className="field-label" htmlFor="publish-remark">发布说明（可选，最多 500 字）</label>
                <Input
                  id="publish-remark"
                  maxLength={500}
                  placeholder="记录本次模型、光照或布局变更"
                  value={remark}
                  onChange={(e) => setRemark(e.target.value)}
                />
              </div>
            </div>

            <div className="publish-options-box">
              <Checkbox
                checked={options.includeBake}
                onChange={(e) => setOptions((prev) => ({ ...prev, includeBake: e.target.checked }))}
              >
                包含静态光照烘焙包（原生支持任意体积 4K/8K 烘焙贴图，无单文件配额上限）
              </Checkbox>
              <Checkbox
                checked={options.includeMqttBindings}
                onChange={(e) => setOptions((prev) => ({ ...prev, includeMqttBindings: e.target.checked }))}
              >
                保留脱敏设备绑定模板（强制剥离本机 MQTT 地址、账号与密码凭据）
              </Checkbox>
              <Checkbox
                checked={options.activateOnCommit}
                onChange={(e) => setOptions((prev) => ({ ...prev, activateOnCommit: e.target.checked }))}
              >
                提交后立即激活为项目当前发布版本（不覆盖中台正在编辑的场景草稿）
              </Checkbox>
              <Tooltip title="Phase 1 默认自动剥离编辑期 DXF 图纸，不修改本地原文件">
                <Checkbox checked={false} disabled>
                  包含编辑期 DXF 图纸（Phase 1 默认自动剥离）
                </Checkbox>
              </Tooltip>
              <Tooltip title="Phase 1 默认剥离模型参数脚本以确保只读沙箱安全">
                <Checkbox checked={false} disabled>
                  包含模型参数脚本（Phase 1 默认自动剥离）
                </Checkbox>
              </Tooltip>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="publish-step-body">
            {preflightLoading ? (
              <div className="publish-loading-box">
                <Spin />
                <span>正在短锁冻结本地快照、核对资源 SHA-256 与中台磁盘余量…</span>
              </div>
            ) : preflightError ? (
              <Alert type="error" showIcon title="本地预检失败" description={preflightError} />
            ) : preflightReport ? (
              <>
                <Alert
                  type={preflightReport.canPublish ? 'success' : 'error'}
                  showIcon
                  icon={preflightReport.canPublish ? <SafetyCertificateOutlined /> : undefined}
                  title={
                    preflightReport.canPublish
                      ? preflightReport.noChangesDetected
                        ? '预检通过（与上次发布内容指纹一致，所有对象将命中 SHA-256 秒传）'
                        : '本地预检全部通过，可立即流式发布'
                      : '存在阻断项，请按下方修复指引处理后重新预检'
                  }
                  description={`发布不会修改任何本地项目文件；目标中台版本基线 rev.${preflightReport.remoteProjectRevision}。`}
                />

                <Descriptions
                  size="small"
                  bordered
                  column={3}
                  items={[
                    { key: 'scenes', label: '发布场景', children: `${preflightReport.totalScenes} 个` },
                    { key: 'dashboards', label: '关联静态大屏', children: `${preflightReport.totalDashboards} 个` },
                    { key: 'assets', label: '共享资产包', children: `${preflightReport.totalAssets} 个` },
                    { key: 'total', label: '总数据量', children: formatByteSize(preflightReport.totalBytes) },
                    {
                      key: 'upload',
                      label: '预计传输增量',
                      children: preflightReport.noChangesDetected
                        ? '0 B（全量秒传）'
                        : `${formatByteSize(preflightReport.uploadBytes)}（约 ${preflightReport.chunkCount} 块）`
                    },
                    {
                      key: 'disk',
                      label: '中台磁盘物理余量',
                      children: preflightReport.diskAvailableBytes !== null
                        ? `${formatByteSize(preflightReport.diskAvailableBytes)}（${preflightReport.estimatedDiskSufficient ? '充足' : '不足'}）`
                        : '未知'
                    }
                  ]}
                />

                {preflightReport.findings.length > 0 && (
                  <div className="publish-findings-list">
                    {preflightReport.findings.map((finding, idx) => (
                      <Alert
                        key={`${finding.code}-${idx}`}
                        type={finding.severity === 'blocking' ? 'error' : finding.severity === 'warning' ? 'warning' : 'info'}
                        showIcon
                        title={
                          <Space size="small" wrap>
                            <Tag color={finding.severity === 'blocking' ? 'red' : finding.severity === 'warning' ? 'gold' : 'blue'}>
                              {finding.severity === 'blocking' ? '阻断' : finding.severity === 'warning' ? '提示' : '信息'}
                            </Tag>
                            <span>{finding.targetName ? `[${finding.targetName}] ` : ''}{finding.message}</span>
                          </Space>
                        }
                        description={finding.remediation}
                      />
                    ))}
                  </div>
                )}
              </>
            ) : null}
          </div>
        )}

        {step === 3 && (
          <div className="publish-step-body">
            {progress && (
              <div className="publish-progress-card">
                <div className="publish-section-header">
                  <Space size="small">
                    <Tag color={receipt ? 'green' : publishError ? 'red' : progress.phase === 'committing' ? 'purple' : 'blue'}>
                      {phaseLabel(progress.phase)}
                    </Tag>
                    <strong>{progress.message}</strong>
                  </Space>
                  <span className="subtle-text">
                    {formatByteSize(progress.completedBytes)} / {formatByteSize(progress.totalBytes)}
                  </span>
                </div>
                <Progress
                  percent={percent}
                  status={receipt ? 'success' : publishError ? 'exception' : 'active'}
                />
                <div className="publish-progress-meta">
                  <span>SHA-256 秒传跳过：{formatByteSize(progress.skippedBytes)}</span>
                  <span>分块进度：{progress.completedChunks} / {progress.totalChunks}</span>
                  {progress.currentFile && <span title={progress.currentFile}>当前对象：{progress.currentFile}</span>}
                </div>
              </div>
            )}

            {publishError && (
              <Alert
                type="error"
                showIcon
                title="发布未完成"
                description={publishError}
              />
            )}

            {receipt && (
              <>
                <Alert
                  type="success"
                  showIcon
                  icon={<CheckCircleOutlined />}
                  title={`发布成功 · 不可变版本 v${receipt.release.version}${receipt.release.isActive ? '（已激活）' : ''}`}
                  description="已通过一体化免鉴权通道写入中台发布中心，审计归因为 desktop_integrated，本地项目未发生任何变更。"
                />
                <Descriptions
                  size="small"
                  bordered
                  column={2}
                  items={[
                    { key: 'version', label: '发布版本', children: `v${receipt.release.version}${receipt.release.versionName ? `（${receipt.release.versionName}）` : ''}` },
                    { key: 'rev', label: '中台项目修订', children: `rev.${receipt.projectRevision}` },
                    { key: 'uploaded', label: '本次实际上传', children: formatByteSize(receipt.uploadedBytes) },
                    { key: 'reused', label: 'SHA-256 秒传复用', children: formatByteSize(receipt.reusedBytes) },
                    { key: 'duration', label: '总耗时', children: `${(receipt.durationMs / 1000).toFixed(1)} 秒` },
                    { key: 'url', label: '固定只读 3D 预览路径', children: <span className="mono-value">{receipt.webPreviewPath}</span> }
                  ]}
                />
              </>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
