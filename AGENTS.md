# AGENTS.md

本文件是 `Twin Studio`（`F:\trhee-3d-editor`）仓库中跨 AI 编程代理（Claude Code、Codex、Cursor、Amp、Jules 等）共享的项目级唯一事实源（Single Source of Truth）。维护多工具共享规则时请直接修改本文件，避免在多个指令文件中重复抄写相同规则。

---

## 1. 项目概览与交付边界

`Twin Studio` 包含三部分解耦但共享核心契约与组件库的工程：

1. **数字孪生桌面编辑器与独立只读 Viewer**（根目录 [`src/`](src/)）：基于 Electron `45.1.0`、React `19.3.1`、TypeScript `5.9.3`、Three.js `0.186.0`、Zustand `5.0.16`、Ant Design `6.6.8`、Zod `4.6.7`、Node.js 内置 `node:sqlite`（WAL 模式）与 `quickjs-emscripten` `0.32.0` 构建的多场景三维数字孪生编辑器与离线只读查看器。
2. **多主题液态玻璃大屏组件库与编排工作区**（[`src/ui/dashboard/`](src/ui/dashboard/)）：包含 `1~63` 项标准组件目录（共 72 个 `type + variant` 注册表定义，`componentVersion: 1`）与 9 套持久化运行时主题（[`DASHBOARD_THEME_IDS`](src/shared/dashboard-themes.ts)，默认 `azure`），在桌面端 TitleBar 大屏弹窗、Go 数据中台 Web 端及独立预览服务（端口 `5227`）三端直接共用同一套 React + TypeScript 源码。
3. **Go 数据中台（已独立剥离至 `F:\数据中台`）**：原位于本仓库 `platform/` 下的 Go 后端（`backend/`）、React 前端（`web/`）、场景/大屏独立校验器（`scene-validator/`、`dashboard-validator/`）、接口契约（`contracts/`）、部署脚本（`deploy/`、`build-release.ps1`）以及对应自包含共享源码（`shared-src/`）和本地 Go 1.27.3 工具链缓存（`toolchains/`）已整体剥离至独立目录 `F:\数据中台`。本仓库当前聚焦于桌面编辑器与只读 Viewer。

**边界不变量**：桌面本地项目/Viewer 与独立目录 `F:\数据中台` 彻底解耦；如修改桌面端 `src/shared/` 契约或 `src/ui/dashboard/` 组件，需按需同步核对 `F:\数据中台\shared-src\` 的跨端协议一致性。

---

## 2. 技术栈、固定版本与离线工具链要求

| 子系统 | 核心技术与固定版本 | 运行时 / 工具链要求 |
|---|---|---|
| **桌面端与只读 Viewer** | Electron `45.1.0`、`electron-vite` `6.0.0`、Vite `8.3.5`（Rolldown/Oxc）、React `19.3.1`、TypeScript `5.9.3`、Three.js `0.186.0`、Zustand `5.0.16`、Ant Design `6.6.8`、Zod `4.6.7`、MQTT `5.16.1`、`@linkiez/dxf-renew` `9.0.1`、`quickjs-emscripten` `0.32.0`、`fflate` `0.8.3`、`archiver` `8.0.0`、`@noble/hashes` `1.8.0` | Node.js `>=22.13.0`（使用内置 `node:sqlite` 与 `worker_threads`） |
| **静态光照烘焙** | Blender Cycles CPU / CUDA 后台命令行烘焙管线（[`src/main/services/bake/`](src/main/services/bake/)） | Blender `>=4.0`（本机便携验证环境位于 `.claude/blender-4.5.15-extracted/`） |
| **Go 数据中台后端** | Go `1.27.0`、Gin `v1.12.0`、`go-sql-driver/mysql` `v1.10.1`、`eclipse/paho.golang` `v0.23.0`、`twmb/franz-go` `v1.22.2`、`golang.org/x/crypto` `v0.58.0`、`golang.org/x/term` `v0.47.0` | Go `>=1.27`（若系统 PATH 未安装，使用 `.claude/toolchains/go1.27.3/go/bin/go.exe`，离线模块缓存位于 `.claude/platform-runtime/go-mod-cache`） |
| **中台 Node 校验子进程** | [`platform/scene-validator/`](platform/scene-validator/) 与 [`platform/dashboard-validator/`](platform/dashboard-validator/)（esbuild 打包复用 [`src/shared/`](src/shared/) 契约） | API 服务器须提供 Node.js `>=22.13.0` 运行时与构建后的 `dist/validator.cjs` |

---

## 3. 常用开发、构建与跨端契约联动验证命令

> 当前仓库 `src/` 与 `platform/backend/` 未检入常驻单元测试文件（无 `*test*`、`*spec*`、`*_test.go`）。每次代码变更后，必须通过下表对应的静态类型检查、编译构建、独立校验器打包与预览运行检查来验证正确性。

### 3.1 桌面端、共享引擎与只读 Viewer（工作目录：仓库根目录）

- **安装依赖**（包含 Electron 与 Vite 构建工具，勿加 `--omit=dev`）：
  ```bash
  npm ci
  ```
- **启动 Electron 桌面开发环境（带 HMR）**：
  ```bash
  npm run dev
  ```
- **全量 TypeScript 严格类型检查**（修改 `src/`、`electron.vite.config.ts`、`vite.viewer.config.ts` 后的必跑检查）：
  ```bash
  npx tsc --noEmit
  ```
  *可观测检查*：命令退出码为 `0` 且无任何类型诊断输出。
- **构建 Electron 主进程/Worker/Preload/Renderer 与独立 Viewer 运行包**：
  ```bash
  npm run build
  ```
  *可观测检查*：生成 `out/main/index.js`、`out/main/history-worker.js`、`out/main/dxf-validator.js`、`out/preload/index.js`、`out/renderer/index.html` 及 `out/viewer/index.html`。注意：[`src/viewer/index.html`](src/viewer/index.html) 中的 `<meta name="twin-viewer-runtime" content="10" />` 必须与 [`src/viewer/manifest.ts`](src/viewer/manifest.ts) 的 `VIEWER_RUNTIME_VERSION = '10'` 一致；在桌面端执行导出 Viewer（`exports:viewer`）前必须先构建生成匹配的 `out/viewer/index.html`。
- **打包 Windows x64 NSIS 桌面安装程序**：
  ```bash
  npm run build:desktop -- --x64 --publish never
  ```

### 3.2 多主题大屏组件库独立预览（工作目录：仓库根目录）

- **启动多主题大屏组件库与隔离工作区预览（监听 `http://127.0.0.1:5227`）**：
  ```bash
  npm exec -- vite --config design/liquid-glass/components.vite.config.ts
  ```
  *可观测检查*：访问根路径自动跳转至 `/design/liquid-glass/components.html`，可在“组件库”（63 项标准组件）与“大屏编辑”（隔离编排画布）双视图间切换，且 9 套注册主题全部可切换无控制台报错。

### 3.3 Go 数据中台与独立校验器（已迁至 `F:\数据中台`）

> Go 数据中台后端、Web 前端、场景/大屏校验器及发布脚本已从本仓库剥离并独立部署于 `F:\数据中台`（自带 `shared-src/` 与 `toolchains/go1.27.3`）。请直接切换到 `F:\数据中台` 查看其 `README.md` / `AGENTS.md` 并执行中台相关的安装、构建、测试与发布命令。

---

## 4. 高层架构、跨模块数据流与定量安全边界

### 4.1 跨端共享契约层（`src/shared/`）
- **路径别名**：`@shared/*` → `src/shared/*`，`@engine/*` → `src/engine/*`，`@renderer/*` → `src/renderer/src/*`。
- **全栈单源 Schema**：[`src/shared/schema.ts`](src/shared/schema.ts)（`ProjectDocumentSchema`、`SceneDocumentSchema`、`AssetManifestSchema`）和 [`src/shared/dashboard.ts`](src/shared/dashboard.ts)（`DashboardDocumentSchema`）使用 Zod 4 `.strict()` 与 `superRefine` 定义严格校验（UUID v4、有限数值、非零四元数、无环目录树、禁止路径穿越）。
- **旧版场景显式迁移门禁**：[`src/main/util/scene-validation.ts`](src/main/util/scene-validation.ts) 中的 `rejectEmbeddedMqttCredentials`（拒绝含内嵌 MQTT 用户名、口令或敏感 URL 查询参数的旧场景）与 `requireExplicitBindingTtl`（强制 `mqtt.bindings[].ttlMs` 显式声明有限正整数或 `null`）在桌面端打开、保存、另存为、草稿备份、开启历史录制以及中台 `scene-validator` 中均强制执行。
- **跨端复用与无损门禁**：`src/shared/` 同时被 Electron 主进程、桌面渲染进程、独立只读 Viewer、中台 Web（[`platform/web/src/api.ts`](platform/web/src/api.ts)）以及中台 Node 校验子进程直接引用。中台校验器在 Zod 校验前后额外强制执行 `preservesNumbers`（拒绝 IEEE-754 双精度数值精度丢失）与 `preservesInput`（拒绝 Schema 静默丢弃未知字段）。

### 4.2 桌面端进程安全边界与双层串行状态流（`src/main/`、`src/preload/`、`src/renderer/`）
- **IPC 白名单、发送方核对与特权协议**：
  - 所有 IPC 通道（82 个 `invoke` 请求通道 + 8 个主进程推送事件通道）必须在 [`src/shared/channels.ts`](src/shared/channels.ts) 声明，在 [`src/preload/index.ts`](src/preload/index.ts) 按 9 个命名域通过 `contextBridge.exposeInMainWorld('twinStudio', bridge)` 暴露固定方法（严禁暴露原始 `ipcRenderer`），并在 [`src/main/ipc/validation.ts`](src/main/ipc/validation.ts) 配置对应的 Zod 严格元组参数校验。
  - [`src/main/context.ts`](src/main/context.ts) 定义主进程服务上下文接口（`MainServicesContext`）；[`src/main/index.ts`](src/main/index.ts) 实现 `context.handle` / `context.emit` 的发送方严格核对（`event.sender === window.webContents`、`event.senderFrame === window.webContents.mainFrame`、`trustedDocument(frame.url)`），在导出、烘焙或历史打包进行中拦截项目切换/关闭通道（`projectTransitionChannels` + `hasActiveTasks`），向独立分区 `twin-studio-editor` 注入会话 CSP，并注册 `twin-asset://`（项目资源）与 `twin-history://`（历史版本快照资源）两个特权流式协议（配合 [`src/main/util/asset-stream.ts`](src/main/util/asset-stream.ts) 的 `AssetStreamRegistry` 在关闭项目时安全排空文件流句柄）。
- **渲染态双层串行队列与 100 步撤销栈**：
  - [`src/renderer/src/store/app.ts`](src/renderer/src/store/app.ts)（Zustand 5）通过 `mutationTail` Promise 队列串行化所有场景草稿克隆、`SceneDocumentSchema.parse` 校验、主进程 `dirty` 状态同步（`mutateScene`）与落盘保存（`saveScene`）；只读项目、拖拽/加载中、WebGL 上下文非 `ready` 或存在 `runtimeError` 时拒绝保存。
  - [`src/renderer/src/features/editor/sceneOps.ts`](src/renderer/src/features/editor/sceneOps.ts) 通过 `editorTail` Promise 队列串行化编辑器操作（`editScene`）与三维引擎 `SceneRuntime` 同步，在 [`src/renderer/src/features/editor/sceneHistory.ts`](src/renderer/src/features/editor/sceneHistory.ts) 维护最多 **100 步**结构化差异撤销/重做栈（`SceneHistoryEntry`）；当 `SceneRuntime` 同步异常时自动回滚 `SceneDocument` 与三维运行态。
- **主进程事务恢复与三大 Worker / 子进程隔离**：
  - **多步文件事务**（[`src/main/services/projects/index.ts`](src/main/services/projects/index.ts)）：资源导入、删除、烘焙提交与场景保存在 `.twin/transactions/<uuid>.json` 记录事务日志；打开项目时若发现任何未完成事务锁或未知字段，立即将项目标记为 `recoveryRequired: true` 与 `readOnly: true`。
  - **SQLite 历史录制 Worker**（[`src/main/services/history/host.ts`](src/main/services/history/host.ts) + [`worker.ts`](src/main/services/history/worker.ts)）：通过 Win32 `DeviceIoControl` 校验项目必须位于本机非可移动物理磁盘（SATA/RAID/NVMe 的固定 NTFS/ReFS 卷），拒绝网络盘/USB/虚拟盘；在 Worker Thread 中使用 `node:sqlite`（`PRAGMA trusted_schema = OFF`、`STRICT` 表、`SCHEMA_VERSION = 3`），写操作单连接，分页读取使用独立的只读 WAL 快照连接（上限 32 个）。
  - **Blender Cycles 烘焙子进程**（[`src/main/services/bake/`](src/main/services/bake/)）：在 `.twin/bake-staging/<jobId>` 准备无外部 URI 的 `input.glb`，剥离 `PYTHON*`/`BLENDER_*` 环境变量并设置 `PYTHONNOUSERSITE=1` 后，以 `--background --factory-startup --disable-autoexec --python-exit-code 3` 启动已核对 SHA-256 的 Blender `>=4.0`；使用 `_cycles.set_device_override` 强制指定设备（禁止 GPU 失败时静默回退 CPU），将 Cycles 无颜色漫反射间接光按 `lightMapIntensity = Math.PI` 转为 Three.js 辐照度（`.uv` 与 `.rgba32f`），复核文件句柄身份与摘要后通过硬链接（`fs.link`）原子提交到 `assets/packages/<assetId>/`。
  - **导出阶段 DXF 校验 Worker**（[`src/main/services/export/dxf-validator.ts`](src/main/services/export/dxf-validator.ts)）：在导出项目包、独立 Viewer 或离线历史包时，通过 Node.js `worker_threads` 子线程复用 [`src/engine/dxf-core.ts`](src/engine/dxf-core.ts) 异步校验全部被引用的 DXF 资产。

### 4.3 三维引擎运行时与沙箱 Worker（`src/engine/`、`src/viewer/`）
- **原子场景加载**：[`src/engine/SceneRuntime.ts`](src/engine/SceneRuntime.ts) 作为 `SceneDocument` 的纯运行态投影，在 `load()` 中先于后台异步完成模型、纹理、PMREM 天空和烘焙贴图的准备并检查 `SupersededError`，全部就绪后才原子替换当前场景与相机（透视/正交相机切换基于 `ORTHOGRAPHIC_HEIGHT = 10` 保持观察平面比例）；中途失败则完整回滚并保留原场景、相机视角和选区。
- **引用计数资源池与材质隔离**：[`src/engine/AssetResources.ts`](src/engine/AssetResources.ts) 使用 `ResourceCache<T>` 与 `Lease` 管理 glTF（Draco/KTX2/Meshopt）、HDR/EXR 与 DXF 的 GPU 生命周期。修改实例透明度、`KHR_materials_variants` 或 `extras.twinStudioParameters` 参数时，**必须克隆专属材质/贴图**（存入 `ownedMaterials`/`ownedTextures`），严禁污染共享缓存中的原始资产。
- **Web Worker 沙箱**：
  - [`src/engine/dxf.worker.ts`](src/engine/dxf.worker.ts)：异步解析文本 DXF（15s 超时，块深度 `<= 16`，展开图元 `<= 50,000`，线段 `<= 1,000,000`），将二维 `(x, y)` 映射为三维地面 `(x, 0, -y)` 并通过 `Transferable` 零拷贝传回 `Float32Array`。
  - [`src/engine/model-script.worker.ts`](src/engine/model-script.worker.ts)：参数脚本首行必须为 `// twin-studio:model-parameters-v1`，文件 `<= 64 KiB` 且每次会话须经用户核对 SHA-256 显式授权（单场景最多 8 个）。每次消息在独立 Web Worker 的全新 `quickjs-emscripten` 实例中运行（内存上限 `16 MiB`、调用栈 `512 KiB`、CPU 中断 `250ms`、Worker 超时 `5s`），同步执行 `updateModel(parameters, message)` 后立即销毁运行时与 Worker；输出仅作为运行态临时参数，不写入场景文件，历史回放不执行脚本。

### 4.4 多主题液态玻璃大屏运行态与契约（`src/ui/dashboard/`、`src/shared/dashboard*.ts`）
- **9 套持久化运行时主题**：[`src/shared/dashboard-themes.ts`](src/shared/dashboard-themes.ts) 的 `DASHBOARD_THEME_IDS` 定义了 9 套合法持久化主题 ID：`glacier`（冰川白玻）、`obsidian`（曜石黑玻）、`aurora`（极光青玻）、`champagne`（暖金香槟玻）、`azure`（幽蓝液态玻璃，`DEFAULT_DASHBOARD_THEME` 默认主题）、`droplet`（晶露液态水滴）、`airGlassCyan`（青空毛玻璃）、`airGlassLight`（浅雾毛玻璃）、`titaniumIceBlue`（钛空冰蓝）。画布根容器通过 `data-dashboard-theme`、`data-color-scheme`、`data-fixed-frame`、`data-motion` 与 `data-transparency` 属性驱动样式。
- **数据源、安全字段路径与联动状态机**：支持 4 类数据源（`static`、`desktop-mqtt`、`desktop-history`、`platform-query`）与 8 种组件数据形状（`kpi`、`series`、`table`、`statusList`、`hierarchy`、`relation`、`spatial`、`sceneRef`）。字段路径提取器（[`src/ui/dashboard/runtime.tsx`](src/ui/dashboard/runtime.tsx)）显式拦截 `constructor`、`prototype`、`__proto__` 与控制字符（最大深度 `<= 32`）；组件交互状态机单次事件最多触发 `64` 条联动规则，防止循环触发风暴。
- **中台大屏静态安全白名单**：[`platform/dashboard-validator/validator.ts`](platform/dashboard-validator/validator.ts) 在 Schema 校验基础上，仅放行 `kind === 'static'`（无 `referenceId`）的数据源、`mode === 'static'`（且非 `sceneRef`/`mediaRef`）的查询，以及 `safeTypes` 白名单中的 48 个纯静态展示型 `type/variant` 组合（拒绝桌面实时回控、三维场景绑定与外部媒体引用组件）。

### 4.5 Go 数据中台（`platform/`）
- **后端进程与内部包职责**（[`platform/backend/`](platform/backend/)）：
  - `cmd/bootstrap`：校验 `-username` 与 `-display-name`，强制要求交互式终端（`term.IsTerminal`）两次输入 `12~72` 字节有效 UTF-8 密码（读取后立即 `clear(password)` 清零内存），在 MySQL 命名锁下执行嵌入 SQL 迁移并生成 `cost=12` 的 bcrypt 摘要初始化唯一初始管理员（用户表非空时拒绝）。
  - `cmd/api`：提供 `/healthz`、`/readyz`（实时调用 `store.SchemaReady` 核对全部 11 个迁移版本）与 `/api/v1/*`。非 GET/HEAD/OPTIONS 请求强制匹配 `Origin == TWIN_PUBLIC_ORIGIN`；登录接口 `POST /api/v1/session` 要求 `X-Twin-Client: session-v1` 头、4 并发登录信号量与防枚举虚拟 bcrypt 比对；会话使用 `HttpOnly`、`SameSite=Strict` Cookie（`twin_session`）配合常量时间比对的 `X-Twin-Session` 请求头（不一致返回 `409 SESSION_CHANGED`）。浏览器端通过 Web Locks API（`twin-studio-session-transition`）与 `BroadcastChannel` 协调多标签页登录/退出。
  - `cmd/ingest`：基于 MQTT 5 共享订阅（`$share/<group>/v1/devices/+/telemetry`，非回环地址强制 `mqtts://`，并在 Paho `client.Ready()` 前阻塞持久会话早期 `PUBLISH`）与 Kafka 幂等生产者（`twmb/franz-go`，强制 `TWIN_INGEST_KAFKA_TLS=true` 与 `SCRAM-SHA-512`，密码从文件读取后立即清零）。仅在 Kafka `AllISRAcks` 落盘回调成功后才通过异步 `ackQueue` 发送 MQTT QoS 1 手动 ACK；若收到 QoS 2 报文或 QoS 0 写入失败则立即停机报错；原始消息在当前阶段统一标记为 `unverified`。
  - **核心内部包**：`internal/store`（MySQL 8.4 连接池、命名锁迁移状态机 `001_initial.sql`~`011_system_settings.sql`、历史基线逐项比对 `migrate_legacy.go`、死锁重试 `withDeadlockRetry`）、`internal/api`（项目/场景/大屏草稿与发布快照 `dashboard_releases`/批量换肤/设备/成员/数据源/静态数据集 `static_datasets`/分块项目三维资产 `project_assets`/有向无环图数据编排流 `project_flows`）、`internal/scenevalidation`（最大 4 路并发 Node 校验子进程池，剥离 `TWIN_DB_DSN` 等敏感环境变量，未配置校验器脚本时按 fail-closed 返回 `503`）、`internal/managedhttp`（仅读取 `TWIN_HTTP_ENDPOINTS_FILE` 预置的 `https://` 端点，禁重定向，响应 `<= 256 KiB`，单端点 1 并发 / 全局 4 并发，仅按 `previewPaths` 暴露字段类型并在观测启动后通过 `context.WithoutCancel` 保证审计独立落库）。
- **父项目行级锁与资产深度校验不变量**：
  - 所有项目下属写操作（场景、大屏、发布快照、设备、成员、数据源、数据集、项目资产、编排流）必须在事务内执行 `SELECT ... FROM projects WHERE id = ? FOR UPDATE` 锁定父项目行、校验 `expectedRevision <= 9007199254740991`、推进版本并同事务写入 `audit_events`。
  - 项目三维/图像资产上传（`internal/api/project_assets*.go`）限制单文件 `<= 16 MiB`（分 `256 KiB` MEDIUMBLOB 块落库，单项目配额 `512 MiB` / `4096` 版本），且由纯 Go 深度校验 GLB 2.0（禁止外部 URI/script/shader，仅白名单 `KHR_*`/`EXT_mesh_gpu_instancing` 扩展，内嵌贴图预算 `<= 16 Mi` 像素）、Radiance RGBE HDR 与单部件扫描线 OpenEXR 2（解压上限 `64 MiB`）。
- **已接入模块与开源目标选型区分**：`platform/backend/go.mod` 当前已实际接入 MySQL 8.4、MQTT v5 与 Kafka；ClickHouse OSS、Valkey、SeaweedFS、Apache BifroMQ、Grafana OSS 属于架构红线批准的免费开源自托管目标选型（尚未在 `go.mod` 中封装客户端），编写代码时切勿臆造不存在的内部存储包装层。

### 4.6 关键定量硬边界速查表

| 子系统 / 边界项 | 硬性定量上限与校验规则 | 权威源码位置 |
|---|---|---|
| **Cycles 烘焙管线** | 输入 GLB `<= 512 MiB`（无外部 URI）；分块 `<= 4 MiB`；运行时/输出包 `<= 1 GiB`；分辨率 `<= 8192`；采样 `<= 4096`；对象 `<= 512`；`lightMapIntensity = Math.PI` | [`src/shared/bake.ts`](src/shared/bake.ts)、[`src/main/services/bake/`](src/main/services/bake/) |
| **QuickJS 参数脚本** | 首行 `// twin-studio:model-parameters-v1`；脚本 `<= 64 KiB`；输入 `<= 128 KiB`；输出 `<= 64 KiB`（`<= 64` 键）；内存 `<= 16 MiB`；栈 `<= 512 KiB`；CPU 中断 `250ms`；超时 `5s`；单场景授权 `<= 8` 个 | [`src/engine/ModelScript.ts`](src/engine/ModelScript.ts)、[`src/engine/model-script.worker.ts`](src/engine/model-script.worker.ts) |
| **DXF 解析沙箱** | 仅支持文本 DXF（`$INSUNITS` 为 `mm`/`cm`/`m` 或显式指定）；块嵌套 `<= 16`；展开图元 `<= 50,000`；线段 `<= 1,000,000`；超时 `15s` | [`src/engine/dxf-core.ts`](src/engine/dxf-core.ts)、[`src/engine/dxf.worker.ts`](src/engine/dxf.worker.ts) |
| **编辑器场景与实例** | 撤销/重做栈 `100` 步；模型生成器 `maxInstances <= 200`；Shift 直线阵列 `ARRAY_MAX_COUNT = 200`；区域视角 `MAX_REGION_VIEWS = 256` | [`src/shared/schema.ts`](src/shared/schema.ts)、[`src/renderer/src/features/editor/sceneHistory.ts`](src/renderer/src/features/editor/sceneHistory.ts) |
| **SQLite 历史库** | `SCHEMA_VERSION = 3`；单页 `500` 条 / `4 MiB`；单事件载荷 `<= 64 MiB`；只读 WAL 快照连接 `<= 32`；审计日志分页 `50` 条 | [`src/main/services/history/worker.ts`](src/main/services/history/worker.ts) |
| **Viewer 离线历史包** | `VIEWER_RUNTIME_VERSION = '10'`；ZIP 包 `<= 128 MiB`；解压总计 `<= 256 MiB`；单条目 `<= 64 MiB`；条目数 `<= 4096`；最大压缩比 `100:1`（拒绝符号链接与可执行扩展名） | [`src/viewer/manifest.ts`](src/viewer/manifest.ts)、[`src/viewer/archive.ts`](src/viewer/archive.ts)、[`src/shared/history-bundle.ts`](src/shared/history-bundle.ts) |
| **Go 中台 API 与校验器** | 校验子进程输入/输出 `<= 32 MiB`、JSON 深度 `<= 128`、最大 `4` 并发；项目资产单文件 `<= 16 MiB`（`256 KiB` 分块，项目配额 `512 MiB`）；受管 HTTPS 响应 `<= 256 KiB`；编排流节点 `<= 12` | [`platform/backend/internal/`](platform/backend/internal/) |

---

## 5. 核心领域与 UI/UX 硬约束（架构红线）

1. **Three.js 官方原生能力优先**：
   - 当开发或修改三维渲染、相机控制、射线拾取、变换手柄、加载器或数学计算时，**必须直接使用 `three` 0.186 官方公共 API 与 `three/addons`**。
   - **严禁**引入 `@react-three/fiber`、`@react-three/drei` 等 JSX 包装库，**严禁**回退或混用 Babylon.js。官方 API 未覆盖的业务编排（如 100 步场景撤销栈、Shift 直线阵列预览、多选世界变换）在 `src/engine/` 与 `src/renderer/` 中自主实现，无需等待外部参考源码。
2. **模型拖放视口落点规范**：
   - 当处理资源面板或默认模型库（[`resources/default-models/`](resources/default-models/)，9 个 CC0 工业/机房模型）的模型放置交互时，**必须支持直接拖入三维视口并在鼠标释放位置生成实例**（双击或点击“放到视口中心”仅作为辅助入口，不得取代视口拖放）。
   - *可观测检查*：`SceneRuntime.getPlacementPoint` 优先命中可见网格表面，次选 `Y=0` 地面，无法命中时回退至过当前相机目标的视点平面，且模型包围盒底部中心与落点精确对齐。
3. **模型变换工具必须位于三维视口外部**：
   - 当设计或修改编辑器中的移动、旋转、缩放、选择、坐标空间（世界/局部）切换及阵列净间距控件时，**必须将其固定在三维视口上方的外部编辑工具栏（[`ViewportTools.tsx`](src/renderer/src/features/editor/ViewportTools.tsx) / [`ArrayDragTools.tsx`](src/renderer/src/features/editor/ArrayDragTools.tsx)）中**，且仅在编辑模式显示。
   - **严禁**在三维视口画面内叠加浮动变换面板或卡片遮挡模型画面（视口右上角的方向导航罗盘 `ViewHelper` 除外）。
4. **Go 数据中台免费开源硬约束**：
   - 当为 `platform/` 选型或实现 MQTT Broker、生产集群、消息流、缓存、数据库或对象存储连接能力时，**所有组件及集群/桥接能力必须 100% 免费开源且支持自托管**（如 Apache BifroMQ、Apache Kafka、Valkey、ClickHouse OSS、MySQL Community、SeaweedFS 开源版、Grafana OSS）。
   - **严禁**依赖需要商业许可证解锁的集群功能（如 EMQX 5.9+ 商业集群）、付费桥接连接器、试用版许可或未维护的旧版本。
5. **中台 UI 确认基准（v3）与原型先行**：
   - `platform/web/` 的正式界面以用户已确认的**管理扩展 UI v3**（[`design/platform-v3/review.html`](design/platform-v3/review.html)，含脚本、大屏、存储、日志清理共 20 个页面入口，兼容 v2 [`design/platform-v2/review.html`](design/platform-v2/review.html)）为唯一基准。
   - 后续按 v3 实施已确认页面时直接沿用既有布局与交互，**不要向用户重复索取相同 UI 确认**；若涉及超出 v3 的重大改版或全新业务流程，须先提供可交互 UI 原型供审阅。严格区分演示数据与真实后端接口，未接通的能力在正式界面中保持明确禁用或诚实提示。
6. **多主题大屏组件库一致性**：
   - 修改 `src/ui/dashboard/` 时，以 [`src/shared/dashboard-themes.ts`](src/shared/dashboard-themes.ts) 的 `DASHBOARD_THEME_IDS`（9 套主题）为持久化标识清单，在桌面端、中台 Web 与独立预览端验证所有注册主题可切换。默认主题由同一文件的 `DEFAULT_DASHBOARD_THEME`（`azure`）定义。
   - 组件持久化身份固定使用 `type + variant`（`componentVersion: 1`），目录编号 `1~63` 仅用于检索；图表 4 个分类色槽（`--td-chart-1..4`：蓝/橙/青绿/黄，辅以不同虚线 `strokeDasharray`）与主题皮肤解耦，缺失数据（`null`）必须断线（`StackedAreaChart` 下层缺失时上层停止累加置为 `null`）或显示空状态/`'缺失'`，**严禁将 `null`/无观测伪装为 `0`**。
7. **数据诚实性与安全边界**：
   - **严禁**在 `scene.json`、历史库、Viewer 导出包、代码仓库或日志中写入明文 MQTT 密码、数据库 `TWIN_DB_DSN` 或会话令牌；桌面端持久 MQTT 凭据仅允许 `mqtts://` 或 `wss://` 并通过 Electron `safeStorage` 存储在系统用户目录。
   - **严禁**用模拟数据、未验证 MQTT 消息（`unverified`）、接收时间（`timeBasis: received`）或场景默认位置冒充已确认的真实设备历史状态。
   - 遇到 `.twin/` 未完成事务锁或 MySQL 迁移失败状态（`running` / 校验和不匹配）时，程序必须拒绝写入/启动并保留现场供备份诊断，**严禁**编写自动删除锁文件、强行抹除迁移状态表或静默覆盖损坏资源的逻辑。

---

## 6. 项目级技能库基线（`.agents/skills/` 与跨工具编排规范）

仓库内 [`.agents/skills/`](.agents/skills/) 已通过 [`skills-lock.json`](skills-lock.json) 锁定安装 **30 项项目级专用技能**，并由 [`.agents/skills.json`](.agents/skills.json) 统一管理本地与全局技能的白名单及排他黑名单（明确排除 `babylonjs-engine`、`threejs-react-three-fiber`、`game-development`）：

| 领域分类 | 仓库内置项目级技能（`.agents/skills/<name>/SKILL.md`） | 触发场景与核心约束 |
|---|---|---|
| **跨端契约、构建与测试** | `zod`、`vite`、`vitest`、`playwright-best-practices` | 修改 `src/shared/` 契约遵循 Zod 4（`4.6.7`）`.strict()` 规范；修改 Vite 8.3.5 / `electron-vite` 配置调 `vite`；编写单元与 E2E/WebGL 测试调 `vitest` 与 `playwright-best-practices`。 |
| **Ant Design 6 组件体系** | `ant-design`、`antd` | 开发桌面端（`src/renderer/`）与中台 Web（`platform/web/`）的 Ant Design `6.6.8` 组件、主题 Token 与 Modal/Select 弹层焦点管理时调用；优先使用离线 `@ant-design/cli` 查询 API，严禁耦合 `.ant-*` 内部 DOM。 |
| **Blender 烘焙与三维管线** | `blender-rendering`、`blender-uv-texturing`、`blender-web-pipeline` | 维护 `src/main/services/bake/` Cycles 烘焙脚本、UV2 展开、Non-Color 光照贴图或 `resources/default-models/` GLB 资产管线时调用。 |
| **Go 1.27 数据中台工程** | `golang-how-to`、`golang-gin-api`、`golang-gin-testing`、`golang-concurrency`、`golang-context`、`golang-database`、`golang-design-patterns`、`golang-error-handling`、`golang-modernize`、`golang-safety`、`golang-security`、`golang-testing`、`golang-troubleshooting`、`golang-benchmark` | 维护 `platform/backend/` 时按下方 Always-load 指令首先加载 `golang-how-to` 进行多技能编排；排障/死锁/竞态诊断调 `golang-troubleshooting`，性能基准与 `pprof`/`benchstat` 剖析调 `golang-benchmark`；数据库访问坚持原生 `database/sql` 参数化查询与 `FOR UPDATE` 显式事务，**严禁引入 GORM 等 ORM**。 |
| **开源存储与实时消息流** | `mysql`、`clickhouse-architecture-advisor`、`clickhouse-best-practices`、`mqtt-development`、`apache-kafka` | 编写或审查 MySQL 8.4 迁移/索引调 `mysql`；设计/审查 ClickHouse OSS 遥测表结构与查询必调 ClickHouse 双技能（核对 31 条规则并标注来源）；桌面与中台 MQTT v5 调 `mqtt-development`；Kafka 幂等生产/消费调 `apache-kafka`。 |
| **安全审计与防凭据泄漏** | `secret-serialization`、`security-review` | 新增或修改含密码、DSN、Token、Session 的结构体或日志/JSON 序列化汇点时必调 `secret-serialization`；涉及 IPC、沙箱、加密凭据、SQL 迁移或鉴权边界时必调 `security-review`。 |

Before any Go coding, review, debugging, troubleshooting, or setup task, load the `samber/cc-skills-golang@golang-how-to` skill first — it routes to whichever other Go skills the task needs.

## Required Go skills

The following Go skills from `samber/cc-skills-golang`（已内置于 `.agents/skills/golang-*`）MUST always be applied when working on `platform/backend/`. Load them at the start of every Go-related task, regardless of whether the user explicitly mentions them:

- `samber/cc-skills-golang@golang-how-to`（本地技能名：`golang-how-to`）
- `samber/cc-skills-golang@golang-gin-api`（本地技能名：`golang-gin-api`）
- `samber/cc-skills-golang@golang-database`（本地技能名：`golang-database`）
- `samber/cc-skills-golang@golang-concurrency`（本地技能名：`golang-concurrency`）
- `samber/cc-skills-golang@golang-context`（本地技能名：`golang-context`）
- `samber/cc-skills-golang@golang-error-handling`（本地技能名：`golang-error-handling`）
- `samber/cc-skills-golang@golang-design-patterns`（本地技能名：`golang-design-patterns`）
- `samber/cc-skills-golang@golang-modernize`（本地技能名：`golang-modernize`）
- `samber/cc-skills-golang@golang-safety`（本地技能名：`golang-safety`）
- `samber/cc-skills-golang@golang-security`（本地技能名：`golang-security`）
- `samber/cc-skills-golang@golang-testing`（本地技能名：`golang-testing`）
- `samber/cc-skills-golang@golang-gin-testing`（本地技能名：`golang-gin-testing`）
- `samber/cc-skills-golang@golang-troubleshooting`（本地技能名：`golang-troubleshooting`）
- `samber/cc-skills-golang@golang-benchmark`（本地技能名：`golang-benchmark`）
