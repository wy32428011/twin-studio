# 中台参考项目近期差异与修复建议 · 2026-11-18

本地正式 Web 已接入项目静态资产版本、受管 HTTPS 一次试读、固定输入的手工流程、成功输出目录、项目草稿整屏/组件换肤与单屏固定版独立页。仍影响实际使用的是流程在线取数与调度、爆炸图的零件/参数及跨屏目标绑定、整批发布与跨环境迁入恢复。下表将每项的本地范围和可执行的剩余验收放在同一行。

参考区间为 `891490437d31381a02a8e6d471d464a12a5a8841..c232e01046064df762cf6247b7d078b0506d535b`，共 9 个非合并提交、1 个合并节点，净变更 265 个文件，新增 16,412 行、删除 1,552 行。路由清点以区间终点为准，共 39 个 `path` 声明、38 个不同路径、33 项页面组件和 4 条重定向。`/data-flow` 同时用于父分组和组内重定向。另核对了正式后端的 55 个控制器。11 月 18–19 日的本地回执按入口计数。综合轮走进程内正式 Gin + MySQL（431 次请求、107 项断言）；旧 8080 回环 HTTP 的 61 次仅覆盖来源登记、手工结果集和大屏发布。输出目录与 HTTPS 试读各有独立专项，计数不跨轮累加。[参考路由表](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/config/routes.ts) · [综合处理器](../../.claude/parity-integration-20261118/handlers-c972dca0a7bc.json) · [回环 HTTP](../../.claude/parity-integration-20261118/http-69d80f0e.json)

## 已进入本地正式程序的能力

| 能力 | 源码已覆盖 | 对齐参考仍需补齐 |
|---|---|---|
| 项目静态资源 | 模型、环境、组合 GLB、天空盒与图片按项目检索，元数据及文件各有修订。正式处理器以跨块 PNG 回读资产 v1/v2/v3 对应文件 v1/v1/v3，14 项目录中能从首页检索到第 13 项。 | 仍缺可编辑组合及版本化依赖图、跨项目共享、批量迁移及引用保护删除。用两个同名异内容模型验收迁入预检，旧版和许可均应可追溯。[资源中心与格式边界](project-assets-20261118.md) |
| 项目数据源 | `mqtt`、`local_json`、`http_json` 可登记和启停。本地样例保留 `local_sample`。绑定获准别名的 `http_json` 可发起一次 HTTPS GET，按响应推断字段，每来源保留最近 10 次脱敏测试元数据。隔离 API、MySQL 与合成 TLS 上游完成 116 次 API 请求、40 项检查。 | 仍缺流程/组件在线取数、MQTT 订阅和 Socket 限时接收。分别验收无消息超时、取消释放和真实授权目标，不把一次试读成功标作持续在线或设备观测。[试读页面](../../platform/web/src/DataSourceHttpTests.tsx) · [试读回执](../../.claude/http-source-check-20261119-zLSGW5/api-receipt.json) |
| 手工结果集、流程与成功输出 | 手工集按固定版本读行。八类节点组成的静态流程可校验、存版本并手工运行。「结果数据集 → 流程输出」从项目级 `/flow-outputs` 按运行时名称检索所有成功快照，可追溯运行编号、固定流程和输入版本。失败无输出，零行成功保留字段。 | 101 次连续运行验证仅留最近 100 条轨迹，最早成功快照的 129 行仍能翻页。目录专项 276 次正式处理器请求、20 项断言；独立 Chromium 用正式 Web、Gin 和真实观察员会话验证了 16 项交互。尚需定时/流式物化及按旧 runId 携参重跑，用改过的输入区分原运行与新运行。[目录处理器](../../.claude/parity-integration-20261118/output-catalog-20874095344b/handlers.json) · [浏览器回执](../../.claude/parity-integration-20261118/output-catalog-20874095344b/browser.json) |
| 项目内单屏发布 | 成员可从版本历史打开独立页，按项目、大屏和版本读取不可变快照。版本冻结名称、文档、源修订和静态绑定，缺失动态值有说明。正式回环 HTTP 已回读 v1/v2，固定版标题、背景和无效直链另有合成会话夹具。 | 同版真实成员浏览器仍需分别打开 v1/v2、撤销访问后重开链接，并与正式 API 快照比对。引用屏及资源冻结、项目整批发布和三维场景部署分别验收。[独立页](../../platform/web/src/PublishedDashboard.tsx) · [固定版界面夹具](../../.claude/parity-web-recheck-20261119/release-checks.mjs) |

## 近期提交、修复建议与验收

### 主题与缩放 · `cc7b10f`、`13761f2`、`63ca2d1`、`c232e01`

`cc7b10f` 加入两套 Air-Glass，并固定组件缩放容器的 DOM 层级，解决倍率跨过 1 时输入框重挂载、筛选值丢失、数据重复请求。`5c341bd` 是合并节点。`13761f2` 仅更新版本说明。`63ca2d1` 恢复合并后的主题，调整组件预设及项目批量主题支持。`liquidDroplet` 在旧基线已存在。`c232e01` 另增钛银冰蓝，参考端批量主题白名单最终共八项。本地当前枚举为原六项加三项新 ID，共九项，默认仍为 `azure`。[参考缩放容器](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/BigscreenDesigner/components/ScaledWidgetContent.tsx#L6) · [参考批量主题](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/app/service/ProjectScreenThemeService.java#L53) · [本地持久化枚举](../../src/shared/dashboard-themes.ts#L2) · [本地主题样式](../../src/ui/dashboard/dashboard.css)

- **批量换肤。** 项目预览可选 `dashboard` 或 `widgets`。前者改 `appearance.themeId`，显式范围只计随画布换肤的组件；旧请求省略范围时保留原计数。后者只改 `styleOverrides.themeId`，`basic` 清除覆盖。正式处理器已验证九个主题、陈旧预览和跨范围冲突、并发只成功一次、第二屏写入失败整批回滚、12 屏及 32 MiB 上限、只读/归档拒写、已发布 v1 原文不动。浏览器的合成数据夹具另有七条界面记录。仍应在同版正式 Web 用卡片、图表、设备详情和按钮的继承/覆盖混排，比对实际色槽、对比度与自定义样式。[事务与上限](../../.claude/parity-integration-20261118/results.md#L31) · [界面夹具回执](../../.claude/dashboard-theme-workcheck/ui-results.json)
- **画布适配另验。** `canvas.fit` 区分 `contain`、`cover`，发布预览另有原始尺寸开关。保留可执行验收：倍率往返跨过 1，检查同一输入节点、焦点、筛选值和请求次数；以宽矮、窄高视口比对适配语义及 1:1 滚动范围。此处不将新画布专项计为已通过。[工作区](../../src/ui/dashboard/DashboardWorkspace.tsx) · [发布画布](../../platform/web/src/DashboardReleaseCanvas.tsx)

### 清理被历史磁盘故障永久阻断 · `c5a7138`

参考端通过 V93 记录运维恢复确认，将确认绑定到数据库实例、UTC 微秒故障水位和故障指纹。最近 10 分钟出现告警、发现新故障或健康检查失败时，清理继续受阻。恢复确认只写审计，删除由独立任务按执行阶段复查。本地已有审计查询，手工流程按项目轮转到最近 100 条轨迹，成功输出单独保存。系统级可配置保留策略、限量分批清理和磁盘故障恢复确认仍待实现。建议同时保存任务进度、停止原因、确认人和适用故障。验收应覆盖确认旧故障后又出现新故障：下一批停止，已提交批次保留，界面可区分“运维已确认”和“检查失败”。[参考恢复逻辑](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/operationlog/app/service/CleanupStorageHealthService.java#L43) · [本地审计查询](../../platform/backend/internal/store/audit.go)

### 完整项目归档与断线后的迁入结果 · `88c93a3`

本地项目归档切换读写状态，桌面 `exportViewer` 生成只读交付包。中台跨环境迁移还需要携带项目、资源文件和引用关系，并在写入前给出逐项预检。参考端以 V94 持久化操作 ID：文件操作前写 `PENDING`，项目与资源提交事务内写 `COMMITTED`，确认事务回滚后才写 `ROLLED_BACK`，查无记录返回 `UNKNOWN`。页面断线重开后查询原操作，并分别显示数据库结果与文件恢复情况。[参考提交凭据](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/archive/ProjectTransferOperationJournal.java#L30) · [参考迁入页](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/Project/ProjectArchiveImportModal.tsx#L107) · [本地归档状态](../../platform/backend/internal/store/projects.go#L232) · [桌面 Viewer 导出](../../src/main/services/export/index.ts#L422)

建议保留参考的条目、摘要及引用校验，并明确跨环境归档的认证要求。参考端配置密钥时提供分块 AES-GCM 与清单认证，缺少密钥时允许未签名、未加密 ZIP。目标部署应显式区分受信归档和普通导出。参考完整归档也会阻止覆盖已有同 ID 项目，对恢复尚未接通的数字孪生工程、视频库引用和无法确认归属的流程 HTTP 依赖保留阻断。**验收**覆盖提交成功但响应丢失、数据库回滚而文件补偿待查、预检发现不可迁移引用三种情况。前两种按原操作 ID 追踪，第三种在改写目标数据前列出阻断项。[归档签名策略](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/archive/ProjectTransferArchiveSigner.java#L39) · [同 ID 冲突](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/archive/ProjectTransferArchiveConflictChecker.java#L63) · [工程恢复限制](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/archive/DigitalTwinProjectArchiveContributor.java#L153)

### 请求策略、配置读取与请求前转换 · `8549ff9`、`b6ef13b`、`c232e01`

- `8549ff9` 为孪生点击参数加入 `legacy`、`declared`、`ignore` 三种策略，页面交互和时间参数分别合并。显式只读请求可按作用域合并在途调用，每个消费者可独立取消或超时，完成后移除条目。本地 `DashboardDataRuntime` 已按项目、会话、数据源、查询、模式和参数共享订阅，并处理引用计数与迟到响应。可复用该机制，补持久化请求策略和逐消费者期限。验收用两个组件发起同一只读查询，其中一个超时，另一个仍得到结果。更换项目或会话后重新请求。[参考协调器](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/BigscreenDesigner/utils/runtimeRequestCoordinator.ts#L39) · [本地运行时](../../src/ui/dashboard/data/runtime.ts#L111)
- **“配置只读一次”有明确适用范围。** 参考 `DataSourceAppService.call` 和 `prepareConcurrentHttpQuery` 使用关联配置快照。组件取数 `fetchHttpJson → callHttpJson` 仍分别读取数据源、端点和认证。性能验收应按实际入口分别计数，同时记录代理请求耗时、上游连接和响应耗时、发送字节数。结果集追加版本只取上一版本号，本地 `SaveStaticDataset` 已采用这一做法。[参考配置快照入口](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/datasource/app/service/DataSourceAppService.java#L338) · [组件取数入口](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/datasource/app/service/DataSourceAppService.java#L395) · [本地版本锁读](../../platform/backend/internal/store/datasets.go#L149)
- `b6ef13b` 加入 HTTP Query 键值配置、请求前转换和脱敏预览。参考在可终止 Worker 内执行转换，仅接受 `query`、`headers`、`body` 输出，默认期限 1000 ms。目标可优先支持声明式映射，确需脚本时复用本地隔离与资源限额设计。验收要求同一配置“预览→测试”只转换一次，修改配置后重新准备，超时或输出无效时业务请求数为零，预览及日志中凭据不可见。[请求准备](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/BigscreenDesigner/utils/prepareHttpDataSource.ts#L27) · [预览快照生命周期](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/BigscreenDesigner/utils/useDataSourceTests.ts#L62) · [本地脚本隔离](../../src/engine/model-script.worker.ts)
- `c232e01` 补上必填点击参数。缺字段、`null` 或空白字符串应撤下旧设备结果并停止查询，`0`、`false` 均可参与查询。验收应给固定参数、页面参数和时间参数各放入一个同名字段，确认它们都无法代替缺失的点击值。[必填判断](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/BigscreenDesigner/utils/requestPolicy.ts#L21)

### 图表显隐、同译名与发布语言快照 · `b6ef13b`

参考端在隐藏图表首次获得有效尺寸时重新测量，区分单系列 `null` 与 `0`，并在发布或归档中冻结引用屏所需词条和回退语言。本地 `TrendChart` 已有 SVG `viewBox`、缺失断线和可访问数据表，多系列也有独立 `series.id`。实际缺口在分类与图例：扩展图表按 `point.label` 合并分类，同名可能合并或触发重复校验，图例缺少独立显隐操作。建议为分类保存稳定 ID，译文只用于展示。验收覆盖隐藏后首次显示、两个分类译名相同、两个同译名系列独立开关、`null` 与 `0` 同时出现，以及修改词库后旧发布版仍保留原译文。[参考尺寸修复](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/BigscreenDesigner/utils/observeChartSize.ts#L4) · [参考语言冻结](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/app/service/ScreenI18nSupport.java#L24) · [本地趋势图](../../src/ui/dashboard/components.tsx#L253) · [本地分类合并](../../src/ui/dashboard/extended-charts.tsx#L30)

### 场景新窗口、爆炸图与跨屏联动 · `c456f3e`、`c232e01`

- `c456f3e` 修复嵌入主场景打开新窗口后的运行权限，详情框继续使用独立限制。本地 Viewer 已支持包内多场景切换，并核对项目、场景和修订。中台应复用受控发布地址，只在用户触发时打开新窗口。验收覆盖页内切换、成功打开指定发布版，以及浏览器阻止弹窗时可见的提示。[参考主场景组件](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/BigscreenDesigner/components/BabylonRuntimeWidget.tsx#L760) · [本地 Viewer](../../src/viewer/main.ts#L357)
- `c232e01` 用 V95 区分 `SCENE` 和 `INSPECTION`，旧记录按 `SCENE` 处理。按钮及按钮组子项按设备类型绑定固定 `modelId/versionId`。文件、设备类型、零件和元数据取自同一版本；带参数配置的高模还核对设备参数快照。中台项目资产已有用途/设备类型字段、自包含 GLB 校验及固定版本元数据与文件读取。仍缺爆炸图按钮到模型版本的绑定、到同版零件/设备参数快照的解析和引用保护。验收时发布绑定模型 v1 的按钮，另存文件、零件和元数据 v2 后原按钮仍显示 v1；缺固定依赖时显示原因。[参考模型版本](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-model/src/main/java/com/centraldataplatform/twin/model/app/service/ModelAppService.java#L1140) · [参考固定版本加载](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/BigscreenDesigner/utils/inspectionAction.ts#L97) · [本地资产契约](../../src/shared/schema.ts)
- 跨屏目标由 `{projectId, screenId, widgetId}` 唯一确定。参考端遍历完整分页，当前屏采用未保存组件，宿主只将操作交给身份匹配且已加载的实例。目标已有屏内显隐、互斥组、浮层和变量。中台还需项目级目录、宿主握手、选择代次，以及保存、发布、克隆、移出和删除时的反向引用校验。验收用同项目两屏的同名组件，快速从设备 A 切至 B 后重载详情，只有目标实例可接收 B 的零件选择。独立标签页或失效目标应说明原因。[参考项目目录](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/BigscreenDesigner/utils/projectRuntimeDirectory.ts#L13) · [参考反向引用](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/app/service/ScreenInspectionReferenceService.java#L52) · [本地屏内联动](../../src/ui/dashboard/interaction-runtime.ts#L237)

## 最新路由与目标程序映射

下表按业务入口对应正式程序。路由名称可不同，判断依据是可操作的页面、授权接口及持久化结果。

| 参考路由 | 本地正式入口与后续工作 |
|---|---|
| `/login`、`/`、`/dashboard`、`/liquid-console` | 登录和会话 API 已有。`/` 是到 `/dashboard` 的重定向。工作台已有真实项目和设备入口，还需跨模块汇总及独立错误态。单一模块失败时，其余结果应可用。 |
| `/projects`、`/scenes` | 项目与场景列表、基础几何编辑、修订保护及归档只读已有。资源绑定、跨项目克隆迁入及完整项目配置待补。Web 编辑器已明确提示模型、脚本和设备绑定的限制。[编辑范围检查](../../platform/web/src/EditorPage.tsx#L34) |
| `/model`、`/models`、`/env-models`、`/combo-models`、`/skyboxes`、`/videos`、`/bigscreen-icons` | `/model` 重定向至 `/models`。本地项目目录可过滤模型用途、设备类型与标签。元数据更新复用文件，替换文件产生新文件修订。视频、自定义图标、跨项目绑定与引用保护删除仍缺。删除被引用资源前须列出受影响项目及版本。[项目资源中心](project-assets-20261118.md) |
| `/bigscreen`、`/screens`、`/bigscreen-designer`、`/bigscreen-designer/editor/:id`、`/bigscreen-designer/preview/:id` | `/bigscreen` 重定向至 `/screens`。可编辑草稿、屏内预览及批量切换整屏或组件主题。草稿按 ID 深链与跨屏预览另验：同时打开已保存 A 与未保存 B，应标明来源，离开预览保留 B。 |
| `/bigscreen-designer/published/:id`、`/publish` | 已有项目成员固定版本的独立单屏页。以两条固定直链核对历史版本、无权与未登录状态。跨屏资源冻结、项目批次及场景包部署分别按实际依赖验收。[独立发布页](../../platform/web/src/PublishedDashboard.tsx) |
| `/data-flow`、`/data-flow/data-sources`、`/data-flow/datasets` | `/data-flow` 兼作分组及重定向。可登记来源、用本地样例推断或单次试读受管 HTTPS；在结果数据集可选人工或项目成功输出。用生产授权目标验证真实适配，在外部物化后按来源、版本和运行 ID 回查。 |
| `/data-flow/designer`、`/data-flow/designer/canvas` | 流程列表、固定节点及连线配置、图校验、版本保存、手工执行、成功输出与失败轨迹均已接通。拖线画布、连接器节点、调度和对外 API 待补。保存分支、合并与空结果，在计划时间验证固定版运行及失败重试。[流程专题](project-flows-20261118.md) |
| `/data-flow/visual-apps`、`/visual-apps/:id/published` | 待补可视化数据应用的配置、发布及指定版本运行入口。已有大屏文档和静态结果集可作为输入。 |
| `/data-flow/run-logs`、`/data-flow/mqtt-data`、`/data-flow/alerts` | 手工流程日志可查每个节点，过期成功输出可独立翻页。按旧 runId 携参重跑、设备消息查询、告警规则与处置仍缺。用乱序、超时、无消息样本核对时间来源，保留 `unverified`。[本地消息接入](../../platform/backend/internal/ingest/bridge.go) |
| `/system`、`/system/users`、`/system/roles` | `/system` 是分组。参考用户及角色页均明确标为第二阶段占位。本地已有账号创建、用户查询、项目成员和角色操作，保留现有可用能力。动态角色配置应按独立需求评估。[参考用户页](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/System/User/index.tsx#L5) · [参考角色页](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/System/Role/index.tsx#L5) · [本地权限管理](../../platform/web/src/AccessPage.tsx) |
| `/system/device-types`、`/system/menu-configs`、`/system/configs`、`/system/i18n`、`/system/operation-logs` | 本地已有审计查询。设备类型、菜单图标、品牌、语言词库和运行日志管理需分别接入授权读写。参考配置页的品牌、日志和 nginx 有对应能力，存储、DataFlow 和安全策略子项明确标为“预留配置”。[参考配置页](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/System/ConfigManagement/index.tsx#L10) · [本地审计页](../../platform/web/src/AuditPage.tsx) |

无独立菜单的后端能力也按业务划分：单个项目资产已有固定修订、受权附件和摘要回读；通用文件目录、编辑器工程版本及依赖图、SOURCE/DIST 发布包、孪生激活、历史控制与读取、集成项目树、MQTT/Socket 测试和流程 API 发布须分别从项目级 API、持久化记录及授权结果取证。[控制器逐项索引](reference-capability-index-20261118.md#controllers)
