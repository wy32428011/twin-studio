import { useEffect, useRef, useState } from 'react';
import { Alert, App as AntApplication, Button, Checkbox, Dropdown, Empty, Input, Modal, Select, Tag, Tooltip } from 'antd';
import {
  AppstoreOutlined,
  CloudUploadOutlined,
  DeleteOutlined,
  EllipsisOutlined,
  FolderOpenOutlined,
  HistoryOutlined,
  PlusOutlined,
  PlayCircleOutlined,
  ReloadOutlined,
  SettingOutlined,
  SyncOutlined
} from '@ant-design/icons';
import type { MenuProps } from 'antd';
import type { AssetFileStatus, AssetReferenceReport, Id, MqttCredentialEntry, ProjectOpenResult, ProjectSession, RecentProject, SceneSummary } from '@shared/types';
import { BridgeError, bridge, reloadProject, unwrap, useAppStore } from '../../store/app';

function errorText(error: unknown): string {
  if (error instanceof BridgeError) return [error.message, error.detail].filter(Boolean).join('：');
  return error instanceof Error ? error.message : '操作失败';
}

function formatTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '时间未知' : date.toLocaleString('zh-CN', { hour12: false });
}

interface HomeProps {
  onProjectOpened(session: ProjectSession, options?: { autoCreateScene?: boolean }): Promise<void>;
}

export function ProjectHome({ onProjectOpened }: HomeProps) {
  const { message, modal } = AntApplication.useApp();
  const [recent, setRecent] = useState<RecentProject[]>([]);
  const [loading, setLoading] = useState(false);
  const opening = useRef(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [projectName, setProjectName] = useState('');
  const [filter, setFilter] = useState<'all' | 'local'>('all');
  const [query, setQuery] = useState('');

  async function refresh() {
    try {
      setRecent(unwrap(await bridge().projects.listRecent()));
    } catch (error) {
      void message.error(errorText(error));
    }
  }

  useEffect(() => { void refresh(); }, []);

  async function openProject(
    open: () => Promise<ProjectOpenResult | null>,
    options?: { autoCreateScene?: boolean }
  ) {
    if (opening.current) return;
    opening.current = true;
    setLoading(true);
    try {
      const result = await open();
      if (result) {
        await onProjectOpened(result.session, options);
        if (result.recentWarning) modal.warning({ title: '最近项目未更新', content: result.recentWarning });
      }
    } catch (error) {
      if (error instanceof BridgeError && (error.code === 'PROJECT_CREATE_INCOMPLETE' || error.code === 'PROJECT_OPEN_CLEANUP_FAILED')) {
        modal.error({ title: '项目操作未完成', content: errorText(error) });
      } else if (!(error instanceof BridgeError && error.code === 'CANCELLED')) {
        void message.error(errorText(error));
      }
    } finally {
      opening.current = false;
      setLoading(false);
    }
  }

  async function createProject() {
    const value = projectName.trim().normalize('NFC');
    if (!value) {
      void message.warning('请输入项目名称');
      return;
    }
    await openProject(async () => {
      const result = unwrap(await bridge().projects.create(value));
      if (result) {
        setCreateOpen(false);
        setProjectName('');
      }
      return result;
    }, { autoCreateScene: true });
  }

  async function removeRecent(projectId: Id) {
    try {
      unwrap(await bridge().projects.removeRecent(projectId));
      await refresh();
    } catch (error) {
      void message.error(errorText(error));
    }
  }

  const shown = recent.filter((item) => item.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const newest = shown[0];

  return (
    <div className="workspace-layout">
      <aside className="workspace-nav">
        <div className="nav-section-title">工作空间</div>
        <button className={`nav-item ${filter === 'all' ? 'active' : ''}`} onClick={() => setFilter('all')}><AppstoreOutlined />项目工作台</button>
        <button className={`nav-item ${filter === 'local' ? 'active' : ''}`} onClick={() => setFilter('local')}><FolderOpenOutlined />本地项目</button>
        <div className="nav-bottom"><SettingOutlined /> 项目与场景文件保存在用户选择的位置</div>
      </aside>
      <main className="workspace-main">
        <div className="page-breadcrumb">工作空间 / 项目工作台</div>
        <div className="page-heading-row">
          <div><h1>项目工作台</h1><p>管理项目；每个项目可以包含多个场景。</p></div>
          <div className="button-row">
            <Button type="primary" icon={<PlusOutlined />} size="large" onClick={() => setCreateOpen(true)} loading={loading}>新建项目</Button>
            <Button icon={<FolderOpenOutlined />} size="large" onClick={() => void openProject(async () => unwrap(await bridge().projects.open()))} loading={loading}>打开项目</Button>
          </div>
        </div>
        {newest ? (
          <section className="panel project-hero">
            <div className="section-kicker">最近打开的项目</div>
            <div className="project-hero-content">
              <div className="project-hero-visual"><div className="project-hero-symbol">◇</div><span>项目场景与资源</span></div>
              <div className="project-hero-info">
                <div className="heading-with-tag"><h2>{newest.name}</h2><Tag>本地项目</Tag></div>
                <p>打开项目后可管理其中的多个场景与共享资源。</p>
                <dl><dt>项目路径</dt><dd title={newest.rootPath}>{newest.rootPath}</dd><dt>最近打开</dt><dd>{formatTime(newest.lastOpenedAt)}</dd></dl>
                <Button type="primary" size="large" icon={<FolderOpenOutlined />} block loading={loading} onClick={() => void openProject(async () => unwrap(await bridge().projects.openRecent(newest.projectId)))}>打开项目</Button>
              </div>
            </div>
          </section>
        ) : (
          <section className="panel empty-workspace">
            <div className="empty-symbol">◇</div><h2>{query ? '没有匹配的项目' : '还没有项目'}</h2>
            <p>{query ? '请尝试其他项目名称。' : '新建或打开项目后，可以在项目内创建多个场景。'}</p>
            {!query && <div className="button-row"><Button type="primary" icon={<PlusOutlined />} disabled={loading} onClick={() => setCreateOpen(true)}>新建项目</Button><Button icon={<FolderOpenOutlined />} disabled={loading} onClick={() => void openProject(async () => unwrap(await bridge().projects.open()))}>打开项目</Button></div>}
          </section>
        )}
        <section className="recent-section">
          <div className="section-heading"><div><h2>最近项目</h2><span className="section-count">{shown.length}</span></div><Input.Search aria-label="搜索项目名称" placeholder="搜索项目名称" value={query} onChange={(event) => setQuery(event.target.value)} allowClear className="project-search" /></div>
          {shown.length ? <div className="project-card-grid">{shown.map((project) => {
            const items: MenuProps['items'] = [{ key: 'remove', label: '移除最近记录', icon: <DeleteOutlined /> }];
            return <article className="project-card" key={project.projectId}>
              <button className="project-card-visual" aria-label={`打开 ${project.name}`} disabled={loading} onClick={() => void openProject(async () => unwrap(await bridge().projects.openRecent(project.projectId)))}><FolderOpenOutlined /><span>本地项目</span></button>
              <div className="project-card-body"><div className="card-title-row"><strong title={project.name}>{project.name}</strong><Dropdown menu={{ items, onClick: () => void removeRecent(project.projectId) }} trigger={['click']} disabled={loading}><Button aria-label="项目操作" type="text" icon={<EllipsisOutlined />} disabled={loading} /></Dropdown></div><p title={project.rootPath}>{project.rootPath}</p><span><HistoryOutlined /> {formatTime(project.lastOpenedAt)}</span></div>
            </article>;
          })}</div> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无最近项目" />}
        </section>
      </main>
      <Modal title="新建项目" open={createOpen} okText="选择位置并创建" cancelText="取消" onOk={() => void createProject()} onCancel={() => setCreateOpen(false)} confirmLoading={loading} destroyOnHidden>
        <p className="dialog-description">创建后将自动建立默认仓储场景并进入三维编辑器，后续可在项目内管理多个场景。</p>
        <label className="field-label" htmlFor="project-name">项目名称</label>
        <Input id="project-name" autoFocus maxLength={200} value={projectName} onChange={(event) => setProjectName(event.target.value)} onPressEnter={() => void createProject()} placeholder="输入项目名称" />
      </Modal>
    </div>
  );
}

interface ProjectWorkspaceProps {
  onOpenScene(sceneId: Id): Promise<void>;
  onPreviewProject(sceneId: Id): Promise<void>;
  onOpenPublish(): void;
  onOpenSync(): void;
  onLeaveProject(): Promise<void>;
  onOpenArchive(): void;
  onRefreshFailure(outcome: string, error: unknown): void;
}

type SceneDialog = { mode: 'create' } | { mode: 'rename' | 'duplicate'; scene: SceneSummary } | null;

export function ProjectWorkspace({ onOpenScene, onPreviewProject, onOpenPublish, onOpenSync, onLeaveProject, onOpenArchive, onRefreshFailure }: ProjectWorkspaceProps) {
  const { message } = AntApplication.useApp();
  const session = useAppStore((state) => state.session);
  const scenes = useAppStore((state) => state.scenes);
  const assets = useAppStore((state) => state.assets);
  const [query, setQuery] = useState('');
  const [dialog, setDialog] = useState<SceneDialog>(null);
  const [sceneName, setSceneName] = useState('');
  const [importOpen, setImportOpen] = useState(false);
  const [importSceneName, setImportSceneName] = useState('');
  const [setAsDefault, setSetAsDefault] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewSceneId, setPreviewSceneId] = useState<Id | null>(null);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [diagnosticAssetId, setDiagnosticAssetId] = useState<Id | null>(null);
  const [fileStatuses, setFileStatuses] = useState<AssetFileStatus[] | null>(null);
  const [diagnosticError, setDiagnosticError] = useState<string | null>(null);
  const [referencesOpen, setReferencesOpen] = useState(false);
  const [referenceAssetId, setReferenceAssetId] = useState<Id | null>(null);
  const [referenceReport, setReferenceReport] = useState<AssetReferenceReport | null>(null);
  const [referenceError, setReferenceError] = useState<string | null>(null);
  const sceneToLocate = useRef<Id | null>(null);
  const [credentialsOpen, setCredentialsOpen] = useState(false);
  const [projectCredentials, setProjectCredentials] = useState<MqttCredentialEntry[]>([]);
  const [credentialsError, setCredentialsError] = useState<string | null>(null);

  if (!session) return null;
  const project = session.project;
  const projectRoot = session.rootPath;
  const ordered = [...scenes].sort((a, b) => a.order - b.order);
  const filtered = ordered.filter((scene) => scene.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const defaultScene = scenes.find((scene) => scene.sceneId === project.defaultSceneId);

  async function run(operation: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try { await operation(); } catch (error) {
      if (!(error instanceof BridgeError && error.code === 'CANCELLED')) void message.error(errorText(error));
    } finally { busyRef.current = false; setBusy(false); }
  }

  async function refreshAfterChange(outcome: string): Promise<boolean> {
    const current = useAppStore.getState().session;
    if (!current || current.project.projectId !== project.projectId || current.rootPath !== projectRoot) return false;
    try {
      await reloadProject();
      return true;
    } catch (error) {
      onRefreshFailure(outcome, error);
      return false;
    }
  }

  function openDialog(next: SceneDialog) {
    if (busyRef.current) return;
    setDialog(next);
    setSceneName(next?.mode === 'duplicate' ? `${next.scene.name} - 副本` : next?.mode === 'rename' ? next.scene.name : '');
    setSetAsDefault(false);
  }

  async function submitDialog() {
    const value = sceneName.trim().normalize('NFC');
    if (!value || !dialog) { void message.warning('请输入场景名称'); return; }
    await run(async () => {
      if (dialog.mode === 'create') unwrap(await bridge().scenes.create(project.projectId, value, setAsDefault));
      else if (dialog.mode === 'duplicate') unwrap(await bridge().scenes.duplicate(project.projectId, dialog.scene.sceneId, value, setAsDefault));
      else unwrap(await bridge().scenes.rename(project.projectId, dialog.scene.sceneId, value, project.revision));
      const outcome = (dialog.mode === 'create' ? '场景已创建' : dialog.mode === 'duplicate' ? '场景已复制' : '场景已重命名') +
        (dialog.mode !== 'rename' && setAsDefault ? '并设为启动场景' : '');
      setDialog(null);
      if (await refreshAfterChange(outcome)) void message.success(outcome);
    });
  }

  async function setDefault(sceneId: Id | null) {
    await run(async () => {
      unwrap(await bridge().projects.setDefaultScene(project.projectId, sceneId, project.revision));
      await refreshAfterChange(sceneId ? '启动场景已更新' : '启动场景已清除');
    });
  }

  async function remove(scene: SceneSummary) {
    await run(async () => {
      unwrap(await bridge().scenes.remove(project.projectId, scene.sceneId, project.revision));
      if (await refreshAfterChange('场景已删除')) void message.success('场景已删除；项目共享资源、历史和本机凭据未自动删除');
    });
  }

  async function moveScene(sceneId: Id, direction: -1 | 1) {
    const ids = ordered.map((item) => item.sceneId);
    const at = ids.indexOf(sceneId);
    const target = at + direction;
    if (at < 0 || target < 0 || target >= ids.length) return;
    [ids[at], ids[target]] = [ids[target], ids[at]];
    await run(async () => {
      unwrap(await bridge().scenes.reorder(project.projectId, ids, project.revision));
      await refreshAfterChange('场景顺序已更新');
    });
  }

  function openImportDialog() {
    if (busyRef.current) return;
    setImportSceneName('');
    setImportOpen(true);
  }

  async function importScene() {
    const name = importSceneName.trim().normalize('NFC');
    await run(async () => {
      const scene = unwrap(await bridge().scenes.import(project.projectId, name || null));
      if (scene) {
        setImportOpen(false);
        if (await refreshAfterChange('场景已导入')) void message.success('场景已导入；本机 MQTT 凭据需重新配置。');
      }
    });
  }

  async function restoreDraft() {
    await run(async () => {
      const scene = unwrap(await bridge().scenes.restoreDraft(project.projectId));
      if (scene && await refreshAfterChange('草稿已恢复为新场景')) void message.success('草稿已恢复为新场景；原场景和备份文件未更改，本机 MQTT 凭据需重新配置。');
    });
  }

  async function refreshCredentials() {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setCredentialsError(null);
    try { setProjectCredentials(unwrap(await bridge().mqtt.listProjectCredentials(project.projectId))); }
    catch (error) { setCredentialsError(errorText(error)); }
    finally { busyRef.current = false; setBusy(false); }
  }

  async function removeProjectCredential(entry: MqttCredentialEntry) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setCredentialsError(null);
    try {
      unwrap(await bridge().mqtt.removeCredential(project.projectId, entry.sceneId, entry.credentialRef));
      setProjectCredentials((current) => current.filter((item) => item.sceneId !== entry.sceneId || item.credentialRef !== entry.credentialRef));
      void message.success('本机凭据已删除；原场景文件未修改。');
    } catch (error) { if (!(error instanceof BridgeError && error.code === 'CANCELLED')) setCredentialsError(errorText(error)); }
    finally { busyRef.current = false; setBusy(false); }
  }

  async function inspectReferences() {
    if (!referenceAssetId || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setReferenceReport(null);
    setReferenceError(null);
    try { setReferenceReport(unwrap(await bridge().assets.references(project.projectId, referenceAssetId))); }
    catch (error) { setReferenceError(errorText(error)); }
    finally { busyRef.current = false; setBusy(false); }
  }

  function locateScene(sceneId: Id) {
    sceneToLocate.current = sceneId;
    setQuery('');
    setReferencesOpen(false);
  }

  function focusReferencedScene() {
    const sceneId = sceneToLocate.current;
    sceneToLocate.current = null;
    if (!sceneId) return;
    requestAnimationFrame(() => {
      const card = document.getElementById(`scene-card-${sceneId}`);
      if (!card) { void message.warning('场景列表中找不到该场景，请刷新后重试。'); return; }
      card.scrollIntoView({ block: 'center' });
      card.focus({ preventScroll: true });
    });
  }

  async function inspectAsset() {
    if (!diagnosticAssetId || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setDiagnosticError(null);
    try { setFileStatuses(unwrap(await bridge().assets.inspect(project.projectId, diagnosticAssetId))); }
    catch (error) { setDiagnosticError(errorText(error)); }
    finally { busyRef.current = false; setBusy(false); }
  }

  async function repairAssetFile(file: string) {
    if (!diagnosticAssetId || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setDiagnosticError(null);
    try {
      const repaired = unwrap(await bridge().assets.repairFile(project.projectId, diagnosticAssetId, file));
      if (repaired) {
        setFileStatuses(unwrap(await bridge().assets.inspect(project.projectId, diagnosticAssetId)));
        void message.success('原资源文件已恢复；项目清单和场景引用未更改。');
      }
    } catch (error) { setDiagnosticError(errorText(error)); }
    finally { busyRef.current = false; setBusy(false); }
  }

  function previewProject() {
    if (defaultScene) void run(() => onPreviewProject(defaultScene.sceneId));
    else { setPreviewSceneId(null); setPreviewOpen(true); }
  }

  async function startSelectedPreview() {
    if (!previewSceneId || !scenes.some((scene) => scene.sceneId === previewSceneId)) {
      void message.warning('请选择本次预览的场景');
      return;
    }
    await run(async () => { await onPreviewProject(previewSceneId); setPreviewOpen(false); });
  }

  function sceneMenu(scene: SceneSummary, index: number): MenuProps {
    return {
      items: [
        { key: 'open', label: '进入场景' },
        { key: 'rename', label: '重命名', disabled: session!.readOnly },
        { key: 'duplicate', label: '复制场景', disabled: session!.readOnly },
        { key: 'default', label: project.defaultSceneId === scene.sceneId ? '清除启动场景' : '设为启动场景', disabled: session!.readOnly },
        { key: 'up', label: '上移', disabled: session!.readOnly || index === 0 },
        { key: 'down', label: '下移', disabled: session!.readOnly || index === ordered.length - 1 },
        { type: 'divider' },
        { key: 'remove', label: '删除场景', danger: true, disabled: session!.readOnly || project.defaultSceneId === scene.sceneId }
      ],
      onClick: ({ key }) => {
        if (key === 'open') void run(() => onOpenScene(scene.sceneId));
        else if (key === 'rename' || key === 'duplicate') openDialog({ mode: key, scene });
        else if (key === 'default') void setDefault(project.defaultSceneId === scene.sceneId ? null : scene.sceneId);
        else if (key === 'remove') void remove(scene);
        else if (key === 'up') void moveScene(scene.sceneId, -1);
        else if (key === 'down') void moveScene(scene.sceneId, 1);
      }
    };
  }

  return (
    <div className="workspace-layout">
      <aside className="workspace-nav">
        <button className="nav-back" disabled={busy} onClick={() => void run(onLeaveProject)}>‹ 返回项目工作台</button>
        <div className="nav-project-name" title={project.name}>{project.name}</div><div className="nav-project-type">{session.readOnly ? '本地项目 · 只读' : '本地项目'}</div>
        <button className="nav-item active"><AppstoreOutlined />场景</button>
        <button className="nav-item" disabled={busy} onClick={onOpenArchive}><HistoryOutlined />历史归档</button>
        <div className="nav-bottom" title={session.rootPath}><FolderOpenOutlined /> {session.rootPath}</div>
      </aside>
      <main className="workspace-main">
        <div className="page-breadcrumb">工作空间 / {project.name} / 场景</div>
        <div className="page-heading-row"><div><div className="heading-with-tag"><h1>{project.name}</h1><Tag>{session.readOnly ? '只读项目' : '本地项目'}</Tag></div><p>项目包含 {scenes.length} 个场景，共享同一个项目资源库。</p></div><div className="button-row"><Button type="primary" size="large" icon={<PlusOutlined />} disabled={session.readOnly} loading={busy} onClick={() => openDialog({ mode: 'create' })}>新建场景</Button><Button size="large" icon={<FolderOpenOutlined />} disabled={session.readOnly} loading={busy} onClick={openImportDialog}>导入场景</Button><Tooltip title="仅恢复属于当前项目且资源版本一致的草稿"><Button size="large" disabled={session.readOnly || busy} onClick={() => void restoreDraft()}>恢复草稿</Button></Tooltip></div></div>
        {session.recoveryRequired && <Alert className="project-recovery-warning" type="warning" showIcon title="项目存在未完成事务，当前为只读" description="请先备份项目并检查 .twin/transactions，不要直接删除事务记录。" />}
        <section className="panel default-scene-banner"><div><span>启动场景</span><strong>{defaultScene?.name ?? '未设置'}</strong><p>项目级预览和发布默认选择启动场景；打开项目先进入场景列表。</p></div><div className="button-row"><Button icon={<PlayCircleOutlined />} disabled={busy || scenes.length === 0} onClick={previewProject}>项目预览</Button><Tooltip title={session.readOnly || session.recoveryRequired ? '当前项目只读或存在未完成事务' : '从数据中台同步最新的三维模型与参数脚本，并自动更新场景内实例'}><Button icon={<SyncOutlined />} disabled={busy || session.readOnly || session.recoveryRequired} onClick={onOpenSync}>从中台同步</Button></Tooltip><Tooltip title={session.recoveryRequired ? '存在未完成事务，无法发布' : '将本项目的场景、资产与静态大屏一键发布到 Go 数据中台'}><Button type="primary" icon={<CloudUploadOutlined />} disabled={busy || scenes.length === 0 || session.recoveryRequired} onClick={onOpenPublish}>发布到中台</Button></Tooltip><Dropdown disabled={busy || session.readOnly || scenes.length === 0} menu={{ items: [...ordered.map((item) => ({ key: item.sceneId, label: item.name })), { key: 'clear', label: '清除启动场景' }], onClick: ({ key }) => void setDefault(key === 'clear' ? null : key) }} trigger={['click']}><Button>设置启动场景</Button></Dropdown></div></section>
        <section className="scene-section"><div className="section-heading"><div><h2>项目场景</h2><span className="section-count">{filtered.length}</span></div><div className="button-row"><Input.Search aria-label="搜索场景名称" value={query} onChange={(event) => setQuery(event.target.value)} allowClear placeholder="搜索场景名称" className="project-search" /><Button icon={<ReloadOutlined />} disabled={busy} onClick={() => void run(async () => { await reloadProject(); void message.success('场景列表已刷新'); })}>刷新列表</Button></div></div>
          {filtered.length ? <div className="scene-card-grid">{filtered.map((scene) => {
            const index = ordered.findIndex((item) => item.sceneId === scene.sceneId);
            return <article id={`scene-card-${scene.sceneId}`} className="scene-card" key={scene.sceneId} tabIndex={-1} aria-label={`场景 ${scene.name}`}>
              <button className="scene-card-visual" aria-label={`进入场景 ${scene.name}`} disabled={busy} onClick={() => void run(() => onOpenScene(scene.sceneId))}><span className="scene-cube">◇</span><span>场景</span></button>
              <div className="scene-card-body"><div className="card-title-row"><div className="heading-with-tag"><strong title={scene.name}>{scene.name}</strong>{project.defaultSceneId === scene.sceneId && <Tag color="blue">启动场景</Tag>}</div><Dropdown menu={sceneMenu(scene, index)} disabled={busy} trigger={['click']}><Button aria-label={`操作场景 ${scene.name}`} type="text" icon={<EllipsisOutlined />} /></Dropdown></div><p>{scene.modifiedAt ? <>最后保存：<time dateTime={scene.modifiedAt}>{formatTime(scene.modifiedAt)}</time></> : '最后保存时间不可用，场景文件可能无法读取或校验。'}</p><div className="scene-card-actions"><Button type={project.defaultSceneId === scene.sceneId ? 'primary' : 'default'} onClick={() => void run(() => onOpenScene(scene.sceneId))} loading={busy}>进入场景</Button>{project.defaultSceneId === scene.sceneId && <Tooltip title="删除前需先更改或清除启动场景"><span className="subtle-text">启动场景受保护</span></Tooltip>}</div></div>
            </article>;
          })}</div> : <div className="panel empty-scenes"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={query ? '没有匹配的场景' : '该项目还没有场景'} />{!query && !session.readOnly && <div className="button-row"><Button type="primary" icon={<PlusOutlined />} disabled={busy} onClick={() => openDialog({ mode: 'create' })}>新建场景</Button><Button disabled={busy} onClick={openImportDialog}>导入场景</Button></div>}</div>}
        </section>
        <section className="panel resource-banner"><div><strong>项目资源共享</strong><p>模型、环境和图片可被多个场景引用；对象、灯光和 MQTT 配置分别保存在各场景。</p></div><div className="button-row"><Button disabled={busy} onClick={() => { setReferenceAssetId(null); setReferenceReport(null); setReferenceError(null); setReferencesOpen(true); }}>查看资源引用</Button><Button disabled={busy} onClick={() => { setProjectCredentials([]); setCredentialsError(null); setCredentialsOpen(true); void refreshCredentials(); }}>本机 MQTT 凭据</Button><Button disabled={busy || !assets.length} onClick={() => { setDiagnosticAssetId(null); setFileStatuses(null); setDiagnosticError(null); setDiagnosticsOpen(true); }}>诊断与恢复</Button></div></section>
      </main>
      <Modal className="asset-reference-modal" title="项目资源与场景引用" open={referencesOpen} width={760} onCancel={() => { if (!busy) setReferencesOpen(false); }} afterClose={focusReferencedScene} footer={<Button onClick={() => setReferencesOpen(false)} disabled={busy}>关闭</Button>} destroyOnHidden>
        <p className="dialog-description">按资源检查已保存场景和项目资源的关联；结果采用保守匹配，可能包含需要人工确认的字段。</p>
        <div className="asset-diagnostic-controls"><Select className="asset-diagnostic-select" aria-label="选择要查看引用的资源" placeholder="选择项目资源" value={referenceAssetId ?? undefined} disabled={busy} showSearch={{ optionFilterProp: 'label' }} options={assets.map((asset) => ({ value: asset.assetId, label: `${asset.name}（${asset.kind}，${asset.assetId.slice(0, 8)}）` }))} onChange={(value: Id) => { setReferenceAssetId(value); setReferenceReport(null); setReferenceError(null); }} /><Button disabled={busy || !referenceAssetId} loading={busy} onClick={() => void inspectReferences()}>查询引用</Button></div>
        {!assets.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前项目暂无资源" />}
        {referenceError && <Alert type="error" showIcon title="无法确认资源引用" description={referenceError} />}
        {referenceReport && <div className="asset-reference-report">
          <strong>已保存场景：{referenceReport.scenes.length} 个</strong>
          {referenceReport.scenes.length ? <div className="asset-reference-list">{referenceReport.scenes.map((scene) => <div className="asset-reference-row" key={scene.sceneId}><div><strong>{scene.name}</strong>
            {scene.entities.length > 0 && <p>关联对象：{scene.entities.map((entity) => entity.name).join('、')}</p>}
            {scene.hasOtherMatches && <p>场景配置或其他字段存在关联</p>}</div><Button size="small" onClick={() => locateScene(scene.sceneId)}>定位场景</Button></div>)}</div> : <p className="dialog-hint">已保存场景中未发现关联。</p>}
          <strong>关联项目资源：{referenceReport.dependentAssets.length} 个</strong>
          {referenceReport.dependentAssets.length > 0 && <ul>{referenceReport.dependentAssets.map((asset) => <li key={asset.assetId}>{asset.name}（{asset.kind}，{asset.assetId}）</li>)}</ul>}
        </div>}
        <p className="dialog-hint">此处不包含未保存草稿或历史版本引用；删除资源时会再次检查这些保护条件。</p>
      </Modal>
      <Modal title="本机 MQTT 凭据" open={credentialsOpen} width={760} onCancel={() => { if (!busy) setCredentialsOpen(false); }} footer={<div className="button-row"><Button disabled={busy} onClick={() => void refreshCredentials()}>重新读取</Button><Button disabled={busy} onClick={() => setCredentialsOpen(false)}>关闭</Button></div>} destroyOnHidden>
        <p className="dialog-description">这些密文仅保存在当前系统用户的本机应用数据中，包括已删除场景或未保存关联的凭据。删除不会修改场景文件；若场景仍引用该凭据，连接时需要重新输入或保存。</p>
        {busy && <p role="status">正在处理本机凭据…</p>}
        {credentialsError && <Alert type="error" showIcon title="本机凭据操作未完成" description={credentialsError} />}
        {!busy && !credentialsError && !projectCredentials.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前项目没有本机 MQTT 凭据" />}
        <div className="mqtt-credential-list">{projectCredentials.map((entry) => <div className="mqtt-credential-row" key={`${entry.sceneId}:${entry.credentialRef}`}><span title={`${entry.sceneId} / ${entry.credentialRef}`}>{scenes.find((scene) => scene.sceneId === entry.sceneId)?.name ?? `已删除场景 ${entry.sceneId.slice(0, 8)}…`} · {entry.credentialRef.slice(0, 8)}…{entry.credentialRef.slice(-4)}</span>
          <Button size="small" danger disabled={busy} onClick={() => void removeProjectCredential(entry)}>删除</Button>
        </div>)}</div>
      </Modal>
      <Modal title="资源诊断与恢复" open={diagnosticsOpen} width={760} onCancel={() => { if (!busy) setDiagnosticsOpen(false); }} footer={<Button onClick={() => setDiagnosticsOpen(false)} disabled={busy}>关闭</Button>} destroyOnHidden>
        <p className="dialog-description">选择项目资源并检查其文件。缺失文件可通过选择摘要完全一致的原文件恢复；现有文件不会被覆盖。</p>
        <div className="asset-diagnostic-controls"><Select className="asset-diagnostic-select" aria-label="选择要诊断的资源" placeholder="选择项目资源" value={diagnosticAssetId ?? undefined} disabled={busy} options={assets.map((asset) => ({ value: asset.assetId, label: `${asset.name}（${asset.kind}）` }))} onChange={(value: Id) => { setDiagnosticAssetId(value); setFileStatuses(null); setDiagnosticError(null); }} /><Button disabled={busy || !diagnosticAssetId} loading={busy} onClick={() => void inspectAsset()}>检查资源</Button></div>
        {fileStatuses && <div className="asset-diagnostic-list">{fileStatuses.map((file) => <div className="asset-diagnostic-row" key={file.path}><div><strong title={file.path}>{file.path}</strong><p>{file.state === 'ok' ? '文件与清单一致' : file.state === 'missing' ? '文件缺失' : file.state === 'changed' ? '文件内容与清单不一致，未覆盖' : file.detail ?? '文件不可安全读取'}</p></div><Tag color={file.state === 'ok' ? 'green' : file.state === 'missing' ? 'orange' : 'red'}>{file.state === 'ok' ? '正常' : file.state === 'missing' ? '缺失' : file.state === 'changed' ? '已更改' : '不可用'}</Tag>{file.state === 'missing' && <Button disabled={session.readOnly || busy} onClick={() => void repairAssetFile(file.path)}>选择原文件</Button>}</div>)}</div>}
        {diagnosticError && <Alert type="error" showIcon title="资源诊断或恢复未完成" description={diagnosticError} />}
        {fileStatuses?.some((file) => file.state === 'changed' || file.state === 'unavailable') && <Alert type="warning" showIcon title="现有或不安全文件不会自动替换" description="请先备份并检查原文件；需要不同内容时，请将其作为新资源导入。" />}
      </Modal>
      <Modal title="选择预览场景" open={previewOpen} okText="开始预览" cancelText="取消" onOk={() => void startSelectedPreview()} onCancel={() => { if (!busy) setPreviewOpen(false); }} confirmLoading={busy} okButtonProps={{ disabled: !previewSceneId }} destroyOnHidden>
        <p className="dialog-description">项目尚未设置启动场景，请选择本次预览的场景；此选择不会更改项目启动场景。</p>
        <Select aria-label="本次预览场景" placeholder="选择场景" value={previewSceneId ?? undefined} style={{ width: '100%' }} disabled={busy} options={ordered.map((scene) => ({ value: scene.sceneId, label: scene.name }))} onChange={setPreviewSceneId} />
      </Modal>
      <Modal title="导入场景" open={importOpen} okText="选择文件并导入" cancelText="取消" onOk={() => void importScene()} onCancel={() => { if (!busy) setImportOpen(false); }} closable={!busy} mask={{ closable: !busy }} keyboard={!busy} confirmLoading={busy} destroyOnHidden>
        <p className="dialog-description">选择 Twin Studio 场景文件后会检查资源依赖；缺失文件可定位原文件，不会覆盖源文件或目标资源。</p>
        <label className="field-label" htmlFor="import-scene-name">新场景名称（可选）</label><Input id="import-scene-name" autoFocus maxLength={200} value={importSceneName} onChange={(event) => setImportSceneName(event.target.value)} onPressEnter={() => void importScene()} placeholder="留空则使用源场景或文件名称" />
        <p className="dialog-hint">名称不能与项目内已有场景重复；留空时自动处理重名。</p>
      </Modal>
      <Modal title={dialog?.mode === 'create' ? '新建场景' : dialog?.mode === 'duplicate' ? '复制场景' : '重命名场景'} open={Boolean(dialog)} okText={dialog?.mode === 'create' ? '创建场景' : dialog?.mode === 'duplicate' ? '创建副本' : '保存'} cancelText="取消" onOk={() => void submitDialog()} onCancel={() => { if (!busy) setDialog(null); }} closable={!busy} mask={{ closable: !busy }} keyboard={!busy} confirmLoading={busy} destroyOnHidden>
        <p className="dialog-description">所属项目：{project.name}。场景名称在项目内不能重复。</p>
        <label className="field-label" htmlFor="scene-name">场景名称</label><Input id="scene-name" autoFocus maxLength={200} value={sceneName} onChange={(event) => setSceneName(event.target.value)} onPressEnter={() => void submitDialog()} placeholder="输入场景名称" />
        {(dialog?.mode === 'create' || dialog?.mode === 'duplicate') && <p className="dialog-hint"><Checkbox checked={setAsDefault} onChange={(event) => setSetAsDefault(event.target.checked)}>设为项目启动场景</Checkbox></p>}
        {dialog?.mode === 'duplicate' && <p className="dialog-hint">对象和参数创建独立副本，项目资源继续共享；本机 MQTT 凭据不会复制，副本需重新配置。</p>}
      </Modal>
    </div>
  );
}
