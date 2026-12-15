# 项目数据流程与运行日志

在正式 Web 的「数据接入与处理 → 数据编排」选择项目，创建流程并固定一个手工静态数据集版本。保存后可以按流程版本手工运行，在「运行日志」查看每个节点处理的行数。从「结果数据集 → 流程输出」可直接浏览整个项目已保存的成功快照，按运行时的流程名称筛选，并打开固定版本、对应运行或分页记录。流程工作区也保留「持久输出」入口。

界面依据已确认的管理扩展 v3。`flows` 对应「数据编排」，`logs` 对应「运营与治理 → 运行与审计」。业务核对基线为 `central-data-platform@c232e01046064df762cf6247b7d078b0506d535b` 的 `DataFlowValidationService`、`DataFlowRunService` 以及流程与运行控制器。[v3 入口](../../design/platform-v3/src/App.tsx) · [流程原型](../../design/platform-v3/src/pages/data/FlowsPage.tsx) · [日志原型](../../design/platform-v3/src/pages/operations/LogsPage.tsx) · [正式流程页](../../platform/web/src/ProjectFlowsPage.tsx)

## 输入、处理和持久结果

| 节点 | 执行语义 |
|---|---|
| `dataset` | `datasetId` 加 `revision` 精确定位本项目 005 不可变数据集版本。详情附带 `sources` 元数据。运行在同一事务内按行号每批取 64 行，核对连续性、行数及字段后执行。 |
| `map` | 按 `mappings[].from/to/type` 选择、改名、显式转换字段。`preserve` 保留原类型和数值 token。目标字段名忽略大小写去重。`null` 透传。 |
| `filter` | `eq`、`ne` 做同类型比较，`gt/gte/lt/lte` 用于数字，`contains` 用于字符串。普通比较跳过 `null`，`isNull/notNull` 显式筛选空值。 |
| `sort` | 按字段稳定升序或降序，`null` 均排最后。数字按十进制数值比较。 |
| `distinct` | 每个不同字段值保留首行，`null` 单独成组，数字等价写法同组。 |
| `limit` | 保留前 0–256 行，取 0 可产生空快照。 |
| `merge` | 按 `inputs` 声明顺序追加 2–4 个上游。字段的名称、顺序、类型和可空性须相同。 |
| `output` | 成功后保存字段、行数、流程版本和运行编号。空结果仍有字段，后续运行不会覆盖已有快照。 |

每个流程有 2–24 个节点、1–4 个输入和一个输出。每个节点都须能到达输出。创建、校验和追加版本均检查环、坏引用、重复连接、孤立节点、跨项目输入和字段兼容性。流程定义上限 64 KiB，写入请求上限 96 KiB，每个输入及中间结果上限 256 行、256 KiB 紧凑 JSON，运行事务限时 12 秒。长编号和高精度小数可选字符串类型。显式转数字须通过 005 的有限值、范围与无损十进制往返校验。数值比较和去重使用 `big.Rat`。[领域编译](../../platform/backend/internal/domain/project_flow.go) · [执行器](../../platform/backend/internal/domain/project_flow_run.go) · [005 核验规则](../../platform/backend/internal/domain/datasets.go)

处理节点均为编译时登记的固定算子。参考端的 HTTP、MQTT、Socket 输入输出、外部消息桥接、定时调度、循环、任意用户脚本与 SQL 均在本期执行范围之外。手工输入带 `source: manual`，业务数据只进输入或结果表。工作区和共享外壳在切换流程、版本、模块或项目时检查流程草稿。

### 从结果数据集追溯一次运行

- 「人工录入」从 005 的 `/datasets` 读取当前版本，可打开版本记录、逐页读行、编辑并追加版本。流程输入选择器继续使用同一份手工数据契约。
- 「流程输出」从项目级 `/flow-outputs` 读取成功运行保存的快照，按项目提交顺序倒排。输入保存时的流程名称可查到改名前的结果。「只看此流程」保留正在查看的运行和记录页，同时列出该流程各版本的输出。若原运行在目录当前页之外，选择框会注明这一点。每条摘要包含运行编号、固定流程版本、行数、字段数、保存时间和日志保留状态。
- 点击来源流程可查看该版本的节点、固定输入数据集及其版本。日志仍在保留期时可打开对应运行详情。日志轮转后，页面显示保留状态，原快照仍可按行翻页、查看字段，并读取单条记录。一次成功手工运行保存一份快照。[结果数据集页面](../../platform/web/src/DatasetsPage.tsx) · [输出目录与来源详情](../../platform/web/src/dataset-flow-outputs.tsx)

## API 与并发

以下路由均以 `/api/v1/projects/:projectId` 为前缀，沿用正式会话、`Origin` 和 `X-Twin-Session` 校验。读者可查询版本、日志和快照。写入须为有效可写成员且项目可写。每次保存或运行先锁定父项目行，业务数据、项目修订号与审计在同一事务提交。读取用一致快照核验项目可见性。[API 注册](../../platform/backend/internal/api/project_flows.go) · [OpenAPI 主契约](../../platform/contracts/openapi.yaml) · [流程片段](../../platform/contracts/project-flows.yaml)

| 方法 | 路径 | 行为 |
|---|---|---|
| `GET` | `/flows` | 当前项目各流程的最新版本摘要，分页。 |
| `POST` | `/flows` | 创建 v1。请求 `projectId, id, name, expectedRevision, nodes`，预期值取项目修订号。返回 `201` 和完整定义。 |
| `POST` | `/flows/validate` | 请求 `{nodes}`，检查图、输入和输出字段，返回 `{projectId, fields}`。 |
| `GET` | `/flows/:flowId` | 当前版本完整定义及固定输入元数据。 |
| `PUT` | `/flows/:flowId` | 按当前**流程**修订号追加新版本，旧版本可回查。 |
| `GET` | `/flows/:flowId/versions` | 按修订号倒排版本摘要，分页。 |
| `GET` | `/flows/:flowId/versions/:revision` | 读一个不可变版本及当时使用的固定数据集元数据。 |
| `POST` | `/flows/:flowId/runs` | 请求 `{version, expectedRevision}`，分别为所选**流程版本**和当前**项目修订号**。返回 `201` 及已记录的业务状态。 |
| `GET` | `/flow-runs` | 按提交顺序倒排。可选 `flowId`、`status=success\|failed`。 |
| `GET` | `/flow-runs/:runId` | 运行详情和逐节点成功、失败或跳过轨迹。 |
| `GET` | `/flow-outputs` | 项目中各流程的成功输出目录。`flowId` 限定流程，`q` 按保存时名称做字面子串匹配，忽略大小写、区分重音。摘要含 `source: flow` 和 `traceAvailable`。 |
| `GET` | `/flows/:flowId/outputs` | 该流程的成功输出目录，分页。 |
| `GET` | `/flows/:flowId/outputs/:runId/rows` | 返回 `output, items, limit, offset, hasMore`。`output` 含字段、行数和固定版本。 |

列表及行接口支持 `limit`、`offset`。在项目输出目录连续向后翻页时，保留原筛选条件并传入上一页末项的 `beforeRunId`，用 `offset=0` 从该项之后继续读。两页之间即使有新快照提交，也能顺序读完原来的结果。传入其他项目、失败运行或未知的编号，均返回空页。`traceAvailable` 表示读取该页时日志是否仍在。

流程详情与保存响应中的 `sources` 为 1–4 个去重的 005 `DatasetVersion`，含 `id, projectId, name, revision, fields, rowCount, source, createdAt`。新运行的 `dataset` 步骤带 `datasetId` 和 `datasetRevision`。请求形状、图或字段错误返回 `400`。会话失效为 `401`，仅有读权写入为 `403`，所属项目不可见或资源找不到为 `404`。过期修订号、归档写入或会话冲突为 `409`，错误体区分具体原因。

## 失败、日志和审计

成功和数据处理失败均创建运行记录，检查响应的 `status`。成功为空时为 `status: success`、`outputCount: 0` 且存在输出元数据。转换失败为 `VALUE_CONVERSION`；输入行损坏或缺失为 `SOURCE_INVALID`；处理超行数或字节数分别为 `ROW_LIMIT`、`BYTE_LIMIT`。首个失败节点标作 `failed`，其余未执行步骤标作 `skipped`。失败运行保留错误码和轨迹，查询其输出返回 `404`。数据库故障或事务超时走请求错误并回滚。本次运行的部分数据不可见。[运行及输出事务](../../platform/backend/internal/store/project_flow_runs.go)

每项目保留最新 **100 条**运行轨迹。项目修订序号确定轮转顺序。独立的成功快照引用流程版本，日志过期后仍可按运行编号分页查询。轨迹只含节点类型、标识、状态、计数及固定错误码，运行头另含操作者、版本和耗时。审计的 `targetId` 与事件名称如下。原始行、原始报文、脚本文本、凭据与会话令牌均不写入轨迹或审计。[007 迁移](../../platform/backend/migrations/007_project_flows.sql)

| 审计名 | `targetId` | 详情 |
|---|---|---|
| `flow.create` | 流程 ID | `flowRevision, nodeCount, projectRevision` |
| `flow.version.create` | 流程 ID | `flowRevision, nodeCount, projectRevision` |
| `flow.run.success` | 运行 ID | `flowId, flowRevision, inputCount, outputCount, errorCode, projectRevision` |
| `flow.run.failed` | 运行 ID | 同上，`errorCode` 为固定数据失败码 |

## 可复现的验收

1. 使用独立项目和有效账号，在「结果数据集」建 v1，字段为可空字符串 `raw`、可空字符串 `label`、布尔 `active`。录入 `raw` 为 `"10"`、`"0"`、`"10"`、`null`、`"-2"` 的五条记录，其中一行保留空字符串和 `false`。
2. 在「数据编排」建流程，选择该数据集 v1。映射 `raw → score` 并显式转数值，其他字段保留。令有值分支去重、升序、取 2 行，另建 `isNull` 分支，依次合并到输出。校验所得 `score` 可空，保存流程 v1。
3. 将数据集追加 v2，存两条 `raw` 为 `"88"`、`"未测量"` 的记录。将流程输入换成数据集 v2 并保存流程 v2。从版本历史重跑流程 v1。应读 5 行、输出 3 行，按页回读 `score` 依次为 `-2, 0, null`。
4. 运行流程 v2，预期 `201`、`status: failed`、`VALUE_CONVERSION`、0 输出。打开运行详情确认映射失败，后续跳过。按运行 ID 查失败输出应为 `404`，旧成功快照仍可读。在审计页核对上述四个事件名。
5. 用只读成员核对日志与输出。保存、校验、运行返回 `403`。使用旧修订号重提返回 `409`。归档项目保留历史读，撤销成员后历史读返回 `404`。在另一项目引用原数据集时校验返回 `400 INVALID_FLOW`。
6. 边界延伸用例可另建 129 行的输入检查 64 行读取边界，令 `limit=0` 检查空结果表头，以长编号字符串核对无损回读。造环、孤立节点、缺失字段应在校验阶段拒绝。在独立项目执行 101 次运行，最早轨迹应为 `404`，对应成功输出仍可读。

隔离夹具为 `python -I -X utf8 .claude/parity-integration-20261118/handler_checks.py`，需要项目内的隔离 MySQL 8.4 已就绪。夹具在唯一命名的测试库执行 007，通过正式 Gin `ServeHTTP`、会话中间件和 MySQL 事务处理请求，用 `httptest.NewRecorder` 记录响应。已有 `handlers-e765399b1158.json` 在**整套**验收中记载 186 次请求、70 项断言、`passed: true`。其中 33 次请求命中 `/flows` 或 `/flow-runs`，流程用例覆盖步骤 1–5 的版本、计算、分页、失败、审计和权限行为。步骤 6 是额外的验收办法，该记录未逐项断言这些边界。[夹具入口](../../.claude/parity-integration-20261118/handler_checks.py) · [流程用例](../../.claude/parity-integration-20261118/probe/flows_test.go) · [验收记录](../../.claude/parity-integration-20261118/handlers-e765399b1158.json)

结果数据集专项使用 `npm --prefix platform/web run build` 和 `python -I -X utf8 .claude/parity-integration-20261118/output_catalog_checks.py`。夹具核对隔离 MySQL 实例身份，在新测试库执行正式迁移，用两个项目、管理员及观察员建立手工版本和真实流程运行。浏览器通过临时回环端口访问同源的正式 Web 产物与 Gin API，使用独立 Chromium 会话。[目录验收入口](../../.claude/parity-integration-20261118/output_catalog_checks.py) · [项目级接口用例](../../.claude/parity-integration-20261118/probe/flow_output_catalog_test.go) · [浏览器用例](../../.claude/parity-integration-20261118/output_catalog_browser.mjs)

2026-11-19 的隔离验收通过 291 次正式处理器请求、26 项套件断言及 24 项 Chromium 交互检查。两个项目各自保存了同一流程 ID 的输出。观察员可读，归档后可读，撤权后目录、快照行和固定版本均返回 `404`。在两页之间插入新运行，按 `beforeRunId` 仍读到原尾页。101 次运行后恰保留 100 条轨迹，最早日志返回 `404`，原快照的 129 行按 `64、64、1、0` 回读，保留长编号、高精度字符串、`null`、空字符串和 `false`。[接口记录](../../.claude/parity-integration-20261118/output-catalog-430d2f4e560e/handlers.json)

浏览器从正式「结果数据集」选择人工 v1，再按流程旧名打开原运行、固定输入和节点。刷新目录和限定来源流程后保留了快照的第 13–24 行及显示列。成功零行的快照也可查看字段和运行详情。在 375px 宽度下页面无横向溢出。[浏览器记录](../../.claude/parity-integration-20261118/output-catalog-430d2f4e560e/browser.json) · [桌面截图](../../.claude/parity-integration-20261118/output-catalog-430d2f4e560e/desktop.png) · [手机截图](../../.claude/parity-integration-20261118/output-catalog-430d2f4e560e/mobile.png)
