# Twin Studio 参考功能对照与修复建议

参考快照固定于 2026-11-18，本地行为按 11 月 18–19 日已有回执更新。桌面参考固定在 `babylon-3d-plus@389cd1e461b0425c211b653055d5c8a825d6220c`，中台参考固定在 `central-data-platform@c232e01046064df762cf6247b7d078b0506d535b`。本地交付技术栈为 Three.js、Electron、React 和 Go，正式中台使用已确认的 v3 界面。

## 对照口径

桌面参考的 `docs/features.md` 有 84 个列表条目，部分条目同时描述多个交互或验证程序。中台参考的 `frontend/config/routes.ts` 有 39 个 `path` 声明，其中 33 个指定页面组件。后端主源码有 55 个 `*Controller.java`。这些数字分别用于定位业务入口、交互及 API，不能相加当作完成率。本机旧中台镜像 `891490437d31381a02a8e6d471d464a12a5a8841` 与固定远端之间有 265 个变更文件。固定提交、完整目录和测试证据决定每一行的状态。

## 影响用户数据和操作的差异

| 业务能力 | 固定参考证据 | 本地实现位置 | 核对结果与验收操作 |
|---|---|---|---|
| 区域视角 | 桌面 `docs/features.md` 第 41–45 行 | `RegionViews.tsx`、`SceneRuntime.ts`、`src/viewer/` | 已可捕获透视/正交镜头、改名、排序、单步撤销并落盘重开，旧文档缺省为空。Viewer v9 从已挂载场景与历史修订取书签，切换失败保留 r1，重试后进入 r2。隔离浏览器在独立页和跨源 iframe 各通过 16 项相机检查。待在正式大屏宿主操作下拉框并对照同批 SOURCE/DIST。[区域与导出核验](../../.claude/parity-region-validated-WA4MgF/verify.mjs) · [Viewer 相机回执](../../.claude/viewer-region-camera-J0URn6/after-result.json) |
| 场景全屏 | 桌面第 120 行 | `useSceneFullscreen.ts`、`src/viewer/fullscreen.ts` | Windows 原生窗口已验证编辑/运行模式的按钮、F11/Esc、拒绝全屏时的窗口内回退、组字焦点与切场后迟到授权。同场景保留镜头和选区。正式大屏嵌入时仍要从 Viewer 触发全屏、观察外层 KPI 和退出后的焦点。[原生回执](../../.claude/desktop-fullscreen-fCobCV/acceptance.json) |
| 文件夹整理与树剪贴 | 桌面第 95–96、103–104 行 | `SceneTree.tsx`、`sceneTreeClipboard.ts` | Delete 解散文件夹并提升直属内容，递归删除须另行确认。树内复制包含空目录和后代，粘贴重建内部 ID、保留资产引用，可一步撤销。浏览器夹具验证右键、快捷键与 WebGL 选区。仍需在原生桌面用含锁定项的父子混选复验，并补实体菜单的资源库定位。[树交互回执](../../.claude/scene-tree-clipboard-20261118/browser-check.log) |
| 跨页项目检索 | 中台 `/projects` 和 `ProjectController` | `platform/backend/internal/store/projects.go`、`ProjectsPage.tsx` | 已在服务端先限定成员可见项目再筛选、分页，第 13 条以后的目标、中文及字面 `%`、`_` 已有处理器回读。界面复验时分别改变列表条件和工作区当前项目，确认两者独立。 |
| 数据源 | `DataSource*`、`MqttSubscribeTestController`、`SocketReceiveTestController` | `DataSourcesPage.tsx`、`data_source_http.go`、迁移 008 | 本地样例标作 `local_sample`。已绑定项目端点别名的 `http_json` 可显式做一次受管 HTTPS GET，从响应推断字段，每来源仅保留最近 10 次脱敏元数据。试读不将正文写成数据集。MQTT/Socket 限时探测和流程内在线取数仍缺。分别用获准测试源验证无消息、超时与取消后的连接释放。[HTTPS 回执](../../.claude/http-source-check-20261119-zLSGW5/api-receipt.json) |
| 结果数据集 | `DatasetController`、`DatasetV2Controller` | `DatasetsPage.tsx`、`/datasets`、`/flow-outputs` | 「人工录入」可选不可变版本分页读行。「流程输出」汇集本项目所有成功运行，可按运行时流程名筛选并追溯流程版本、固定输入及运行编号。失败运行不入目录，零行成功仍有字段。101 次运行后仅留最近 100 条轨迹，旧快照 129 行仍能分页读回。待按外部来源验收在线查询、定时及流式物化。[目录回执](../../.claude/parity-integration-20261118/output-catalog-20874095344b/handlers.json) |
| 单屏发布 | `ScreenPublishController`、`ProjectScreenPublishController`、`/bigscreen-designer/published/:id` | `dashboard_release.go`、`DashboardReleasesPage.tsx`、`PublishedDashboard.tsx` | 已保存草稿生成不可变发布版，成员可从历史打开按项目/大屏/版本定位的独立页。正式 HTTP 已读回两版快照。登录成员打开两条固定直链并逐版比对画布与草稿修订，仍需同一 Web/API 的证据。跨屏依赖冻结、项目整批发布、场景部署各自验收。[固定版界面夹具](../../.claude/parity-web-recheck-20261119/release-checks.mjs) |
| 数据库升级与就绪 | 本地业务表 001–008 | `platform/backend/internal/store/{db,migrate,migrate_legacy}.go` | 已从只计数改为核对内嵌迁移清单。九组隔离库覆盖空库、旧版升级、历史库接管重启，以及异常结构、`running`、错误校验和和未知版本的拒绝。[迁移回执](../../.claude/parity-integration-20261118/migration-cb457edff3.json) |

## 其余业务覆盖与依赖

| 业务域 | 参考入口 | 本地现有基础 | 补齐路径与可观测标准 |
|---|---|---|---|
| 项目工程与编辑器发布 | `EditorProjectController`、`EditorProjectVersionController`、`EditorProjectPublishController`、`DigitalTwinController` | 本地项目、导出 Viewer、中台场景文档 | 工程 SOURCE 与 Viewer DIST 引用同一份资产快照。上传失败后可续传，版本冲突保留本地修改，远端发布能按版本读回。 |
| 静态项目资产与迁移 | 模型、环境、组合、天空盒、视频、图标及 `ProjectTransferArchive*` | 项目资源中心接入模型/环境/组合 GLB、HDR/EXR、PNG/JPEG，按项目和资产 ID 分页检索不可变版本。 | 正式处理器以跨块 PNG 比对三版原字节，资产修订 1/2/3 对应文件修订 1/1/3，更名不换文件，替换文件不覆盖旧版。仍缺可编辑组合、视频/自定义图标、跨项目共享和可恢复整包迁移。迁入中断后按原操作 ID 查提交结果，再逐项比对引用与摘要。[资产专题](project-assets-20261118.md) |
| 流程与运行 | `DataFlow*`、`FlowApiPublishController`、`DataJobLogController` | 项目流程固定 005 手工集版本，以八类登记节点校验、保存并按指定流程版本手工执行。 | 已回读旧版输入、逐节点失败/跳过轨迹和成功输出。仍缺连接器节点、定时/流式运行、对外 API 和按旧 runId 携参重跑。复验时先改上游，再按旧运行重跑，核对独立运行 ID、实际输入版本及输出。[流程专题](project-flows-20261118.md) |
| 批量组件换肤 | `ProjectScreenThemeController` | 整屏范围只改 `appearance.themeId`，组件范围改 `styleOverrides.themeId`，`basic` 清除覆盖并恢复继承。 | 已核对逐组件影响数、锁内复核、失败整批回滚、重复应用零更新、12 屏/32 MiB 上限和已发版原文。补视觉验收时将继承、覆盖及自定义样式混排，跨主题核对固定分类色与对比度。[事务回执](../../.claude/parity-integration-20261118/results.md#L31) |
| 大屏交互与可视化应用 | `VisualApp*`、`ScreenController`、`TwinIntegrationController` | 共享组件、屏内联动和项目内单屏固定版 | 仍需请求前转换、跨屏目标校验、爆炸图固定零件/设备参数，以及可视化应用发布。发布引用屏 A 后更新目标屏 B，原版须读回同一 B 与模型修订；失效目标须说明原因。 |
| 运维、权限与系统配置 | `System*`、`MenuIconConfigController`、`I18nController`、`DeviceTypeController`、`OperationLogController`、`RunLogCleanupController` | 会话、三种角色、项目成员、服务端审计 | 核对系统角色和菜单、设备类型、多语言、品牌、存储及清理记录。删除前应可预估范围，清理失败须保留现场并能恢复。 |
| 实时、历史和告警 | `MqttLatestController`、`HistoryController`、`HistoryReadController`、`DataFlowAlertController` | 本地 SQLite 历史与中台原始遥测信封 | 验收跨设备、启动序号、设备时钟、接收时间、断点和乱序；消息未经验证时保留 `unverified`，无观测返回空值。 |
| 桌面开场、特效及设备动作 | `docs/features.md` 第 7–37、107–123 行 | 原生 Three.js 场景、模型参数、沙箱脚本、巡检与生成器 | 按组件逐项建立场景参数、编辑控件、运行时及 Viewer 回归。运动方向应由设备观测和对应动作触发，模型消失或信号过期须撤掉指示。 |
| 桌面缓存、模型同步及渲染性能 | `docs/features.md` 第 39、47–76、89–94 行 | 运行期资源池、原子切场、资源统计、Cycles 烘焙 | 缓存须按资产内容、投影所需能力及引擎版本隔离，发布中途替换资源应可检出。容量和帧耗时保留测试场景、硬件和条件。 |

## 修复建议

| 优先级 | 不合理的行为及影响 | 修复或验证方法 |
|---|---|---|
| 高 | 整理文件夹影响整棵树，解散与删除不能混作同一命令。 | 保留已实现的默认解散和递归删除确认。原生桌面复验混合选区、空目录、锁定成员，撤销后比对整树 ID、引用与顺序。 |
| 高 | 后续迁移若改写已分发 SQL，升级库会拒绝启动。 | 001–008 已有九组迁移回执。后续改动追加新迁移，用已应用旧版且有业务数据的库升级并重启，比较既有资产、输出及发布快照。 |
| 高 | 单屏冻结草稿后，引用的屏、模型和资源仍可能随编辑漂移。 | 记录依赖身份与固定修订。整批发布遇到一份无效草稿时，所有屏的版本数应保持原值；有效批次可按 ID 查回。 |
| 高 | 模型名称相同或从不同环境导入时，错误关联会替换用户资产；参考实现还含平台相关的执行路径。 | 以项目、资源 ID、修订和包内路径确认身份。脚本执行使用本地沙箱和授权，迁入凭据须单独处理。 |
| 高 | HTTP 接入、任意脚本、归档导入和可公开工件混用同一信任边界，会暴露内部配置。 | 分开执行、存储与发布权限，外部连接采用已授权的目标和协议，日志仅记标识/结果，下载时逐次校验项目访问权限。 |
| 中 | 当前页关键词筛选仍会漏掉较早的审计记录。 | 项目与资产跨页检索已各有第 13 项回读。审计检索应在全体授权记录上先筛后分页，并验证同名项目的不可见记录不会泄露。 |
| 中 | 把接入配置、样例字段或消息接收时间显示成设备状态，会误导运行判断。 | UI 显示输入来源与观测时刻，展示 `null`、失联与空结果，真实连接需有独立探测和运行证据。 |
| 中 | 已确认的原型菜单、桌面本地导出、项目内大屏快照都容易被误计为中台生产能力。 | 各项验收分别从正常界面、持久化读回、错误路径和真实依赖取证。为功能缺口保留明确入口和复验条件。 |

## 验证记录

各行给出所引回执自己记录的范围。请求、断言、浏览器交互及迁移场景分别计量，不累计重跑。

| 检查入口 | 已有回执及其范围 |
|---|---|
| 正式 Gin + MySQL 综合轮 | `httptest.NewRecorder` 调用正式处理器，431 次请求、107 项断言通过。覆盖资产版本/检索、静态流程、项目检索、整屏和组件换肤，含事务回滚与锁内复核。[综合回执](../../.claude/parity-integration-20261118/handlers-c972dca0a7bc.json) |
| 旧版回环 HTTP | 61 次正式 HTTP 请求覆盖来源登记、手工结果集、两个发布快照及权限。该回执没有走后续新增路由。[HTTP 回执](../../.claude/parity-integration-20261118/http-69d80f0e.json) |
| 成功输出目录专项 | 276 次进程内正式处理器请求、20 项断言通过。其中一项引用独立 Chromium 的 16 项交互：正式生产 Web 连接回环 Gin 和同一隔离 MySQL，以已登录的只读成员会话核对历史分页、来源及保留状态。[处理器](../../.claude/parity-integration-20261118/output-catalog-20874095344b/handlers.json) · [浏览器](../../.claude/parity-integration-20261118/output-catalog-20874095344b/browser.json) |
| 受管 HTTPS 专项 | 116 次隔离 API 请求、40 项检查。真实 HTTP/TLS 传输连接本机合成上游，含响应推断、失败记录、历史保留及并发期间权限变化。[试读回执](../../.claude/http-source-check-20261119-zLSGW5/api-receipt.json) |
| 桌面与界面专项 | Windows 全屏的四组分别为默认 66、拒绝权限 66、组字 6、延迟授权 11 项。树剪贴和换肤有浏览器夹具，独立发布页的合成会话与正式成员登录分别验收。[原生桌面](../../.claude/desktop-fullscreen-fCobCV/acceptance.json) · [树剪贴](../../.claude/scene-tree-clipboard-20261118/browser-check.log) · [换肤界面](../../.claude/dashboard-theme-workcheck/ui-results.json) |
| 构建与数据库升级 | 初接 001–005 时 Go `vet` / `build` 退码均为 0；001–008 的九组真实数据库升级与拒绝用例另有回读。[迁移回执](../../.claude/parity-integration-20261118/migration-cb457edff3.json) |
