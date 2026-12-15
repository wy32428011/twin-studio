import { useRef, useState } from 'react';
import { Alert, App as AntApplication, Button, Checkbox, Dropdown, Empty, Input, Select, Tooltip } from 'antd';
import type { MenuProps } from 'antd';
import {
  AppstoreOutlined,
  DeleteOutlined,
  DownOutlined,
  FileImageOutlined,
  FileOutlined,
  PlusOutlined,
  SyncOutlined,
  UpOutlined
} from '@ant-design/icons';
import type { ImportableAssetKind, ProjectAsset } from '@shared/types';
import { assetUrl } from '@shared/bridge';
import { builtinModelForAsset, builtinThumbnailUrl } from '@shared/builtin-models';
import { BridgeError, bridge, reloadProject, unwrap, useAppStore } from '../../store/app';
import { BuiltinModelLibrary } from './BuiltinModelLibrary';

type Tab = 'builtin' | 'model' | 'environment' | 'skybox' | 'dxf' | 'image' | 'script' | 'bake';
const tabs: Array<{ key: Tab; label: string }> = [
  { key: 'builtin', label: '默认模型' },
  { key: 'model', label: '项目模型' },
  { key: 'environment', label: '环境' },
  { key: 'skybox', label: '天空盒' },
  { key: 'dxf', label: 'CAD' },
  { key: 'image', label: '图片' },
  { key: 'script', label: '脚本' },
  { key: 'bake', label: '烘焙' }
];

function AssetThumbnail({ projectId, asset }: { projectId: string; asset: ProjectAsset }) {
  if (asset.kind === 'image') return <img src={assetUrl(projectId, asset)} alt="" />;
  const builtin = builtinModelForAsset(asset);
  if (builtin) return <img className="builtin-thumbnail" src={builtinThumbnailUrl(builtin)} alt="" draggable={false} loading="lazy" />;
  if (asset.kind === 'model' || asset.kind === 'environment') return <span>◇</span>;
  return asset.kind === 'skybox' ? <FileImageOutlined /> : <FileOutlined />;
}

interface AssetPanelProps {
  onAddModel(asset: ProjectAsset): Promise<void>;
  onAddBuiltinModel(modelKey: string): Promise<void>;
  onAddGenerator(asset: ProjectAsset): Promise<void>;
  onAddDxf(asset: ProjectAsset): Promise<void>;
  onOpenSync?(): void;
  refreshError: { title: string; detail: string } | null;
  refreshPending: boolean;
  onRefreshFailure(projectId: string, rootPath: string, outcome: string, error: unknown): void;
  onRetryRefresh(): Promise<void>;
}

export function AssetPanel({
  onAddModel,
  onAddBuiltinModel,
  onAddGenerator,
  onAddDxf,
  onOpenSync,
  refreshError,
  refreshPending,
  onRefreshFailure,
  onRetryRefresh
}: AssetPanelProps) {
  const { message, modal } = AntApplication.useApp();
  const session = useAppStore((state) => state.session);
  const assets = useAppStore((state) => state.assets);
  const operationPending = useAppStore((state) => state.operationPending);
  const runtimeLoading = useAppStore((state) => state.runtimeLoading);
  const runtimeError = useAppStore((state) => state.runtimeError);
  const contextUnavailable = useAppStore((state) => state.contextState !== 'ready');
  const saving = useAppStore((state) => state.saving);
  const transformDragging = useAppStore((state) => state.transformDragging);
  const [collapsed, setCollapsed] = useState(true);
  const [active, setActive] = useState<Tab>('builtin');
  const [query, setQuery] = useState('');
  const [defaultUnit, setDefaultUnit] = useState<'m' | 'cm' | 'mm'>('m');
  const [applyUnitToAll, setApplyUnitToAll] = useState(true);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  if (!session) return null;

  if (refreshError) {
    return (
      <section className="asset-panel">
        <div className="asset-dock-bar">
          <strong>资源库</strong>
        </div>
        <div className="asset-content">
          <Alert
            type="error"
            showIcon
            title={refreshError.title}
            description={
              <>
                <div>{refreshError.detail}</div>
                <div>资源列表暂不可用；当前场景及未保存修改仍然保留。</div>
              </>
            }
            action={
              <Button size="small" loading={refreshPending} onClick={() => void onRetryRefresh()}>
                重新读取
              </Button>
            }
          />
        </div>
      </section>
    );
  }

  const projectId = session.project.projectId;
  const projectRoot = session.rootPath;
  const canEditScene =
    !session.readOnly &&
    !busy &&
    !operationPending &&
    !runtimeLoading &&
    !runtimeError &&
    !contextUnavailable &&
    !saving &&
    !transformDragging;
  const visible = assets.filter(
    (asset) => asset.kind === active && asset.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
  );
  const canImport = ['model', 'environment', 'skybox', 'dxf', 'image', 'script'].includes(active);
  const supportsBatchUnits = active === 'model' || active === 'environment' || active === 'dxf';

  async function run(action: () => Promise<void>) {
    if (busyRef.current || refreshError) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      if (error instanceof BridgeError && error.code === 'CANCELLED') return;
      if (error instanceof BridgeError && (error.code === 'ASSET_IN_USE' || error.code === 'ASSET_IN_HISTORY')) {
        modal.warning({
          title: '资源正在使用，不能删除',
          content: (
            <div>
              <p>{error.message}</p>
              {error.detail && <p>{error.detail}</p>}
            </div>
          )
        });
      } else {
        void message.error(
          error instanceof BridgeError
            ? [error.message, error.detail].filter(Boolean).join('：')
            : error instanceof Error
              ? error.message
              : '资源操作失败'
        );
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function refreshAfterChange(outcome: string): Promise<boolean> {
    const current = useAppStore.getState().session;
    if (!current || current.project.projectId !== projectId || current.rootPath !== projectRoot) return false;
    try {
      await reloadProject();
      return true;
    } catch (error) {
      onRefreshFailure(projectId, projectRoot, outcome, error);
      return false;
    }
  }

  async function importAsset(kind: ImportableAssetKind) {
    await run(async () => {
      const options =
        kind === 'model' || kind === 'environment' || kind === 'dxf' ? { defaultUnit, applyUnitToAll } : undefined;
      const importer = options?.applyUnitToAll && bridge().assets.importBatch ? bridge().assets.importBatch! : bridge().assets.import;
      const imported = unwrap(await importer(projectId, kind, options));
      if (imported?.length) {
        const outcome = `已导入 ${imported.length} 个资源`;
        if (await refreshAfterChange(outcome)) {
          void message.success(outcome);
          setCollapsed(false);
        }
      }
    });
  }

  async function reimportModel(asset: ProjectAsset) {
    await run(async () => {
      const imported = unwrap(await bridge().assets.reimportModel(projectId, asset.assetId));
      if (imported) {
        const outcome = `已导入 ${imported.name}`;
        if (await refreshAfterChange(outcome)) void message.success(`${outcome}；可在模型实例属性中选择新版本。`);
      }
    });
  }

  async function importCubemap() {
    await run(async () => {
      const imported = unwrap(await bridge().assets.importCubemap(projectId));
      if (imported && (await refreshAfterChange('六面天空盒已导入'))) {
        void message.success('六面天空盒已导入');
        setCollapsed(false);
      }
    });
  }

  async function showReferences(asset: ProjectAsset) {
    await run(async () => {
      const report = unwrap(await bridge().assets.references(projectId, asset.assetId));
      modal.info({
        title: `资源引用：${asset.name}`,
        width: 640,
        content: (
          <div className="asset-reference-modal-body">
            <p>以下为已保存场景和资源依赖的保守匹配，不包含未保存草稿或历史引用。</p>
            {report.scenes.length ? (
              <ul>
                {report.scenes.map((scene) => (
                  <li key={scene.sceneId}>
                    <strong>{scene.name}</strong>
                    {scene.entities.length > 0 && <div>关联对象：{scene.entities.map((entity) => entity.name).join('、')}</div>}
                    {scene.hasOtherMatches && <div>场景配置或其他字段存在关联</div>}
                  </li>
                ))}
              </ul>
            ) : (
              <p>已保存场景中未发现关联。</p>
            )}
            {report.dependentAssets.length > 0 && (
              <p>关联项目资源：{report.dependentAssets.map((item) => item.name).join('、')}</p>
            )}
            <p>删除时仍会单独检查历史引用及未保存修改。</p>
          </div>
        )
      });
    });
  }

  async function removeAsset(asset: ProjectAsset) {
    await run(async () => {
      unwrap(await bridge().assets.remove(projectId, asset.assetId));
      if (await refreshAfterChange('资源已删除')) void message.success('资源已删除');
    });
  }

  function menu(asset: ProjectAsset): MenuProps {
    return {
      items: [
        ...(asset.kind === 'model'
          ? [
              { key: 'generator', label: '使用此模型创建生成器', disabled: !canEditScene },
              { key: 'reimport', label: '重新导入为新版本', disabled: session!.readOnly || operationPending }
            ]
          : []),
        { key: 'references', label: '查看场景引用' },
        { key: 'remove', label: '删除资源', icon: <DeleteOutlined />, danger: true, disabled: session!.readOnly }
      ],
      onClick: ({ key }) =>
        key === 'generator'
          ? void run(() => onAddGenerator(asset))
          : key === 'reimport'
            ? void reimportModel(asset)
            : key === 'references'
              ? void showReferences(asset)
              : void removeAsset(asset)
    };
  }

  const importMenu: MenuProps = {
    items: [
      { key: 'single', label: '导入 HDR / EXR / 全景图片' },
      { key: 'cube', label: '导入六面天空盒' }
    ],
    onClick: ({ key }) => (key === 'cube' ? void importCubemap() : void importAsset('skybox'))
  };

  return (
    <section className={`asset-panel${collapsed ? ' is-collapsed' : ''}`} inert={contextUnavailable}>
      <div className="asset-dock-bar">
        <div className="asset-dock-left">
          <Button
            type="text"
            size="small"
            className="asset-toggle-btn"
            icon={collapsed ? <UpOutlined /> : <DownOutlined />}
            aria-expanded={!collapsed}
            aria-label={collapsed ? '展开资源面板' : '收起资源面板'}
            onClick={() => setCollapsed((value) => !value)}
          >
            资源库
          </Button>
          <div className="asset-categories" role="tablist" aria-label="资源分类">
            {tabs.map((tab) => (
              <button
                type="button"
                role="tab"
                aria-selected={active === tab.key}
                className={active === tab.key ? 'active' : ''}
                key={tab.key}
                onClick={() => {
                  setActive(tab.key);
                  setCollapsed(false);
                }}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
        <div className="asset-dock-actions">
          <Input.Search
            size="small"
            className="asset-search"
            aria-label={active === 'builtin' ? '搜索默认模型' : '搜索项目资源'}
            placeholder={active === 'builtin' ? '搜索默认模型' : '搜索项目资源'}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              if (collapsed && event.target.value) setCollapsed(false);
            }}
            allowClear
          />
          {supportsBatchUnits && (
            <div className="asset-unit-controls">
              <Select<'m' | 'cm' | 'mm'>
                size="small"
                className="asset-unit-select"
                aria-label="默认导入单位"
                value={defaultUnit}
                disabled={session.readOnly || busy || operationPending}
                onChange={setDefaultUnit}
                options={[
                  { value: 'm', label: '米 (m)' },
                  { value: 'cm', label: '厘米 (cm)' },
                  { value: 'mm', label: '毫米 (mm)' }
                ]}
              />
              <Tooltip title="勾选后批量导入直接应用选定单位，不再逐个弹窗确认">
                <Checkbox
                  className="asset-unit-apply-all"
                  checked={applyUnitToAll}
                  disabled={session.readOnly || busy || operationPending}
                  onChange={(event) => setApplyUnitToAll(event.target.checked)}
                >
                  统一单位
                </Checkbox>
              </Tooltip>
            </div>
          )}
          {onOpenSync && (
            <Tooltip title="从数据中台拉取最新模型与参数脚本并自动更新场景实例">
              <Button
                size="small"
                icon={<SyncOutlined />}
                disabled={session.readOnly || busy || operationPending}
                onClick={onOpenSync}
              >
                中台同步
              </Button>
            </Tooltip>
          )}
          {canImport &&
            (active === 'skybox' ? (
              <Dropdown menu={importMenu} disabled={session.readOnly || busy || operationPending} trigger={['click']}>
                <Button size="small" icon={<PlusOutlined />}>
                  导入天空盒
                </Button>
              </Dropdown>
            ) : (
              <Button
                size="small"
                icon={<PlusOutlined />}
                disabled={session.readOnly || busy || operationPending}
                loading={busy}
                onClick={() => void importAsset(active as ImportableAssetKind)}
              >
                导入{active === 'model' ? '模型' : tabs.find((tab) => tab.key === active)?.label}
              </Button>
            ))}
        </div>
      </div>

      {!collapsed && (
        <div className="asset-content">
          {active === 'builtin' ? (
            <BuiltinModelLibrary
              projectId={projectId}
              query={query}
              assets={assets}
              canPlace={canEditScene}
              onPlace={(key) => run(() => onAddBuiltinModel(key))}
            />
          ) : visible.length ? (
            <div className="asset-card-list">
              {visible.map((asset) => (
                <article
                  className="asset-card"
                  key={asset.assetId}
                  draggable={(asset.kind === 'model' || asset.kind === 'image') && canEditScene}
                  onDragStart={(event) => {
                    if (asset.kind === 'model' && canEditScene) {
                      event.dataTransfer.setData('application/x-twin-studio-model', JSON.stringify({ projectId, assetId: asset.assetId }));
                      event.dataTransfer.effectAllowed = 'copy';
                    } else if (asset.kind === 'image' && canEditScene) {
                      event.dataTransfer.setData('application/x-twin-studio-image', asset.assetId);
                      event.dataTransfer.effectAllowed = 'copy';
                    }
                  }}
                >
                  <button
                    type="button"
                    className="asset-thumbnail"
                    aria-label={`查看资源 ${asset.name}`}
                    title={asset.kind === 'model' ? '拖动到场景放置；双击放到视口中心' : undefined}
                    onDoubleClick={() => {
                      if (asset.kind === 'model' && canEditScene) void run(() => onAddModel(asset));
                      else if (asset.kind === 'dxf' && canEditScene) void run(() => onAddDxf(asset));
                    }}
                  >
                    <AssetThumbnail projectId={projectId} asset={asset} />
                  </button>
                  <div className="asset-caption">
                    <span title={asset.name}>{asset.name}</span>
                    <Dropdown menu={menu(asset)} trigger={['click']}>
                      <Button type="text" size="small" aria-label={`资源操作 ${asset.name}`}>
                        <AppstoreOutlined />
                      </Button>
                    </Dropdown>
                  </div>
                  {(asset.kind === 'model' || asset.kind === 'dxf') && (
                    <Button
                      className="asset-add"
                      size="small"
                      disabled={!canEditScene}
                      onClick={() => void run(() => (asset.kind === 'model' ? onAddModel(asset) : onAddDxf(asset)))}
                    >
                      {asset.kind === 'model' ? '放到视口中心' : '添加到场景'}
                    </Button>
                  )}
                </article>
              ))}
            </div>
          ) : (
            <Empty className="asset-empty" image={Empty.PRESENTED_IMAGE_SIMPLE} description={query ? '没有匹配的资源' : '暂无资源'} />
          )}
        </div>
      )}
    </section>
  );
}
