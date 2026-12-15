# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

---

## 1. Claude 专属协作与语言规范

- **沟通语言**：与用户的所有沟通（进度汇报、架构说明、问题确认、代码审查结论、总结报告）统一使用**简体中文**；命令、文件路径、代码标识符、环境变量名、HTTP 状态码与错误日志保持精确原始字符。
- **不重复维护通用规则**：项目的技术栈版本、构建/类型检查命令、跨模块架构边界、定量安全限制与 7 条架构红线已统一定义在 [`AGENTS.md`](AGENTS.md) 并通过上方 `@AGENTS.md` 自动加载。修改全仓通用规则时请直接编辑 [`AGENTS.md`](AGENTS.md)，仅将 Claude Code 专属的技能路由、MCP 编排与 `.claude/` 工具配置保留在本文件中。
- **Git 与外发操作边界**：除非用户明确指令要求，否则不要主动执行 `git commit`、`git push`、创建 PR 或启停外部生产服务。

---

## 2. 技能库与 MCP 完整路由矩阵（Skills & MCP Routing Matrix）

在开发、重构、排障或验证对应模块前，**必须先按此表调用 `Skill` 工具（或 `Read` 对应 `SKILL.md`）加载匹配技能**，以严格执行各领域的工程最佳实践。

> **技能来源说明**：
> - **项目级技能（30 项）**：位于仓库 [`.agents/skills/<name>/SKILL.md`](.agents/skills/)（由 [`skills-lock.json`](skills-lock.json) 锁定，可通过 `Skill` 工具或直接读取对应 `SKILL.md` 加载）。
> - **全局与内置技能**：位于 `~/.claude/skills/<name>/SKILL.md`、`~/.agents/skills/<name>/SKILL.md`（由 [`.agents/skills.json`](.agents/skills.json) 白名单筛选）或 Claude Code 内置技能库。

| 任务场景 / 涉及目录 | 必调技能（`Skill` 工具）或 MCP 工具 | 适用时机与可观测检查 |
|---|---|---|
| **1. 跨端 Zod 4 共享契约与独立校验器**<br>[`src/shared/`](src/shared/)、[`src/main/ipc/validation.ts`](src/main/ipc/validation.ts)、[`src/viewer/manifest.ts`](src/viewer/manifest.ts)、[`platform/scene-validator/`](platform/scene-validator/)、[`platform/dashboard-validator/`](platform/dashboard-validator/) | **项目技能**：`zod` | 修改 `ProjectDocumentSchema`、`SceneDocumentSchema`、`DashboardDocumentSchema`、IPC 参数元组或烘焙/历史包契约时调用。遵循 Zod 4（`4.6.7`）规范，所有对象启用 `.strict()` 并通过 `superRefine` 校验引用完整性；修改后必须重新执行 `node platform/scene-validator/build.mjs`、`node platform/dashboard-validator/build.mjs` 与 `npx tsc --noEmit`。 |
| **2. Electron 45 主进程、Preload、IPC、特权协议与 Worker 宿主**<br>[`src/main/`](src/main/)、[`src/preload/`](src/preload/)、[`src/shared/channels.ts`](src/shared/channels.ts)、[`src/shared/bridge.ts`](src/shared/bridge.ts) | **全局技能**：`electron`<br>**项目技能**：`security-review`、`secret-serialization` | 修改 `BrowserWindow` 安全属性、`contextBridge` 白名单、发送方校验（`src/main/index.ts`）、`twin-asset://` / `twin-history://` 特权流协议（`AssetStreamRegistry`）、`safeStorage` 凭据加密、`.twin/transactions/` 文件事务锁或 Worker Threads 宿主时调用。 |
| **3. Vite 8 / `electron-vite` 多入口构建与打包**<br>[`electron.vite.config.ts`](electron.vite.config.ts)、[`vite.viewer.config.ts`](vite.viewer.config.ts)、[`platform/web/vite.config.ts`](platform/web/vite.config.ts)、[`design/*/vite.config.ts`](design/) | **项目技能**：`vite` | 修改 Vite `8.3.5`（Rolldown/Oxc）、`electron-vite` `6.0.0` 构建入口、Web Worker / Node Worker 打包、路径别名或静态资源内联配置时调用；验证 `npm run build` 完整产出 6 个构建目标。 |
| **4. Three.js 场景基础、相机、渲染器与 GPU 生命周期**<br>[`src/engine/SceneRuntime.ts`](src/engine/SceneRuntime.ts)、[`src/engine/Environment.ts`](src/engine/Environment.ts)、[`src/viewer/`](src/viewer/) | **全局技能**：`threejs-fundamentals` | 修改透视/正交相机切换（`ORTHOGRAPHIC_HEIGHT = 10` 保持观察平面比例）、色调映射、渲染循环、窗口自适应、WebGL 上下文丢失恢复或 `AssetResources` GPU 销毁释放时调用。 |
| **5. 视口交互、射线拾取、拖放落点、外部变换工具栏与阵列拖拽**<br>[`src/engine/SceneRuntime.ts`](src/engine/SceneRuntime.ts)、[`src/engine/ArrayDragMath.ts`](src/engine/ArrayDragMath.ts)、[`src/engine/ArrayPreview.ts`](src/engine/ArrayPreview.ts)、[`src/renderer/src/features/editor/`](src/renderer/src/features/editor/) | **全局技能**：`threejs-interaction` | 修改 `Raycaster` 拾取、模型拖放视口落点（可见网格表面 → `Y=0` 地面 → 相机目标平面，包围盒底部中心对齐）、视口上方外部变换工具栏（`Q/W/E/R/L`，严禁在视口内叠加浮动变换面板）、右上角 `ViewHelper` 罗盘或 `Shift+左键` 轴向锁定直线阵列预览（`ARRAY_MAX_COUNT = 200`）时调用。 |
| **6. GLB/glTF 加载、源单位换算、默认模型库与资产管线**<br>[`src/engine/AssetResources.ts`](src/engine/AssetResources.ts)、[`src/shared/builtin-models.ts`](src/shared/builtin-models.ts)、[`resources/default-models/`](resources/default-models/) | **项目技能**：`blender-web-pipeline`<br>**全局技能**：`threejs-loaders`、`threejs-asset-pipeline` | 处理 GLB/glTF（Draco/KTX2/Meshopt）加载、源单位换算（`mm`/`cm`/`m` → 米）、9 个内置 CC0 模型 SHA-256 核对与按需入库、`KHR_materials_variants` 材质变体或资产体积优化时调用。 |
| **7. 光照规则、PBR 材质克隆、贴图与 Cycles 烘焙映射**<br>[`src/engine/Environment.ts`](src/engine/Environment.ts)、[`src/engine/BakeGeometry.ts`](src/engine/BakeGeometry.ts)、[`src/shared/bake.ts`](src/shared/bake.ts)、[`src/main/services/bake/`](src/main/services/bake/) | **全局技能**：`threejs-lighting`、`threejs-materials`、`threejs-textures` | 修改光照预设、对象/部件阴影与烘焙分类例外、程序化天空关联太阳方向光、RGBA32F 烘焙光照贴图（`lightMapIntensity = Math.PI`）、基础几何体 PBR 参数或 `extras.twinStudioParameters` 专属材质克隆（`ownedMaterials`/`ownedTextures`）时调用。 |
| **8. 模型动画、相机巡检、DXF 线框与生成器实例网格**<br>[`src/engine/SceneObjects.ts`](src/engine/SceneObjects.ts)、[`src/engine/DxfReference.ts`](src/engine/DxfReference.ts)、[`src/engine/dxf-core.ts`](src/engine/dxf-core.ts) | **全局技能**：`threejs-animation`、`threejs-geometry` | 修改 glTF 内置动画剪辑播放、相机巡检关键帧过渡、基础几何体、DXF 线框 `LineSegments` 顶点缓冲（`(x, y) -> (x, 0, -y)`）或模型生成器实例网格（`maxInstances <= 200`）时调用。 |
| **9. 渲染性能、内存预检、资源统计、着色器与后处理**<br>[`src/engine/SceneRuntime.ts`](src/engine/SceneRuntime.ts)、[`src/engine/capabilities.ts`](src/engine/capabilities.ts) | **全局技能**：`threejs-performance`、`threejs-postprocessing`、`threejs-shaders` | 优化场景切换内存预检、“查看资源明细”顶点/三角形/实例统计、大规模实例绘制性能或自定义着色器时调用。 |
| **10. Blender Cycles 烘焙脚本、UV2 展开与 `.blend` 场景验证**<br>[`src/main/services/bake/blender-script.ts`](src/main/services/bake/blender-script.ts)、[`src/main/services/bake/runner.ts`](src/main/services/bake/runner.ts)、[`resources/default-models/`](resources/default-models/) | **项目技能**：`blender-rendering`、`blender-uv-texturing`、`blender-web-pipeline`<br>**全局技能**：`blender-materials`、`blender-export`<br>**MCP**：`mcp__blender__*` | 修改 Blender 4.5 Cycles 命令行烘焙脚本（`_cycles.set_device_override`、Smart UV Project、Non-Color Float32 烘焙）、Principled BSDF 材质节点或查询 `bpy` API 文档（`search_api_docs`、`get_python_api_docs`）时调用；MCP 优先使用只读工具，`execute_blender_code` 仅作最后手段。 |
| **11. 多主题大屏中的三维地图、地球与程序化模型**<br>[`src/ui/dashboard/extended-spatial.tsx`](src/ui/dashboard/extended-spatial.tsx)、[`src/ui/dashboard/SpatialExamples.tsx`](src/ui/dashboard/SpatialExamples.tsx) | **全局技能**：`three-scope-map`、`img2threejs` | 开发或修改大屏中的 GeoJSON 地图、经纬度地球、区域下钻、点位聚合/飞线（`three-scope-map`），或按参考图生成程序化 Three.js 模型（`img2threejs`）时调用。 |
| **12. 多主题大屏图表、KPI 指标卡与数据可视化**<br>[`src/ui/dashboard/extended-charts.tsx`](src/ui/dashboard/extended-charts.tsx)、[`src/ui/dashboard/ChartExamples.tsx`](src/ui/dashboard/ChartExamples.tsx)、[`src/ui/dashboard/components.tsx`](src/ui/dashboard/components.tsx) | **内置技能**：`dataviz` | **在编写第一行图表/指标卡代码或调整分类色槽前调用**。确保 9 套运行时主题下 4 个分类色槽（`--td-chart-1..4` 蓝/橙/青绿/黄 + 虚线区分）与主题皮肤解耦、空值（`null`）断线不伪装成 `0`、附带键盘提示与无障碍数据表 `<DataTable>`，且对比度合规。 |
| **13. Ant Design 6 组件、液态玻璃主题与中台 v3 界面设计**<br>[`src/renderer/src/`](src/renderer/src/)、[`src/ui/dashboard/`](src/ui/dashboard/)、[`platform/web/src/`](platform/web/src/)、[`design/`](design/) | **项目技能**：`ant-design`、`antd`<br>**全局/内置技能**：`ui-ux-pro-max`、`anthropic-skills:frontend-design` | 开发或调试 Ant Design `6.6.8` 组件、主题 Token、Modal/Select 弹层焦点管理（确保弹层不抢占编辑器快捷键作用域 `overlaySelector`）、9 套液态玻璃主题样式（尤其默认 `azure` 主题）、响应式布局（375px–1600px 无横向溢出）或基于 [`design/platform-v3/review.html`](design/platform-v3/review.html) 基准扩展中台界面时调用。 |
| **14. React 19 + TS 组件架构、复合模式与 Zustand 5 双队列状态管理**<br>[`src/renderer/src/store/app.ts`](src/renderer/src/store/app.ts)、[`src/renderer/src/features/`](src/renderer/src/features/)、[`src/ui/dashboard/`](src/ui/dashboard/)、[`platform/web/src/`](platform/web/src/) | **全局技能**：`zustand-5`、`vercel-react-best-practices`、`vercel-composition-patterns`、`react-typescript` | 修改 `useAppStore`、`useShallow` 选择器、`mutationTail` / `editorTail` 双层串行队列、100 步撤销/重做栈（`sceneHistory.ts`）、高频 MQTT 遥测状态更新（`useRealtime.ts`）或重构大屏 72 个 `type + variant` 复合组件以消除布尔属性膨胀时调用。 |
| **15. Go 1.27 数据中台后端、MySQL 8.4、MQTT 5、Kafka 与 ClickHouse**<br>[`platform/backend/`](platform/backend/)、[`src/main/services/mqtt/`](src/main/services/mqtt/) | **项目 Go 技能群**：**前置必调 `golang-how-to`**，并按需加载 `golang-gin-api`、`golang-gin-testing`、`golang-database`、`golang-concurrency`、`golang-context`、`golang-error-handling`、`golang-design-patterns`、`golang-modernize`、`golang-safety`、`golang-security`、`golang-testing`、`golang-troubleshooting`、`golang-benchmark`<br>**项目数据/消息技能**：`mysql`、`mqtt-development`、`apache-kafka`、`clickhouse-architecture-advisor`、`clickhouse-best-practices` | **任何 Go 任务开始前必须首先调用 `golang-how-to` 进行技能路由**：<br>- Gin 路由/中间件/会话/CSRF/限流 → `golang-gin-api` + `golang-security`<br>- MySQL 8.4 迁移（`001~008`）、原生 `database/sql`、`FOR UPDATE` 父项目锁与死锁重试 → `golang-database` + `mysql`（严禁引入 ORM）<br>- `cmd/ingest` 协程池、`ackQueue`、优雅停机与 `context.WithoutCancel` → `golang-concurrency` + `golang-context`<br>- 故障排障、死锁/数据竞态定位、崩溃根因分析与 `pprof`/`dlv`/`GODEBUG` 追踪 → `golang-troubleshooting`<br>- 高吞吐性能基准测试、CPU/内存火焰图剖析与 `benchstat` 统计对比 → `golang-benchmark`<br>- MQTT v5 共享订阅/手动 QoS 1 ACK 与桌面端 `mqtts://`/`wss://` → `mqtt-development`<br>- Kafka 幂等生产者（`franz-go`，SCRAM-SHA-512 + TLS，`AllISRAcks`）→ `apache-kafka`<br>- ClickHouse OSS 时序遥测架构与 MergeTree 表设计 → `clickhouse-architecture-advisor` + `clickhouse-best-practices`（核对 31 条规则并标注来源）。 |
| **16. 防凭据序列化泄漏、自动化测试、浏览器实机核验与代码审查**<br>全仓库 [`src/`](src/)、[`platform/`](platform/)、[`.claude/launch.json`](.claude/launch.json) | **项目技能**：`secret-serialization`、`security-review`、`vitest`、`playwright-best-practices`<br>**内置/全局技能**：`code-review`、`simplify`、`browser-automation`、`run`<br>**MCP**：`mcp__Claude_Browser__preview_*` | - 新增或修改含密码、DSN、Token、Session 字段的结构体或日志/JSON/审计汇点时，**必调 `secret-serialization`**；<br>- 修改 IPC 校验、QuickJS 沙箱、`safeStorage`、SQLite WAL、Go 鉴权/迁移/受管 HTTPS 或 Node 校验子进程时，**必调 `security-review`**；<br>- 编写单元测试调 `vitest`，编写 E2E / WebGL 测试调 `playwright-best-practices`；<br>- 前端代码修改后启动 `.claude/launch.json` 对应服务，用 `preview_console_logs`、`preview_snapshot`、`preview_inspect` 与 `preview_screenshot` 实机验证；<br>- 功能收尾时调用 `simplify` 与 `code-review`。 |

Before any Go coding, review, debugging, troubleshooting, or setup task, load the `samber/cc-skills-golang@golang-how-to` skill first — it routes to whichever other Go skills the task needs.

### 明确禁止调用的技能（排他约束）
- **禁止调用 `babylonjs-engine`**：本项目纯粹基于 Three.js `0.186.0`，且明确排除旧 Babylon 项目迁移。
- **禁止调用 `threejs-react-three-fiber`**：本项目三维引擎（[`src/engine/`](src/engine/)）采用纯命令式 Three.js + TypeScript 架构，**严禁**引入 `@react-three/fiber` 或 `@react-three/drei`。
- **禁止调用 `game-development` 或引入 Go ORM 类技能**：本项目为工业级三维数字孪生编辑器与数据中台，Go 后端数据库层固定使用标准库 `database/sql` 参数化查询，严禁引入 GORM / Ent 等 ORM 框架。

---

## 3. 本地预览服务与 `.claude/` 目录规范

### 3.1 `.claude/launch.json` 命名预览服务（全量 20 项配置）
验证 Web 端、大屏组件库、UI 原型、只读 Viewer 或桌面专项回归时，**必须使用 `mcp__Claude_Browser__preview_start` 启动 [`.claude/launch.json`](.claude/launch.json) 中已登记的命名服务**，禁止使用 `Bash` 后台常驻启动相同 HTTP 服务：

#### （1）多主题大屏、设计稿与 Go 数据中台服务
| `launch.json` 配置名 | 端口 | 用途与对应入口 |
|---|---:|---|
| `dashboard-components` | `5227` | 多主题大屏组件库（63 项标准组件 / 72 个变体）与独立隔离编排工作区预览（[`design/liquid-glass/components.vite.config.ts`](design/liquid-glass/components.vite.config.ts)） |
| `liquid-glass-design` | `5226` | 液态玻璃六主题（含 `droplet` 晶露液态水滴）离线对比静态设计稿预览（[`design/liquid-glass/index.html`](design/liquid-glass/index.html)） |
| `platform-ui-v3` | `5219` | Go 数据中台管理扩展 UI v3 确认基准交互原型（20 个导航页面，[`design/platform-v3/vite.config.ts`](design/platform-v3/vite.config.ts)） |
| `platform-ui-v2` | `5212` | Go 数据中台全流程 UI v2 交互原型（16 个导航页面，[`design/platform-v2/vite.config.ts`](design/platform-v2/vite.config.ts)） |
| `platform-web-check` | `5217` | Go 数据中台正式 Web 前端开发预览（[`platform/web`](platform/web/)，代理 `/api/v1`、`/healthz`、`/readyz` 至 `127.0.0.1:8080`） |
| `platform-api-check` | `8080` | 本地隔离 MySQL 8.4.13 + Go API 基础联调服务（`start-api.ps1`，默认未挂载场景/大屏 Node 校验器脚本） |
| `platform-scene-api-check` | `8080` | 本地隔离 MySQL 8.4.13 + Go API + 场景校验器联调服务（`start-scene-api.ps1`，已注入 `TWIN_SCENE_VALIDATOR_SCRIPT`；若需联调大屏写入，需同时确保注入 `TWIN_DASHBOARD_VALIDATOR_SCRIPT`） |
| `parity-api-check` | `8080` | 中台前后端契约一致性回归测试服务（`.claude/parity-integration-20261118/start.py`） |
| `source-http-isolated-check` | `5264` | 受管 HTTPS 数据源（`managedhttp`）本地隔离回归测试服务（`.claude/http-source-check-20261119-zLSGW5/serve.py`） |

#### （2）独立只读 Viewer 专项能力回归服务
| `launch.json` 配置名 | 端口 | 用途与对应入口 |
|---|---:|---|
| `variant-viewer-check` | `5188` | 只读 Viewer `KHR_materials_variants` 材质变体切换回归预览（`.claude/variant-viewer`） |
| `history-baseline-check` | `5189` | 只读 Viewer 离线历史包（`.twin-history.zip`）基线回放回归预览（`.claude/history-baseline-viewer`） |
| `parity-release-viewer-check` | `5196` | 发布版导出 Viewer 静态运行回归预览（`.claude/parity-viewer-recheck-20261118/public`） |
| `patrol-viewer-check` | `5197` | 只读 Viewer 相机巡检路径与关键帧过渡回归预览（`.claude/patrol-viewer`） |
| `generator-viewer-check` | `5198` | 只读 Viewer 模型生成器（`generators`）动态实例网格回归预览（`.claude/generator-viewer`） |
| `parameter-viewer-check` | `5199` | 只读 Viewer `extras.twinStudioParameters` 模型参数驱动回归预览（`.claude/parameter-viewer`） |
| `script-viewer-check` | `5200` | 只读 Viewer QuickJS 参数脚本（`// twin-studio:model-parameters-v1`）沙箱授权与驱动回归预览（`.claude/script-viewer`） |

#### （3）桌面端 Electron 专项隔离调试配置
| `launch.json` 配置名 | 端口 / CDP | 用途与对应入口 |
|---|---:|---|
| `variant-check` | `5173` (CDP `9227`) | 桌面编辑器材质变体 UI 隔离 Profile 调试（`.claude/variant-ui-profile`） |
| `viewer-cancel-check` | `5175` (CDP `9228`) | 桌面编辑器导出 Viewer 取消与并发锁拦截隔离调试（`.claude/viewer-cancel-check-config.ts`） |
| `bake-readonly-check` | `5176` (CDP `9229`) | 桌面编辑器 Cycles 烘焙与只读状态保护隔离调试（`.claude/bake-readonly-check-config.ts`） |
| `keyboard-array-check-safe` | `5215` | 桌面编辑器键盘快捷键与 Shift 直线阵列拖拽隔离调试（`.claude/keyboard-array-work/config.ts`） |

### 3.2 `.claude/` 隔离运行时与工具链约定
- `.claude/toolchains/go1.27.3/go/bin/go.exe`：本机免安装的 Go `1.27.3` 工具链。
- `.claude/platform-runtime/go-mod-cache/`：Go 模块离线缓存目录，配合 `GOMODCACHE`、`GOTOOLCHAIN=local`、`GOPROXY=off`、`GOSUMDB=off` 进行确定性离线编译。
- `.claude/platform-runtime/mysql-8.4.13-extracted/` 与 `mysql-8.4.13-local/`：仅用于本地隔离联调的 MySQL `8.4.13` 实例与测试配置，**严禁将其中的测试凭据、临时数据或启动脚本（如带 `--init-file` 的旧脚本）当作通用生产部署配置**；通用生产部署脚本统一维护在 [`platform/deploy/windows/`](platform/deploy/windows/) 与 [`platform/deploy/linux/`](platform/deploy/linux/)。
- `.claude/blender-4.5.15-extracted/`：本地验证 Cycles CPU/CUDA 烘焙所使用的 Blender `4.5.15` 便携版目录。
- 编写临时回归夹具、截图或构建验证输出时，统一放入 `.claude/` 下的隔离目录，**严禁将测试夹具或临时文件混入 `src/`、`platform/`、`design/` 或 `resources/` 正式源码树**。
