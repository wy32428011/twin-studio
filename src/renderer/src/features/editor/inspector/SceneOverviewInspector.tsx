import { useEffect, useState } from 'react';
import { Alert, App as AntApplication, Button, Empty, Modal, Select, Table } from 'antd';
import { CameraOutlined } from '@ant-design/icons';
import type { SceneModelStatistics } from '@shared/engine';
import type { ProjectAsset, SceneDocument } from '@shared/types';
import { useAppStore } from '../../../store/app';
import { getRuntime } from '../runtimeRef';
import { editScene } from '../sceneOps';

export interface SceneOverviewInspectorProps {
  scene: SceneDocument;
  assets: ProjectAsset[];
  readOnly: boolean;
  operationPending: boolean;
  transformDragging: boolean;
  runtimeLoading: boolean;
  runtimeError: string | null;
  contextState: string;
  resourcesUnavailable: boolean;
}

export function SceneOverviewInspector({
  scene,
  assets,
  readOnly,
  operationPending,
  transformDragging,
  runtimeLoading,
  runtimeError,
  contextState,
  resourcesUnavailable
}: SceneOverviewInspectorProps) {
  const { message } = AntApplication.useApp();
  const [resourceStatsOpen, setResourceStatsOpen] = useState(false);
  const [resourceStats, setResourceStats] = useState<{
    scene: SceneDocument;
    assets: ProjectAsset[];
    value: SceneModelStatistics;
  } | null>(null);
  const [resourceStatsError, setResourceStatsError] = useState<string | null>(null);

  useEffect(() => {
    setResourceStats(null);
    setResourceStatsError(null);
  }, [scene, assets, runtimeLoading, runtimeError, contextState, operationPending, transformDragging, resourcesUnavailable]);

  const resourceStatsUnavailable =
    runtimeLoading ||
    operationPending ||
    transformDragging ||
    resourcesUnavailable ||
    contextState !== 'ready' ||
    Boolean(runtimeError);
  const currentResourceStats =
    !resourceStatsUnavailable && resourceStats?.scene === scene && resourceStats.assets === assets
      ? resourceStats.value
      : null;

  function refreshResourceStats() {
    const state = useAppStore.getState();
    setResourceStats(null);
    setResourceStatsError(null);
    if (
      !state.scene ||
      state.page !== 'editor' ||
      state.runtimeLoading ||
      state.operationPending ||
      state.transformDragging ||
      state.runtimeError ||
      state.contextState !== 'ready' ||
      resourcesUnavailable
    ) {
      return;
    }
    try {
      const runtime = getRuntime();
      if (!runtime) throw new Error('三维场景尚未就绪。');
      setResourceStats({
        scene: state.scene,
        assets: state.assets,
        value: runtime.getSceneModelStatistics(state.scene)
      });
    } catch (error) {
      setResourceStatsError(error instanceof Error ? error.message : '无法统计模型资源。');
    }
  }

  async function saveCamera() {
    const runtime = getRuntime();
    if (!runtime) {
      void message.error('三维场景尚未就绪');
      return;
    }
    try {
      const camera = runtime.captureCamera();
      await editScene((draft) => {
        draft.camera = camera;
      }, () => undefined);
      void message.success('当前视角已保存到场景，保存场景后持久化');
    } catch (error) {
      void message.error(error instanceof Error ? error.message : '无法保存视角');
    }
  }

  async function changeProjection(projection: 'perspective' | 'orthographic') {
    const runtime = getRuntime();
    if (!runtime) {
      void message.error('三维场景尚未就绪');
      return;
    }
    try {
      const camera = { ...runtime.captureCamera(), projection };
      await editScene(
        (draft) => {
          draft.camera = camera;
        },
        async (_before, after) => {
          await runtime.load(after, useAppStore.getState().assets);
        }
      );
    } catch (error) {
      void message.error(error instanceof Error ? error.message : '无法切换相机投影');
    }
  }

  return (
    <aside className="editor-side inspector-panel">
      <div className="panel-heading">
        <strong>属性检查器</strong>
      </div>
      <div className="inspector-content">
        <div className="inspector-object">
          <span className="object-symbol">◇</span>
          <div>
            <h3>场景设置</h3>
            <p>相机与场景信息</p>
          </div>
        </div>
        <div className="inspector-section">
          <h4>视角与相机</h4>
          <div className="property-row">
            <span>场景记录投影</span>
            <Select<'perspective' | 'orthographic'>
              aria-label="相机投影"
              value={scene.camera.projection}
              disabled={readOnly || operationPending || runtimeLoading || resourcesUnavailable}
              onChange={(value) => void changeProjection(value)}
              options={[
                { value: 'perspective', label: '透视' },
                { value: 'orthographic', label: '正交' }
              ]}
            />
          </div>
          <Button
            block
            icon={<CameraOutlined />}
            disabled={readOnly || operationPending}
            onClick={() => void saveCamera()}
          >
            保存当前视角
          </Button>
          <p className="dialog-hint">右上角仅切换当前浏览视角。保存当前视角并保存场景后，下次加载场景或 Viewer 时恢复。</p>
        </div>
        <div className="inspector-section">
          <h4>场景统计</h4>
          <div className="key-value">
            <span>对象数量</span>
            <strong>{scene.entities.length}</strong>
          </div>
          <div className="key-value">
            <span>文件夹</span>
            <strong>{scene.folders.length}</strong>
          </div>
          <div className="key-value">
            <span>模型三角面</span>
            <strong>
              {currentResourceStats
                ? currentResourceStats.triangles === null
                  ? '无法完整统计'
                  : currentResourceStats.triangles.toLocaleString()
                : '尚未统计'}
            </strong>
          </div>
          <Button
            block
            onClick={() => {
              setResourceStatsOpen(true);
              refreshResourceStats();
            }}
          >
            查看资源明细
          </Button>
        </div>
      </div>
      <Modal
        title="场景模型资源与统计"
        open={resourceStatsOpen}
        width={760}
        onCancel={() => setResourceStatsOpen(false)}
        footer={
          <div className="button-row">
            <Button disabled={resourceStatsUnavailable} onClick={refreshResourceStats}>
              重新统计
            </Button>
            <Button onClick={() => setResourceStatsOpen(false)}>关闭</Button>
          </div>
        }
        destroyOnHidden
      >
        <Alert
          type="info"
          showIcon
          title="统计说明"
          description="仅统计当前编辑场景已加载的模型和环境模型，按场景实例累加原始网格三角面；隐藏部分也计入。基础几何体、DXF、贴图、生成器模板和运行态实例不在此统计中。结果不代表可见面数或 GPU 实际绘制量。"
        />
        {resourceStatsUnavailable ? (
          <Alert
            type="warning"
            showIcon
            title="场景尚未就绪"
            description="资源加载或场景操作完成、相关错误处理后可重新统计；不会将旧结果作为当前结果。"
          />
        ) : resourceStatsError ? (
          <Alert type="error" showIcon title="无法统计资源" description={resourceStatsError} />
        ) : currentResourceStats ? (
          <>
            <Table<SceneModelStatistics['resources'][number]>
              size="small"
              pagination={false}
              scroll={{ x: 520, y: 320 }}
              rowKey={(item) => `${item.role}:${item.assetId}`}
              dataSource={currentResourceStats.resources}
              locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="场景中没有模型或环境模型" /> }}
              columns={[
                {
                  title: '资源',
                  key: 'name',
                  render: (_value, item) => {
                    const name = assets.find((asset) => asset.assetId === item.assetId)?.name ?? item.assetId;
                    return <span title={item.assetId}>{name}</span>;
                  }
                },
                {
                  title: '类型',
                  key: 'role',
                  render: (_value, item) => (item.role === 'model' ? '模型' : '环境模型')
                },
                { title: '场景实例', dataIndex: 'instances', key: 'instances' },
                { title: '状态', key: 'status', render: () => '已加载' },
                {
                  title: '三角面',
                  key: 'triangles',
                  render: (_value, item) => (item.triangles === null ? '无法统计' : item.triangles.toLocaleString())
                }
              ]}
            />
            <p>
              合计：
              {currentResourceStats.triangles === null
                ? '部分网格无法统计，合计不可用'
                : `${currentResourceStats.triangles.toLocaleString()} 个三角面`}
            </p>
          </>
        ) : (
          <p>场景状态已变化，请重新统计。</p>
        )}
      </Modal>
    </aside>
  );
}
