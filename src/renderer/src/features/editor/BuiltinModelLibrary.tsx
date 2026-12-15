import { useState } from 'react';
import { App as AntApplication, Button, Empty } from 'antd';
import { InfoCircleOutlined } from '@ant-design/icons';
import { BUILTIN_MODELS, BUILTIN_MODEL_CATEGORIES, BUILTIN_MODEL_DRAG_TYPE, BUILTIN_MODEL_LICENSE_URL, builtinThumbnailUrl, matchesBuiltinModel } from '@shared/builtin-models';
import type { BuiltinModel } from '@shared/builtin-models';
import type { ProjectAsset } from '@shared/types';

interface BuiltinModelLibraryProps {
  projectId: string;
  query: string;
  assets: ProjectAsset[];
  canPlace: boolean;
  onPlace(modelKey: string): Promise<void>;
}

export function BuiltinModelLibrary({ projectId, query, assets, canPlace, onPlace }: BuiltinModelLibraryProps) {
  const { modal } = AntApplication.useApp();
  const [category, setCategory] = useState<string>('全部');
  const search = query.trim().toLocaleLowerCase();
  const visible = BUILTIN_MODELS.filter((model) => (category === '全部' || model.category === category) &&
    [model.name, model.category, model.description, model.author, ...model.tags].join(' ').toLocaleLowerCase().includes(search));

  function showSource(model?: BuiltinModel) {
    modal.info({
      title: model ? `${model.name} · 来源与许可` : '默认模型 · 来源与许可', width: 680,
      content: <div className="builtin-model-sources">
        <p>模型随应用离线提供，首次放置时复制模型、贴图及原始许可证到项目。重复放置复用同一资源，不会覆盖已有模型。</p>
        <p>全部采用 CC0-1.0，可用于个人、教学和商业用途，无强制署名要求。来源信息仍保留在项目资源中。</p>
        <p className="builtin-source-url">{BUILTIN_MODEL_LICENSE_URL}</p>
        <p>保留源模型的比例，按 glTF 标准米制读取；风格化模型不是实测 CAD，可在属性面板调整缩放。机械臂与输送带为静态模型，不含设备控制逻辑。</p>
        {(model ? [model] : BUILTIN_MODELS).map((item) => <div key={item.key} className="builtin-source-row">
          <strong>{item.name}</strong><span>{item.author} · {item.license}</span>
          <p>{item.description}</p><p className="builtin-source-url">{item.sourceUrl}</p>
        </div>)}
      </div>
    });
  }

  return <div className="builtin-model-library">
    <div className="builtin-model-filter">
      <div role="group" aria-label="默认模型分类">{['全部', ...BUILTIN_MODEL_CATEGORIES].map((item) => <button
        type="button" key={item} aria-pressed={category === item} className={category === item ? 'builtin-filter-chip active' : 'builtin-filter-chip'}
        onClick={() => setCategory(item)}>{item}</button>)}</div>
      <Button className="builtin-source-btn" type="text" size="small" icon={<InfoCircleOutlined />} onClick={() => showSource()}>来源与许可</Button>
    </div>
    {visible.length ? <div className="asset-card-list">{visible.map((model) => {
      const imported = assets.some((asset) => matchesBuiltinModel(asset, model));
      return <article key={model.key} className="asset-card builtin-model-card" data-builtin-model={model.key} draggable={canPlace}
        onDragStart={(event) => {
          if (!canPlace) { event.preventDefault(); return; }
          event.dataTransfer.setData(BUILTIN_MODEL_DRAG_TYPE, JSON.stringify({ projectId, modelKey: model.key }));
          event.dataTransfer.effectAllowed = 'copy';
        }}>
        <button type="button" className="asset-thumbnail" aria-label={`放置默认模型 ${model.name}`} disabled={!canPlace}
          title={`${model.description}\n拖入视口放置；双击放到视口中心`}
          onDoubleClick={() => { if (canPlace) void onPlace(model.key); }}>
          <img src={builtinThumbnailUrl(model)} alt="" draggable={false} loading="lazy" />
          <span className="builtin-model-kind">{model.category}</span>
          {imported && <span className="builtin-model-imported">已入库</span>}
        </button>
        <div className="asset-caption"><span title={model.name}>{model.name}</span><Button type="text" size="small"
          aria-label={`查看${model.name}的来源与许可`} icon={<InfoCircleOutlined />} onClick={() => showSource(model)} /></div>
        <Button className="asset-add" size="small" disabled={!canPlace} onClick={() => void onPlace(model.key)}>放到视口中心</Button>
      </article>;
    })}</div> : <Empty className="asset-empty" image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有匹配的默认模型，请调整分类或搜索词" />}
  </div>;
}
