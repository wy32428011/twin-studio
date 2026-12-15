# 项目资源中心

已确认的 v3 资源页现在按所选项目读取 MySQL 中的真实文件与版本。编辑者可以导入资源、追加版本和替换文件。只读成员可以检索、查阅和下载。分类卡使用图标表示资产类型，详情中的文件名、字节数、摘要、来源和修订均来自当前选择的版本。

## 参照和格式

参照固定于 `central-data-platform@c232e01046064df762cf6247b7d078b0506d535b`。核对了 `twin-module-model`、`twin-module-env-model`、`twin-module-combo-model`、`twin-module-skybox` 的控制器和业务模型。参照品的模型用途和设备类型筛选、环境模型源单位、组合模型导出的 GLB、天空盒文件替换，分别对应以下入口。Web 布局沿用 [v3 资源页](../../design/platform-v3/src/pages/projects/AssetsPage.tsx)。

| 分类 | 可上传文件 | 随版本保存的信息 |
| --- | --- | --- |
| 三维模型 `model` | 自包含 `.glb` 2.0 | `SCENE` 场景低模或 `INSPECTION` 巡检高模、可选设备类型、`m` / `cm` / `mm` 源单位 |
| 环境模型 `environment` | 自包含 `.glb` 2.0 | 源单位、标签、许可 |
| 组合模型 `combo` | 已合并为单个 `.glb` 2.0 的组合 | 源单位、标签、许可。参照品的组合工程、ZIP 迁移与组合编辑属于另一流程 |
| 天空盒 `skybox` | `.hdr` 或 `.exr` | 原文件、摘要、标签、许可 |
| 图片 `image` | `.png`、`.jpg`、`.jpeg` | 原文件、摘要、标签、许可。后两种扩展的格式代码均为 `jpeg` |

- GLB 校验 2.0 文件头、1 MiB 以内的 JSON、缓冲区及视图边界、场景与网格索引、节点无环和访问器布局。访问器计算体积累计最多 64 MiB。内嵌图片须通过 PNG/JPEG 完整解码，模型内合计最多 16,777,216 像素。允许的扩展包括 Draco、网格量化、GPU 实例、灯光、纹理变换及所列 PBR 材质扩展。未知扩展、外部 URI、脚本、外部着色器、KTX2 与 Meshopt 会被拒绝。具体允许列表在 [Go 格式校验器](../../platform/backend/internal/api/project_assets_files.go)。这项结构校验不对任意模型的视觉效果或压缩几何解码结果作保证。
- HDR 识别 Radiance RGBE 的 `-Y +X` 方向，支持连续像素与逐扫描线 RLE。EXR 接收版本 2 的单部件、升序扫描线文件，压缩方式为 `NONE`、`ZIPS` 或 `ZIP`。通道须为 Y、RGB 或 RGBA，同一文件各通道统一使用 HALF 或 FLOAT。EXR 解压总量最多 64 MiB。
- 单张图片或天空盒单边最多 8192，总像素最多 8,388,608。独立 PNG/JPEG 校验解码终点。项目对大屏视频、云对象存储、在线三维预览、组合 ZIP 和拖放进场景的接入另计，本交付使用 MySQL 文件分块和附件下载。

## 读写契约

所有路径以 `B = /api/v1/projects/{projectId}/assets` 为基址。认证沿用会话 Cookie 及匹配的 `X-Twin-Session`。`POST`、`PUT` 同时核对 `Origin`。

| 方法 | 路径 | 请求和成功响应 |
| --- | --- | --- |
| `GET` | `B` | 项目内当前版本列表，返回 `{items, limit, offset, hasMore}` |
| `POST` | `B` | multipart 首先提交 `metadata`，再提交 `file`。返回 `201` 和 v1 |
| `GET` | `B/{assetId}` | 返回最新完整版本元数据 |
| `PUT` | `B/{assetId}` | multipart 首先提交 `metadata`，可附 `file`。返回 `200` 和新版本 |
| `GET` | `B/{assetId}/versions` | `limit`、`offset` 分页，按修订号倒序返回相同列表结构 |
| `GET` | `B/{assetId}/versions/{revision}` | 返回该修订保存时的完整元数据 |
| `GET` | `B/{assetId}/versions/{revision}/download` | 返回该修订引用的文件字节、`Content-Length`、`X-Content-SHA256` 和附件头 |

`metadata` 是第一个不带 `filename` 的 UTF-8 JSON 文本部件，最多 8192 字节。13 个字段均须显式提供，字段名区分大小写，不接受重复、未知或 `null` 字段。下例创建一张自有图片。`expectedRevision` 在创建时取项目当前修订，在追加版本时取资产当前修订。

```json
{
  "projectId": "31cfccad-2847-4772-b60e-f9d7fe022c6c",
  "id": "79abfc93-28d9-4835-88f6-ea942d344fe5",
  "expectedRevision": 0,
  "rightsConfirmed": true,
  "name": "循环泵铭牌",
  "kind": "image",
  "modelPurpose": "",
  "deviceType": "",
  "sourceUnit": "",
  "tags": ["循环泵"],
  "license": "owned",
  "attribution": "项目设备组拍摄",
  "sourceUrl": ""
}
```

版本 JSON 包含 `projectId`、`id`、`revision`、`fileRevision`、`createdBy`、`createdAt`、`name`、`kind`、`modelPurpose`、`deviceType`、`sourceUnit`、`tags`、`license`、`attribution`、`sourceUrl`、`fileName`、`format`、`byteSize` 和 `sha256`。`rightsConfirmed` 进入审计。正式主契约已挂载 `assetList`、`asset`、`assetVersions`、`assetVersion`、`assetDownload` 五个 Path Item。[OpenAPI 资源契约](../../platform/contracts/project-assets.yaml) · [主契约](../../platform/contracts/openapi.yaml)

## 检索、权限及版本回读

- `q` 对名称、原文件名和每个独立标签作大小写折叠后的字面比较。`match=contains` 为默认包含匹配，`prefix` 仅匹配开头，`exact` 匹配完整字段。查询 `mps` 能以 `contains` 命中 `PumpSet`，以 `prefix` 得到空结果。`%` 与 `_` 都按普通字符处理。
- `kind`、`format`、`modelPurpose`、`deviceType`、`tag` 均可与 `q` 叠加。`deviceType` 完整匹配且区分大小写，`tag` 完整匹配且忽略大小写。SQL 在授权项目范围内先筛选再分页。目录按资产 ID 固定升序，追加新版保持已有资产的排序位置。每个分页请求读取当时的数据，同时发生增删或筛选条件变化时应重新检索。`limit` 默认 50，范围 1–100，`offset` 默认 0，最大 1,000,000。Web 每页 12 项。
- 项目内编辑权限、归档状态和预期修订均在锁定父项目行后复核。资产、文件块、项目修订递增和 `asset.create` / `asset.version.create` 审计同事务提交。只读写入返回 `403`，跨项目或撤权后读取返回 `404`，归档写入或过期修订返回 `409`。归档成员仍可读取已有版本。
- 文件限 16 MiB，256 KiB 一块，最多 64 块。每项目最多 4096 个版本和 512 MiB 的已存文件字节。仅元数据更新只占一个版本。单进程允许 3 个上传或下载占用传输名额，已满返回 `429 ASSET_BUSY`。文件读取和格式验证有大小上限，验证完成后才写入数据库。
- 每版须填写权利人或署名，明确确认项目内存储、共享及下载权。可选 `owned`、`CC0-1.0`、`CC-BY-4.0`。第三方资源须提供 HTTPS 原始许可来源，URL 中不得含凭据、查询串和片段。系统保留提交人的声明和版本信息，第三方权属由提交人核实。

假设 v1 上传文件 A，v2 只调整名称和标签，v3 换成文件 B。下载 v1 和 v2 均读取文件修订 1 的 A，元数据分别取自 v1、v2。下载 v3 读取文件修订 3 的 B。复用字节的版本保留文件原有许可、署名及来源。文件始终由项目、资产、文件修订和块序号定位。

下载在同一个只读事务快照中校验连续块序号、长度和 SHA-256，然后以 `application/octet-stream`、`attachment`、`nosniff`、`no-store`、`default-src 'none'; sandbox` 返回。附件名为 `asset-{assetId}-v{revision}.{format}`。原名只作展示元数据。Web 在触发下载前再次检查附件名、实际字节数、摘要和会话。上传和下载均拒绝跟随重定向。

## 验证回执

| 范围 | 实际结果 |
| --- | --- |
| Go | 项目内 Go 1.27.3 离线 `vet -mod=readonly ./...` 与 `build -mod=readonly ./cmd/api ./cmd/bootstrap ./cmd/ingest` 均退出 0 |
| 格式与元数据 | `go test` 通过 `-overlay` 读取 `.claude/project-assets-check-20261118-lKIgRU/asset_formats_test.go`，21 个正反格式用例全部通过。另通过查询参数、重复标签和许可来源断言 |
| Three.js 0.186.0 | 项目自带 `GLTFLoader` 读出三角形的 3 个顶点。`HDRLoader` 读出 1×1 连续与 8×1 RLE。`EXRLoader` 对 NONE RGB、ZIPS Y、ZIP RGB 均读出 16×18 的纹理 |
| TypeScript / Web | 使用根目录共享的 TypeScript 5.9.3 对 `platform/web/tsconfig.json` 独立 `--noEmit`，退出 0。`npm --prefix platform/web run build -- --outDir <隔离目录>/web-dist` 退出 0，生成 `index.html` 和资源页 JS、CSS。Vite 报告现有 Three.js 和 Ant Design 公共包超过 500 kB |
| Web 文件客户端 | 使用实际 `saveAsset`、`readAssetVersion`、`downloadAsset` 与隔离的 Fetch 响应。2 次保存、2 次版本读取、3 次带会话的下载请求全部符合预期，回读字节一致。缺少 `Content-Length` 的分块附件可下载，摘要变化或会话失效均未触发下载。夹具位于 `.claude/project-assets-check-20261118-lKIgRU/check-client.ts` |
| OpenAPI | PyYAML 逐一解析 23 个不同的本地和外部 `$ref`，从主契约五个项目资源 URI 解析到 7 个唯一 HTTP 操作 |
| MySQL 8.4.13 / 正式 Gin 处理器 | 最终综合回归完成 186 次正式路由请求和 70 项业务断言。资产部分覆盖跨块 PNG 上传、v2 沿用文件、v3 替换、三个修订的元数据与附件逐字节回读、历史分页、跨项目可见性、归档写入和审计。8 组标签组合检索均得到预期修订。回执位于 `.claude/parity-integration-20261118/handlers-e765399b1158.json` |
| 项目内跨页检索 | 同一项目有 14 项资产，未筛选列表每页 12 项。只读成员从第一页发起 `match=exact` 检索，唯一命中目录第 13 项。修改它的名称后，两页的 14 个 ID 顺序逐位一致，旧名称返回空页，新名称命中 v2，文件修订仍为 1。详见同一回执中的 `assetPagination` |

`/security-review` 需要 Git 工作树，本次工作目录未提供 Git 元数据。此次核对使用针对新增文件的 `code-review`、源码复查、正式处理器回归和隔离格式夹具。浏览器外观和交互的集成验收由主会话记录。
