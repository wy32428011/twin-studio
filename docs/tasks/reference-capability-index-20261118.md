# Twin Studio 参考能力全量对照索引

2026-11-18 按固定快照核对。三个分母分别为桌面 **84 个列表行**、中台 **33 个页面路由**、后端 **55 个控制器**。同一业务会出现在编辑器、页面和 API 多处，172 条索引用于查漏与定位，不能据此计算产品完成率。既有摘要保留了当时的修复背景与构建记录。[参考功能对照与修复建议](reference-parity-20261118.md)

| 范围 | 固定基线与纳入规则 |
|---|---|
| 桌面 | `babylon-3d-plus@389cd1e461b0425c211b653055d5c8a825d6220c`。逐一收录 `desktop/docs/features.md` 的列表行，行号就是身份。包括第 106 行缩进列表及第 37、45 行验证程序。第 127、129、131 行是补充段落，只用于解释发布边界。 |
| 页面 | `central-data-platform@c232e01046064df762cf6247b7d078b0506d535b`。`central/frontend/config/routes.ts` 有 39 处 `path`。取同一路由对象直接声明 `component` 的 33 处，包括隐藏于菜单之外的编辑、预览、发布页。 |
| 控制器 | 同一中台提交。取 `central/backend/**/src/main/java/**/*Controller.java` 中声明对应类的全部文件，按完整相对路径区分。V1、V2 即使复用服务也各有一行。方法映射附录保留多路径、HEAD 和同一路径的不同请求格式。 |

参考链接均指向仓库内 `.claude/parity-refs-20261118-Zeln5c/`，定位到列表行、路由的 `path` 行或 Java 类声明行。本地证据来自 `src/` 与 `platform/` 的正式实现。**实现**表示从源码可接通该行主要行为，**部分**表示已接通若干操作并列明余项，**待实现**表示尚缺该业务操作，**待验**表示需要指定的运行证据才能判定。标记按行为判定，原型、菜单名、相邻产品的功能和参考工程自述的测试都不作为通过证据。验收列是复验用例。本次索引核验采用文本提取、集合比对与定位检查。实际运行结果引用 11 月 18–19 日的本地回执，按进程内处理器、回环 HTTP、真实后端浏览器、合成会话及原生桌面分别记录。每项计数只对应所引的一轮。

[桌面](#desktop) · [页面](#pages) · [控制器](#controllers) · [方法映射](#api-mappings) · [优先修复](#priority) · [漏项复核](#checks)

<a id="desktop"></a>

## 桌面功能列表

### 开场、设备动效与视角

| 行为短名 | 标记 | 本地行为与证据 | 验收要点 | 固定参考 |
|---|---|---|---|---|
| <a id="d7"></a>导入开场包并固定版本 | 待实现 | 资源清单登记模型、环境、天空、图像、DXF、脚本、烘焙，缺少开场包、分镜及场景级素材覆盖。[src/shared/schema.ts](../../src/shared/schema.ts) | 空工程不生成参数。分别打开有包、缺包和版本不兼容的场景，三维业务继续运行，并能读回选定的分镜版本。 | [features.md L7](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L7) |
| <a id="d9"></a>场景属性分组独立折叠 | 部分 | 环境、光照、区域视角等按页签切换，有编辑草稿。缺多分组同时展开的交互。[src/renderer/src/features/editor/SceneSettingsModal.tsx](../../src/renderer/src/features/editor/SceneSettingsModal.tsx) | 改一个未提交的数值，连续折叠两组再展开，值仍在。只读时可浏览但无法改值。 | [features.md L9](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L9) |
| <a id="d11"></a>九阶段地理开场与显式零时长 | 待实现 | 场景契约和 Viewer 缺少地球展开、国内逐级定位、飞线与结束交接时间线。[src/shared/schema.ts](../../src/shared/schema.ts)、[src/viewer/main.ts](../../src/viewer/main.ts) | 固定一套分镜，设置全球停留为 0，保存重开。跳过及自然结束都显露原相机，遥测持续更新。 | [features.md L11](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L11) |
| <a id="d13"></a>开场呼吸与减少动态 | 待实现 | 大屏外观可设置动效，三维开场没有共用时钟驱动的光圈和星点。[src/shared/dashboard.ts](../../src/shared/dashboard.ts)、[src/engine/SceneRuntime.ts](../../src/engine/SceneRuntime.ts) | 暂停时画面完全冻结。强度 0 无呼吸，减少动态直接显示抵达画面。 | [features.md L13](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L13) |
| <a id="d15"></a>RGV 三路运动箭头 | 待实现 | 通用遥测可驱动位置和状态，缺少固定双轨与两个随车工位的方向指示器。[src/main/services/telemetry/parse.ts](../../src/main/services/telemetry/parse.ts)、[src/engine/SceneObjects.ts](../../src/engine/SceneObjects.ts) | 轨道箭头不随车平移，两工位各自反向。正常停止淡出，断流或映射冲突立即隐藏。 | [features.md L15](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L15) |
| <a id="d17"></a>堆垛机四路运动箭头 | 待实现 | 没有按行走、升降、前后货叉的实际执行动作计算方向和轨道缺口的渲染分支。[src/engine/SceneObjects.ts](../../src/engine/SceneObjects.ts) | 升降缺口随台面移动。行走指示覆盖固定轨道，急停立即隐藏，原地空闲不显示运动。 | [features.md L17](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L17) |
| <a id="d19"></a>六类输送箭头的创建与样式拖放 | 待实现 | 特效页签显示空状态，没有六种可创建的箭头实体及属性接收区。[src/renderer/src/features/editor/AssetPanel.tsx](../../src/renderer/src/features/editor/AssetPanel.tsx) | 分别拖入场景与样式框，前者新增实体，后者只改当前输送线。反向、颜色、数量可撤销并重开。 | [features.md L19](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L19) |
| <a id="d21"></a>输送线表面箭头与点位映射 | 待实现 | MQTT 通用字段映射没有输送面校准、正反停编码或十种表面样式。[src/renderer/src/features/editor/MqttModal.tsx](../../src/renderer/src/features/editor/MqttModal.tsx)、[src/engine/SceneObjects.ts](../../src/engine/SceneObjects.ts) | 对两台输送机下发不同方向，检查独立样式。预览结束恢复实际状态，过期或故障隐藏。 | [features.md L21](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L21) |
| <a id="d23"></a>由多个模型创建可编辑组合 | 待实现 | 桌面文件夹支持整理，Go 资源库可登记 `combo` GLB。缺少组合成员定义、卡片替换和嵌套编辑。[src/renderer/src/features/editor/SceneTree.tsx](../../src/renderer/src/features/editor/SceneTree.tsx)、[platform/backend/internal/domain/project_assets.go](../../platform/backend/internal/domain/project_assets.go) | 从两个模型创建组合，放置两份。编辑一份不污染另一份，另存新版后旧版本仍可打开。 | [features.md L23](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L23) |
| <a id="d25"></a>科技蓝夜景与灯光预设 | 部分 | 设置提供环境光、曝光、阴影和三档光照预设。缺少可拖入的夜景主题、距离雾与整套恢复操作。[src/renderer/src/features/editor/SceneSettingsModal.tsx](../../src/renderer/src/features/editor/SceneSettingsModal.tsx) | 在旧场景应用后微调暖白灯，撤销整套应用，停用主题后原场景和 Viewer 均恢复。 | [features.md L25](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L25) |
| <a id="d27"></a>建筑特效绑定环境模型 | 待实现 | 环境支持可见度、材质变体和透明度，没有轮廓、扫光等效果的持久目标绑定。[src/engine/Environment.ts](../../src/engine/Environment.ts) | 清除环境再恢复，绑定仍指向环境。只改效果参数时不重新加载模型文件。 | [features.md L27](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L27) |
| <a id="d30"></a>孪生特效组件库和旧场景兼容 | 待实现 | 资源面板提供 POI、巡检等入口，特效页没有可拖入的 43 项组件目录。[src/renderer/src/features/editor/AssetPanel.tsx](../../src/renderer/src/features/editor/AssetPanel.tsx) | 按参考目录逐类创建、复制和导出。单独检查已从新建入口隐藏的旧特效仍能显示。 | [features.md L30](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L30) |
| <a id="d31"></a>特效专属参数、场景绘制与数据绑定 | 待实现 | 固定参考有 61 种可见独立 EFF，其中 52 种登记 367 项专用参数。本地模型参数和大屏字段绑定各有自己的对象，尚缺 EFF 参数表、路径绘制及触发诊断。[src/engine/capabilities.ts](../../src/engine/capabilities.ts)、[src/shared/schema.ts](../../src/shared/schema.ts) | 取路径、区域、报警各一例，检查参数登记、绑定失效提示和导出。实时值仅作用于运行副本。 | [features.md L31](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L31) |
| <a id="d32"></a>按业务身份跟随运行态模型 | 待实现 | 生成器可创建运行态实例，现有聚焦针对场景选区，缺少按类型等待、消失及重建后的跟随。[src/engine/SceneRuntime.ts](../../src/engine/SceneRuntime.ts) | 从零实例开始，目标出现时跟随，消失时保留镜头。同身份复现后恢复，切换场景不携带旧目标。 | [features.md L32](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L32) |
| <a id="d35"></a>闭合光墙围栏 | 待实现 | 定位线框与基础几何体没有轮廓多边形、向上透明度和流速的光墙实现。[src/engine/SceneObjects.ts](../../src/engine/SceneObjects.ts) | 分别用矩形、凹多边形和自交轮廓。有效轮廓闭合，无效输入保留旧形状，速度 0 时静止。 | [features.md L35](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L35) |
| <a id="d37"></a>光墙从编辑器到实际发布包的回归 | 待实现 | 缺少光墙实体，可运行的本地 Viewer 导出流程尚无该能力对应物。[src/main/services/export/index.ts](../../src/main/services/export/index.ts) | 有实体后分别核验轮廓校验、编辑器 WebGL 和实际导出包。保存场景、包内条目与两端截图作为证据。 | [features.md L37](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L37) |
| <a id="d39"></a>Viewer 跨刷新版本缓存与淘汰 | 部分 | Viewer 读取包清单，`AssetResources` 在运行期复用资源。缺按发布版本、解码参数和 GPU 能力隔离的 IndexedDB 文件及解码缓存。[src/viewer/manifest.ts](../../src/viewer/manifest.ts)、[src/engine/AssetResources.ts](../../src/engine/AssetResources.ts) | 记录冷/暖加载请求与解码次数。下载中切版本应拒绝混装，清存储或超配额仍可联网启动。 | [features.md L39](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L39) |
| <a id="d41"></a>区域视角列表、稳定 ID 与排序 | 部分 | 桌面支持捕获、定位、更新、重命名、增删、拖放与按钮排序。排序保留 ID 并进入单步历史。编辑队列与落盘重开夹具核对了顺序、两种投影、撤销时镜头和旧场景缺省空列表。独立 Viewer 读取保存顺序，正式大屏宿主下拉尚缺。[编辑与导出核验](../../.claude/parity-region-validated-WA4MgF/verify.mjs#L130) · [src/renderer/src/features/editor/RegionViews.tsx](../../src/renderer/src/features/editor/RegionViews.tsx)、[src/renderer/src/features/editor/RegionViews.operations.ts](../../src/renderer/src/features/editor/RegionViews.operations.ts#L30)、[src/shared/schema.ts](../../src/shared/schema.ts) | 创建透视和正交视角，拖放、撤销、重做、重开并比对顺序与 ID。重新发布时分别核对独立 Viewer 和宿主大屏。 | [features.md L41](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L41) |
| <a id="d43"></a>按实际发布场景切换区域视角 | 部分 | 独立 Viewer v9 按实际挂载场景生成下拉，恢复选定镜头。实际包与双版本历史已核对，回放切换失败保留原书签、重试更新。正式大屏宿主下拉及 SOURCE 发布待接。[Viewer](../../src/viewer/main.ts) · [历史包核验](../../.claude/parity-viewer-recheck-20261118/verify.mjs) | 用同一已发布场景在独立 Viewer 与正式宿主切镜头，比较书签顺序和投影；巡检接管、切场失败与历史切换分别记录。 | [features.md L43](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L43) |
| <a id="d45"></a>区域视角的相机与双包回归 | 部分 | 隔离回归覆盖区域顺序、撤销、序列化、版本 9 的实际 Viewer 导出与双修订历史。回放先进入 r1，切换失败时保留 r1，重试后进入 r2。参考的 SOURCE/DIST 同批发布及正式宿主下拉仍缺。[src/renderer/src/features/editor/RegionViews.operations.ts](../../src/renderer/src/features/editor/RegionViews.operations.ts)、[src/engine/SceneRuntime.ts](../../src/engine/SceneRuntime.ts)、[src/viewer/main.ts](../../src/viewer/main.ts#L275) | 比对实际包与历史 r1/r2 的相机、书签名称和顺序。增加可重开的 SOURCE 后，与同批 DIST 清单及宿主相机逐项核对。 | [features.md L45](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L45) |
| <a id="d47"></a>从绑定大屏关闭时清除对应选区 | 待实现 | 屏内关闭操作可改变组件可见性，缺少与来源 Viewer 会话、选区标记匹配的 `clearSelection` 协议。[platform/web/src/DashboardReleaseCanvas.tsx](../../platform/web/src/DashboardReleaseCanvas.tsx)、[src/viewer/main.ts](../../src/viewer/main.ts) | 点击设备 A 后切到 B，迟到的 A 关闭消息不能清掉 B。关闭 B 只取消高亮，相机与三维实例仍在。 | [features.md L47](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L47) |
| <a id="d49"></a>逐帧性能分位与漫游碰撞缓存 | 待实现 | 现有资源明细按场景统计三角面。缺真实帧时间 P50/P95/P99、遥测分段用时及漫游碰撞缓存。[src/renderer/src/features/editor/Inspector.tsx](../../src/renderer/src/features/editor/Inspector.tsx)、[src/engine/SceneRuntime.ts](../../src/engine/SceneRuntime.ts) | 对固定场景和硬件记录采样开关、帧样本、分位及漫游二次进入的构建次数，普通运行关闭逐帧采集。 | [features.md L49](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L49) |

### 工程同步、加载与发布归属

| 行为短名 | 标记 | 本地行为与证据 | 验收要点 | 固定参考 |
|---|---|---|---|---|
| <a id="d51"></a>发布前统一模型与多场景快照 | 部分 | 本地导出依据所选已保存场景收集引用并复核文件。缺中台模型对齐、非入口场景临时准备与 SOURCE/DIST 同版提交。[src/main/services/export/index.ts](../../src/main/services/export/index.ts) | 两场景引用同一包的不同子模型，在发布准备时改变其中一个版本。两份工件必须指向同一份确定的清单。 | [features.md L51](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L51) |
| <a id="d53"></a>按被引用资源校验发布快照 | 部分 | 本地导出复核 SHA-256，中台可读取固定资产版本。缺跨端快照捕获、校验、有限重试协议。[src/main/services/export/files.ts](../../src/main/services/export/files.ts)、[platform/backend/internal/store/project_assets.go](../../platform/backend/internal/store/project_assets.go) | 改无关资产可继续，改被引用资产须中止或重新取快照。给出本次引用的 ID、版本和冲突项。 | [features.md L53](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L53) |
| <a id="d55"></a>连续加载层与后台全库同步 | 部分 | 场景在模型与环境准备后一起替换，错误保留原场景。缺中台普通、组合、环境全库同步及同步完成后的场景替换。[src/engine/SceneRuntime.ts](../../src/engine/SceneRuntime.ts)、[src/renderer/src/features/editor/SceneViewport.tsx](../../src/renderer/src/features/editor/SceneViewport.tsx) | 准备失败不得显示已完成。分别观察真实首帧、未被场景引用的库模型更新、重试期间编辑内容是否保留。 | [features.md L55](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L55) |
| <a id="d57"></a>主动替换模型并保留显式参数 | 部分 | 桌面逐实例替换资源并重置动画选择。兼容同名值沿用，不兼容的已存值会提示，显示时采用默认值，另有显式清理。尚缺按目标中台身份执行的全库或定向事务。[src/renderer/src/features/editor/Inspector.tsx](../../src/renderer/src/features/editor/Inspector.tsx#L163)、[src/engine/capabilities.ts](../../src/engine/capabilities.ts#L187) | 用同键 0、改类型、删键及新默认值核对每个实例。显示采用值与隔离项，下载中编辑不得被旧结果覆盖。 | [features.md L57](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L57) |
| <a id="d59"></a>有界模型并发与真实首帧确认 | 部分 | 同场景资源复用，环境与实体任务并行，`load` 对实体建任务后 `Promise.allSettled`。该处未设四任务上限。[src/engine/SceneRuntime.ts](../../src/engine/SceneRuntime.ts#L1036)、[src/engine/AssetResources.ts](../../src/engine/AssetResources.ts) | 以不同资产加载，记录峰值并发、父子变换和最后一幅真实首帧，区分 I/O 完成、提交和绘制。 | [features.md L59](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L59) |
| <a id="d61"></a>历史模型唯一候选重新关联 | 部分 | 导入场景核对 ID、版本及摘要并能报告同名冲突，缺远端明确不存在后按类型、主文件确认唯一候选的链路。[src/main/services/scenes/import-assets.ts](../../src/main/services/scenes/import-assets.ts) | 同名两候选保留原引用，权限或网络错误禁止按名称改绑。唯一候选须预览内容差异及受影响实体再提交。 | [features.md L61](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L61) |
| <a id="d63"></a>Viewer 慢加载进展、停滞和恢复 | 部分 | Viewer 有准备遮罩、取消、失败信息和场景切换，缺少 120 秒慢提示、5 分钟无进展判断及天空上传分段。[src/viewer/main.ts](../../src/viewer/main.ts) | 限速但持续传输时允许继续。停止进展再提示重载，区分取消与失败，保留旧可用画面。 | [features.md L63](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L63) |
| <a id="d65"></a>大场景源资源复用与脚本调度 | 部分 | glTF 租约、模型克隆、独立材质及动作状态有实现。缺少参考的空闲容量预算、远程同步前置和脚本分片初始化策略。[src/engine/AssetResources.ts](../../src/engine/AssetResources.ts)、[src/engine/SceneObjects.ts](../../src/engine/SceneObjects.ts)、[src/engine/ModelScript.ts](../../src/engine/ModelScript.ts) | 切两次大场景，记录源解码数、实例间材质/动画独立性、内存峰值及取消后释放。 | [features.md L65](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L65) |
| <a id="d67"></a>HDR/EXR 离线解码及持久缓存 | 待实现 | 天空纹理和程序化天空在 Three.js 运行时准备。缺少按源摘要与算法版本持久保存、逐面校验的预处理产物。[src/engine/AssetResources.ts](../../src/engine/AssetResources.ts)、[src/engine/Environment.ts](../../src/engine/Environment.ts) | 同源不同分辨率分别命中，单面损坏触发重建。分别记录编辑器冷暖耗时与 Viewer 实际加载的文件。 | [features.md L67](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L67) |
| <a id="d69"></a>打开中台工程时更新 SOURCE 与模型 | 待实现 | 桌面首页展示本地项目，Web 场景文档接口不能提供可下载的桌面源工程或逐组模型回退。[src/renderer/src/features/projects/ProjectPages.tsx](../../src/renderer/src/features/projects/ProjectPages.tsx)、[platform/backend/internal/api/projects.go](../../platform/backend/internal/api/projects.go) | 先备份有差异的本地副本，再分别模拟缺有效远端包和单组资源失败。前者不覆盖，后者标出使用旧快照的组。 | [features.md L69](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L69) |
| <a id="d71"></a>绑定发布目标与跨中台隔离 | 待实现 | 桌面操作受当前项目约束，导出到用户选择的目标。没有中台来源绑定、同 ID 跨来源工作区和目标发布预检。[src/main/index.ts](../../src/main/index.ts)、[src/main/services/export/index.ts](../../src/main/services/export/index.ts) | 在两个来源使用同项目 ID，打开独立文件后不沿用前一绑定。预检后切目标须重新确认。 | [features.md L71](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L71) |
| <a id="d72"></a>跨中台发布的受审资源映射 | 待实现 | 本地有项目资产身份，缺源修订到目标 ID 的经审核映射及发布前远端确认。[src/main/services/scenes/import-assets.ts](../../src/main/services/scenes/import-assets.ts)、[platform/backend/internal/api/project_assets.go](../../platform/backend/internal/api/project_assets.go) | 同名不同内容时停止，报告受影响对象。只接受目标身份和下载摘要均匹配的映射。 | [features.md L72](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L72) |
| <a id="d73"></a>发布前补全模型、脚本与天空 | 部分 | 导出遍历引用和依赖、校验文件。桌面可独立修复缺失的同内容文件，缺发布事务中的远端恢复与整批可撤销回写。[src/main/services/export/dependencies.ts](../../src/main/services/export/dependencies.ts)、[src/main/services/assets/index.ts](../../src/main/services/assets/index.ts) | 损坏仅被生成器或脚本引用的资源，检查是否阻断。补回精确版本后再导出，失败不改半份场景。 | [features.md L73](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L73) |
| <a id="d74"></a>本地缓存兼容与发布剔除 CAD | 部分 | DXF 导入为项目副本。现有导出会收集并校验被场景引用的 DXF，公开交付存在夹带参考图的可能。[src/main/services/export/dependencies.ts](../../src/main/services/export/dependencies.ts#L236)、[src/main/services/assets/index.ts](../../src/main/services/assets/index.ts) | 单设发布 CAD 策略，同时移除实体与依赖。只缺 CAD 的场景在剔除模式应能导出，磁盘源工程仍可打开图纸。 | [features.md L74](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L74) |
| <a id="d76"></a>离线场景依赖恢复与版本确认 | 部分 | 场景导入和草稿恢复校验项目及文件指纹，可选择同内容文件修复。缺少旧环境不可得时展示远端新版本并二次确认。[src/main/services/scenes/index.ts](../../src/main/services/scenes/index.ts)、[src/main/services/assets/index.ts](../../src/main/services/assets/index.ts) | 分别使用离线同版、同名异版和下载时改变的版本。仅采用已确认内容，保存前原场景文件保持原摘要。 | [features.md L76](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L76) |

### 工作台、场景与层级编辑

| 行为短名 | 标记 | 本地行为与证据 | 验收要点 | 固定参考 |
|---|---|---|---|---|
| <a id="d78"></a>启动独立桌面窗口 | 实现 | 主进程创建 `BrowserWindow`，载入受信入口，收到 `ready-to-show` 后展示。[src/main/index.ts](../../src/main/index.ts) | 从桌面启动一次，看到可操作的工作台。关闭最后一个窗口后进程正常退出。 | [features.md L78](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L78) |
| <a id="d79"></a>首页并列中台业务项目与本地最近场景 | 部分 | 首页可新建、打开和搜索本地最近项目。中台 Web 的项目检索尚未接到桌面首页，缺远端工程版本、发布时间和独立的最近场景列表。[src/renderer/src/features/projects/ProjectPages.tsx](../../src/renderer/src/features/projects/ProjectPages.tsx) | 服务端匹配第 13 个项目，在左侧打开绑定版本。中台不可用时右侧仍能打开本地项目，两个列表清楚标明来源。 | [features.md L79](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L79) |
| <a id="d80"></a>返回首页、取消加载与退出清理 | 部分 | 主进程在项目关闭时等待资源流、导出、烘焙和遥测清理。活动任务和脏状态受保护。缺远端工程下载、同步及重试状态的取消。[src/main/index.ts](../../src/main/index.ts)、[src/renderer/src/store/app.ts](../../src/renderer/src/store/app.ts) | 编辑 A 后取消退出应留在 A。成功退出再开 B，A 的选区、撤销和迟到回调均无法作用于 B。 | [features.md L80](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L80) |
| <a id="d81"></a>桌面发布工程、续传与中台部署 | 部分 | 桌面能导出自包含的只读 Viewer，并处理资源摘要与敏感字段。缺同快照 SOURCE/DIST、远端任务、断点上传、版本覆盖确认、部署和宿主启动命令。[src/main/services/export/index.ts](../../src/main/services/export/index.ts#L511)、[src/main/services/export/dependencies.ts](../../src/main/services/export/dependencies.ts) | 上传一半中断再恢复，两包逐条核对同一资源版本。远端抢先发布时提示冲突。替换部署失败时旧版仍能访问。检查点击绑定和 CAD 公布范围。 | [features.md L81](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L81) |
| <a id="d82"></a>大屏命令恢复发布初始概览 | 待实现 | 本地可停止巡检、还原相机并操作选区，缺少由已绑定宿主路由到 Viewer 的 `globalOverview` 组合命令。[src/engine/SceneRuntime.ts](../../src/engine/SceneRuntime.ts)、[src/viewer/main.ts](../../src/viewer/main.ts) | 分别在待启动巡检、播放巡检和历史回放时触发。镜头、选区、浮窗及状态层复位一次，迟到的巡检不再启动。 | [features.md L82](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L82) |
| <a id="d83"></a>桌面启动与渲染异常诊断 | 部分 | 主进程报告加载失败与 `render-process-gone` 原因，恢复会提示内存草稿可能丢失。视口有运行错误状态，缺逐阶段 preload 加载诊断证据。[src/main/index.ts](../../src/main/index.ts)、[src/renderer/src/features/editor/SceneViewport.tsx](../../src/renderer/src/features/editor/SceneViewport.tsx) | 分别使界面加载、预加载桥及 WebGL 初始化失败。窗口呈现不同恢复建议，内存草稿与磁盘备份分开说明。 | [features.md L83](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L83) |
| <a id="d84"></a>硬件 WebGL 准入与故障提示 | 部分 | 编辑器与 Viewer 复用 `WebGLRenderer`，构造时启用抗锯齿。缺高性能偏好、软件渲染识别和针对性提示。[src/engine/SceneRuntime.ts](../../src/engine/SceneRuntime.ts)、[src/main/index.ts](../../src/main/index.ts) | 在可用 GPU 与仅软件渲染环境记录结果及用户提示。保留 Electron 沙箱，用能力检测验证硬件策略。 | [features.md L84](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L84) |
| <a id="d85"></a>五面板工作区与窄窗布局 | 部分 | 已有层级、视口、检查器及资源面板。参考的中列 Console 收纳日志和指定窗口高度下五区可见仍需补齐或复验。[src/renderer/src/TwinApp.tsx](../../src/renderer/src/TwinApp.tsx)、[src/renderer/src/features/editor/AssetPanel.tsx](../../src/renderer/src/features/editor/AssetPanel.tsx) | 在 1024×640 及应用最小尺寸检查面板可达性，滚动资源卡片及工具栏，展开日志后能返回同一视口。 | [features.md L85](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L85) |
| <a id="d86"></a>相机取景、输入与场景级灵敏度 | 部分 | 原生轨道相机支持透视/正交、方向预设、缩放与点选，初始远裁剪为 2000。缺参考的四档可视距离及持久化输入灵敏度。[src/engine/SceneRuntime.ts](../../src/engine/SceneRuntime.ts)、[src/shared/schema.ts](../../src/shared/schema.ts) | 固定目标下分别短点与拖动。在近处和远处测平移/旋转响应与裁剪，改变窗口后用同一文档复验 Viewer。 | [features.md L86](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L86) |
| <a id="d87"></a>堆垛机按梯笼端面聚焦 | 待实现 | `focusSelection` 使用选区包围盒，缺少识别梯笼、忽略轨道并限制 8 m 的专用取景。[src/engine/SceneRuntime.ts](../../src/engine/SceneRuntime.ts) | 对同一堆垛机旋转 90°、接长轨道后聚焦。相机仍面向下部梯笼且距离在限值内，普通模型保持原取景。 | [features.md L87](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L87) |
| <a id="d88"></a>六面罗盘、投影硬锁与恢复 | 部分 | `ViewHelper` 与六向视图可改变观察方向，区域相机可保存投影。缺少二次点击当前面恢复锁定前自由方向的完整状态机。[src/engine/SceneRuntime.ts](../../src/engine/SceneRuntime.ts)、[src/renderer/src/features/editor/editorCommands.tsx](../../src/renderer/src/features/editor/editorCommands.tsx) | 从任意自由视角连续点同一面两次，比较目标和缩放。重开已保存的正交面，再验证 Viewer 首帧与轨道可转动。 | [features.md L88](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L88) |
| <a id="d89"></a>大场景无损实例化与性能报告 | 部分 | glTF 源资源可复用，运行态生成器和选区有各自更新路径。选框为蓝色 `Box3Helper`。缺普通阵列持久合批、运动排除规则与 1 Hz 完整性能报告。[src/engine/AssetResources.ts](../../src/engine/AssetResources.ts)、[src/engine/SceneRuntime.ts](../../src/engine/SceneRuntime.ts) | 同几何 1 万实例中改变一个参数，核对拾取、材质、保存重开和 Draw Call。用同一硬件分别记录首帧、1 分钟帧耗时及显存。 | [features.md L89](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L89) |
| <a id="d90"></a>米制位置及模型实际尺寸 | 部分 | 模型源单位换算到米，检查器按米编辑位置，运行时可读取世界包围盒。缺可直接读出三轴实测尺寸的属性行与位置吸附。[src/engine/SceneRuntime.ts](../../src/engine/SceneRuntime.ts#L1225)、[src/renderer/src/features/editor/Inspector.tsx](../../src/renderer/src/features/editor/Inspector.tsx) | 分别导入 mm、cm、m 表达的同一 1 m 物体。无脚本时仍显示相同实际尺寸，缩放实例后重测。 | [features.md L90](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L90) |
| <a id="d91"></a>世界坐标地面网格与格距 | 部分 | 编辑态显示固定 `GridHelper(100, 100, …)`。缺少默认 5 m、四档格距和按观察密度渐隐。[src/engine/SceneRuntime.ts](../../src/engine/SceneRuntime.ts#L603) | 在远离原点处平移再缩放，已知 10 m 的两点间格数符合所选步长。播放、拾取、撤销都不把辅助线当业务实体。 | [features.md L91](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L91) |
| <a id="d92"></a>CAD 图层、单位、方向与大图纸 | 部分 | Worker 支持二维线框、嵌套块和图层。当前 `Y → −Z`，按展开图元/线段限额。单位支持 mm/cm/m，未知时要求确认，差异影响设备摆位。[src/engine/dxf-core.ts](../../src/engine/dxf-core.ts)、[src/main/services/assets/index.ts](../../src/main/services/assets/index.ts) | 用带指北针、尺寸和重复 INSERT 的图纸，核对旋转、镜像、图层和计数。超限应明确拒绝，兼容坐标方案须带版本，保护已摆放对象。 | [features.md L92](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L92) |
| <a id="d93"></a>米制基本体与底面着地 | 部分 | 方块边长 1、球半径 0.5。Plane 默认 1×1，与参考 2×2 有差异。模型放置有底部中心校准。[src/engine/SceneObjects.ts](../../src/engine/SceneObjects.ts)、[src/engine/SceneRuntime.ts](../../src/engine/SceneRuntime.ts) | 测量新建三种对象的边界，分别拖到地面与平台。若调整 Plane 默认，仅对新建对象写入尺寸。 | [features.md L93](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L93) |
| <a id="d94"></a>五类灯、实时阴影与静态烘焙 | 部分 | 原生三维对象支持五种灯及编辑标记，场景有实时阴影、静态分类与 Cycles 间接光贴图。参考的当前姿态阴影遮罩、楼层分块和预算是另一套输出。[src/engine/SceneObjects.ts](../../src/engine/SceneObjects.ts)、[src/engine/BakeGeometry.ts](../../src/engine/BakeGeometry.ts)、[src/renderer/src/features/editor/SceneSettingsModal.tsx](../../src/renderer/src/features/editor/SceneSettingsModal.tsx) | 用上下两层、静止及运动物体，分别核对实时投影、静态结果、过期检测和导出。按工件类型记录像素、显存和耗时。 | [features.md L94](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L94) |
| <a id="d95"></a>场景树多选、文件夹变换与分组 | 部分 | 树选区投影到运行时，世界中心可移动和旋转，多选禁缩放。隐藏成员会使组合手柄失效，拖放按当前源行处理。[src/renderer/src/features/editor/SceneTree.tsx](../../src/renderer/src/features/editor/SceneTree.tsx)、[src/engine/SceneRuntime.ts](../../src/engine/SceneRuntime.ts) | 选父子重叠文件夹，混入隐藏及锁定成员。核对成员去重、主选顺序、整组原子性和单步撤销。 | [features.md L95](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L95) |
| <a id="d96"></a>树右键、完整子树剪贴与解散 | 部分 | 整树剪贴包含空目录和后代，粘贴重映射内部 ID、保留资产引用，一步可撤销。Delete 解散提升直属内容，递归删除需确认。隔离 Chromium 已验右键、键盘及 WebGL 选区；原生桌面树操作尚缺同层回执，实体菜单仍缺库聚焦。[树交互回执](../../.claude/scene-tree-clipboard-20261118/browser-check.log) · [src/renderer/src/features/editor/sceneTreeClipboard.ts](../../src/renderer/src/features/editor/sceneTreeClipboard.ts#L81)、[src/renderer/src/features/editor/SceneTree.tsx](../../src/renderer/src/features/editor/SceneTree.tsx#L224) | 在 A/B/空目录中放两个对象，粘贴整树，撤销一次。对原树按 Delete 应提升内容。改用“删除文件夹及全部内容”须先确认范围。 | [features.md L96](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L96) |
| <a id="d97"></a>短点拾取、空白与累加选择 | 部分 | 射线取最近可见对象，编辑态跳过锁定项。修饰键短点切换成员，修饰键点空白保留集合。Ctrl 平移和巡检节点组合需各自复验。[src/engine/SceneRuntime.ts](../../src/engine/SceneRuntime.ts#L2051) | 在两个重叠对象上短点、拖动、点空白，再锁住前者重复。验证 Ctrl/Cmd 累加与 Ctrl 拖动不会同时改变选区。 | [features.md L97](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L97) |
| <a id="d98"></a>检查器名称、变换与实测尺寸 | 部分 | 名称、米制位置、角度与缩放可编辑，内部保存四元数。模型面板显示资源 ID、动画与参数，缺实际尺寸三轴及无有效几何的状态。[src/renderer/src/features/editor/Inspector.tsx](../../src/renderer/src/features/editor/Inspector.tsx) | 对同一模型重命名、旋转 90° 并重开。基础体尺寸与无量纲缩放应分别标注，无几何时显示原因。 | [features.md L98](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L98) |
| <a id="d99"></a>修改基础网格材质颜色 | 实现 | 检查器校验 `#RRGGBB`，提交实体颜色，基础网格据此创建材质。[src/renderer/src/features/editor/Inspector.tsx](../../src/renderer/src/features/editor/Inspector.tsx)、[src/engine/SceneObjects.ts](../../src/engine/SceneObjects.ts) | 修改一个方块并撤销、重做、保存重开，第二个方块颜色保持原值。非法颜色应显示提示。 | [features.md L99](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L99) |
| <a id="d100"></a>按灯类编辑范围、角度和照明 | 部分 | 支持强度 0、颜色、距离、半影、矩形宽高及半球地面色。通用变换面板仍显示缩放，缺夜间行为及按灯型裁剪无效控件。[src/renderer/src/features/editor/Inspector.tsx](../../src/renderer/src/features/editor/Inspector.tsx)、[src/engine/SceneObjects.ts](../../src/engine/SceneObjects.ts) | 将点光强度置 0 后重开，测试聚光输入角到光束的换算，面光宽高生效。逐灯检查只有有效变换可提交。 | [features.md L100](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L100) |
| <a id="d101"></a>变换手柄、组中心和 Shift 轴阵列 | 部分 | 原生 `TransformControls` 支持移动/旋转/缩放及群组世界中心。Shift 阵列仅模型与基本体。巡检节点子目标、灯类限制及 CAD 阵列有差异。[src/engine/SceneRuntime.ts](../../src/engine/SceneRuntime.ts)、[src/renderer/src/features/editor/ViewportTools.tsx](../../src/renderer/src/features/editor/ViewportTools.tsx) | 给单模型、组合、灯、巡检节点分别试三种工具与 Shift。一次拖放对应一次撤销，取消时没有额外实例。 | [features.md L101](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L101) |
| <a id="d102"></a>局部/世界坐标与三类吸附 | 部分 | 可切坐标空间，阵列可按手柄轴或世界轴锁定。缺位置、角度和比例三个可配置的普通变换吸附步长。[src/engine/SceneRuntime.ts](../../src/engine/SceneRuntime.ts)、[src/engine/ArrayDragMath.ts](../../src/engine/ArrayDragMath.ts) | 将对象旋转 45° 后分别沿局部/世界轴拖动。普通拖动吃步长，Shift 阵列应保留净间距。 | [features.md L102](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L102) |
| <a id="d103"></a>编辑快捷键及整树复制 | 部分 | W/E/R、聚焦、删除、全屏及树内 Ctrl/Meta+C/V 有入口。隔离 Chromium 验证两种重做与输入/组字保护；原生 F11/Esc 有独立回执。H、Ctrl+K、Ctrl+G、Shift+G 和 Backspace 等批量键仍缺。[编辑命令](../../src/renderer/src/features/editor/editorCommands.tsx) · [树浏览器回执](../../.claude/scene-tree-clipboard-20261118/browser-check.log) | 在原生桌面分别聚焦层级、视口和名称输入框，复制含空后代的文件夹；输入与组字时按删除，核对文件和撤销栈。 | [features.md L103](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L103) |
| <a id="d104"></a>一步撤销和重做成组编辑 | 部分 | 草稿有 100 步历史，阵列、文件夹操作及粘贴可单次提交。完整批量分组/解组与所有巡检子操作需逐项核对。[src/renderer/src/store/app.ts](../../src/renderer/src/store/app.ts)、[src/renderer/src/features/editor/sceneHistory.ts](../../src/renderer/src/features/editor/sceneHistory.ts)、[src/renderer/src/features/editor/SceneTree.tsx](../../src/renderer/src/features/editor/SceneTree.tsx) | 撤销一次阵列或整树粘贴，比对全部成员、ID 和引用。回退后另作编辑会截断原重做分支。 | [features.md L104](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L104) |
| <a id="d105"></a>JSON 存取、最近记录与失效烘焙 | 部分 | 可保存、另存、导入，草稿恢复为新场景。主页记录以项目为主，缺三种打开路径统一更新最近场景的闭环。[src/main/services/scenes/index.ts](../../src/main/services/scenes/index.ts)、[src/renderer/src/features/projects/ProjectPages.tsx](../../src/renderer/src/features/projects/ProjectPages.tsx) | 文件选择取消、JSON 损坏、旧烘焙缺文件分别报告。恢复副本前后比对原场景与备份摘要，保护旧引用。 | [features.md L105](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L105) |

### 资源面板、POI、设备输入与 Viewer

| 行为短名 | 标记 | 本地行为与证据 | 验收要点 | 固定参考 |
|---|---|---|---|---|
| <a id="d106"></a>分类卡片、资源放置与项目大屏索引 | 部分 | 模型、环境、天空、图片等有实际资源，POI/巡检/生成器可创建。特效为空，图表缺绑定项目的大屏索引，分类与参考九页签不同。[src/renderer/src/features/editor/AssetPanel.tsx](../../src/renderer/src/features/editor/AssetPanel.tsx) | 逐卡区分“能放置、仅索引、未接入”。重复放置全局生成器检查唯一性，切换项目后索引与拖入来源同步更新。 | [features.md L106](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L106) |
| <a id="d107"></a>全局生成器、模板规则与运行态货物 | 部分 | 场景限制生成器数量，按快照的 ID、位置、姿态、比例更新运行实例。缺规则模板、元数据 TTL 及输送机/货叉/库位状态机。[src/shared/schema.ts](../../src/shared/schema.ts)、[src/engine/SceneRuntime.ts](../../src/engine/SceneRuntime.ts)、[src/shared/mqtt-fields.ts](../../src/shared/mqtt-fields.ts) | 重复实例 ID 应报错。切换快照后消失的实例被移除，保存并重开场景没有派生货物，源模板仍在。 | [features.md L107](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L107) |
| <a id="d108"></a>自动巡检路线、触发动作与任务记录 | 部分 | 有多路线实体、相机采点、过渡时间及循环播放。缺分类型默认路线、触发区域、截图/事件持久化与离线回报队列。[src/renderer/src/features/editor/Inspector.tsx](../../src/renderer/src/features/editor/Inspector.tsx)、[src/engine/SceneRuntime.ts](../../src/engine/SceneRuntime.ts) | 两路线录入不同镜头，移动路线后回放。验证手动接管，事件只触发一次，离线记录可追溯到原任务。 | [features.md L108](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L108) |
| <a id="d109"></a>手动漫游人物、碰撞与宿主启停 | 待实现 | 现有轨道相机、巡检和定位标记缺人物出生点、地面/飞行控制及邻域碰撞；发布宿主缺启停命令。[src/engine/SceneRuntime.ts](../../src/engine/SceneRuntime.ts)、[src/shared/schema.ts](../../src/shared/schema.ts) | 分别测试无/有出生点、台阶和墙体，自定义人物脚底落地。摄像机从巡检切到漫游时只有一个控制者。 | [features.md L109](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L109) |
| <a id="d110"></a>16 种内置运行特效 | 待实现 | 特效库缺这些实体的专属属性与运行分支。早期清单列 16 种，参考 L30 后续将旧雷达、定位光柱、火焰、烟雾从新建入口隐藏，旧场景仍须可读。[src/renderer/src/features/editor/AssetPanel.tsx](../../src/renderer/src/features/editor/AssetPanel.tsx)、[src/engine/SceneObjects.ts](../../src/engine/SceneObjects.ts) | 按旧 16 种分别打开已保存场景。按 L30 的当前目录核对可新建项的拖放、撤销与 Viewer 可见性，单验流速 0 与隐藏。 | [features.md L110](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L110) |
| <a id="d111"></a>按名称与模型元数据类型联筛 | 部分 | 项目模型按名称搜索，内置资源另有目录。缺按包内 `deviceType` 动态生成的类型选项及联合过滤。[src/renderer/src/features/editor/AssetPanel.tsx](../../src/renderer/src/features/editor/AssetPanel.tsx) | 同名两类型、一个未声明类型及内置立方体并存，切类型时保留关键词，清除筛选可还原全集。 | [features.md L111](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L111) |
| <a id="d112"></a>分库导入、单位一次换算与跨机恢复 | 部分 | 模型和环境分类型，glTF/GLB 受管复制、确认源单位并生成新资产版本。缺按包目录扫描 `meta.json`、同机与跨机包重关联及环境后显。[src/main/services/assets/index.ts](../../src/main/services/assets/index.ts)、[src/engine/SceneObjects.ts](../../src/engine/SceneObjects.ts) | 以已知高度的 cm 模型导入两次再换目录。核对缩放仅一次、旧版本仍能打开、取消重导保留旧图。 | [features.md L112](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L112) |
| <a id="d113"></a>随应用分发的轻量 HDR 天空 | 待实现 | 天空库可导入 HDR/EXR、全景或六面资源。默认模型库未提供参考的开箱即用 HDR 和三档预滤文件。[src/renderer/src/features/editor/AssetPanel.tsx](../../src/renderer/src/features/editor/AssetPanel.tsx)、[src/shared/builtin-models.ts](../../src/shared/builtin-models.ts) | 新项目在离线且未导入资产时选用天空，核对来源许可、旋转、亮度、导出中只携带实际引用档位。 | [features.md L113](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L113) |
| <a id="d114"></a>天空全景平滑预滤与算法版本失效 | 部分 | Three.js 使用纹理加载和 PMREM 做预滤。缺持久配方版本及接缝、两极质量的固定样图证据。[src/engine/Environment.ts](../../src/engine/Environment.ts)、[src/engine/AssetResources.ts](../../src/engine/AssetResources.ts) | 以经纬线及高亮小点全景检查接缝、极点和反射。更换采样配方后旧缓存失效，分别对比 1K/4K。 | [features.md L114](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L114) |
| <a id="d116"></a>天空导入、无限远背景及派生物管理 | 部分 | 天空是场景背景，可水平旋转并生成照明，切场准备失败保留旧环境。缺按源 SHA/配方保存的预滤产物、磁盘租约/淘汰与旧包迁移。[src/main/services/assets/index.ts](../../src/main/services/assets/index.ts)、[src/engine/Environment.ts](../../src/engine/Environment.ts)、[src/engine/SceneRuntime.ts](../../src/engine/SceneRuntime.ts) | 导入同名不同文件、损坏文件、远距离镜头分别复验。切换失败保留原背景，导出应能从引用文件重建。 | [features.md L116](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L116) |
| <a id="d117"></a>实例业务编号、阵列命名与逻辑独立 | 部分 | 复制用新实体 ID，各副本可单独编辑。名称形如“原名 - 副本 1”，未见可编辑 `assetCode`、尾号递增或按参数组持久化阵列关系。[src/renderer/src/features/editor/sceneOps.ts](../../src/renderer/src/features/editor/sceneOps.ts)、[src/renderer/src/features/editor/Inspector.tsx](../../src/renderer/src/features/editor/Inspector.tsx) | 从 `DEV009` 阵列三份，核对编号唯一、零填充、设备绑定隔离和单项删除。保存重开仍能逐个拾取。 | [features.md L117](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L117) |
| <a id="d118"></a>保存 MQTT 配置与主动连接分离 | 部分 | 可设置连接 URL、订阅和模拟参数，运行预览单独启停。配置输入有协议校验，缺只输主机自动补 WebSocket 的同等便利。[src/renderer/src/features/editor/MqttModal.tsx](../../src/renderer/src/features/editor/MqttModal.tsx)、[src/renderer/src/features/runtime/useRealtime.ts](../../src/renderer/src/features/runtime/useRealtime.ts) | 保存配置后观察连接数为零，再显式运行。持久凭据只走允许的加密连接，导出只含允许公开的配置。 | [features.md L118](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L118) |
| <a id="d119"></a>MQTT 运行预览、状态及写入封锁 | 部分 | 运行态由 `useRealtime` 进入/离开，区分连接、模拟、过期和冲突，编辑命令按页面/运行状态校验。无效配置后的自动回到配置框及全部只读入口待复验。[src/renderer/src/features/runtime/useRealtime.ts](../../src/renderer/src/features/runtime/useRealtime.ts)、[src/renderer/src/features/editor/editorCommands.tsx](../../src/renderer/src/features/editor/editorCommands.tsx) | 用无效配置、模拟、断线与停止各走一次。播放时尝试保存、拖动和撤销，确认文件与撤销栈一致。 | [features.md L119](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L119) |
| <a id="d120"></a>编辑器、独立及嵌入 Viewer 全屏 | 部分 | Windows 原生桌面用焦点 HWND 和窗口边界验证按钮、F11/Esc、拒绝回退、组字、迟到授权；同场景保留镜头及选区。独立 Viewer 有全屏，嵌入端向父源发 `viewer.toggleHostFullscreen`。正式大屏响应与回报仍待验。[原生回执](../../.claude/desktop-fullscreen-fCobCV/acceptance.json) · [src/renderer/src/features/editor/useSceneFullscreen.ts](../../src/renderer/src/features/editor/useSceneFullscreen.ts)、[src/viewer/fullscreen.ts](../../src/viewer/fullscreen.ts)、[src/shared/scene-fullscreen.ts](../../src/shared/scene-fullscreen.ts) | 弹窗内 Esc 仅关弹窗。分别在独立和带外层 KPI 的宿主触发 F11，检查画布、外层组件及焦点恢复。 | [features.md L120](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L120) |
| <a id="d121"></a>真实设备遥测映射、异常与专用驱动 | 部分 | 订阅、字段提取、超时、冲突和模拟/未验证来源标记已存在。缺参考 EPV、设备类型复合身份到堆垛/输送专用动作的完整映射。[src/shared/mqtt-fields.ts](../../src/shared/mqtt-fields.ts)、[src/main/services/telemetry/parse.ts](../../src/main/services/telemetry/parse.ts)、[src/renderer/src/features/runtime/useRealtime.ts](../../src/renderer/src/features/runtime/useRealtime.ts) | 同编号不同来源、乱序、空值、断流与故障分别回放，设备观测时间与接收时间分栏显示。 | [features.md L121](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L121) |
| <a id="d122"></a>外置参数脚本受控执行 | 部分 | 可导入脚本并逐会话按内容摘要授权，由独立 QuickJS Worker 限时计算参数变更。缺参考的包内 TS 生命周期与装饰器兼容。[src/engine/ModelScript.ts](../../src/engine/ModelScript.ts)、[src/engine/model-script.worker.ts](../../src/engine/model-script.worker.ts) | 无授权、哈希变化、超时各自有可读结果。优先提供映射到受限参数接口的转换或拒绝原因，验证场景文件和其它实例。 | [features.md L122](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L122) |
| <a id="d123"></a>声明式参数类型、绑定及实测反馈 | 部分 | 三类声明覆盖数值节点变换、材质色和项目图片，实例参数可保存/撤销。缺 string、boolean、enum、vector3 及参数变化后的尺寸面板。[src/shared/schema.ts](../../src/shared/schema.ts)、[src/engine/capabilities.ts](../../src/engine/capabilities.ts)、[src/renderer/src/features/editor/Inspector.tsx](../../src/renderer/src/features/editor/Inspector.tsx) | 将同一资源放两份，在一份上设 0 并换贴图。重开后另一份与共享材质仍为原值，不兼容字段给出名称。 | [features.md L123](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L123) |
| <a id="d124"></a>从模型卡片按鼠标释放位置放置 | 部分 | 已实现拖入视口并在释放处生成模型。本项目优先可见表面、再取地面或相机平面，底部中心对齐。辅助入口放到视口中心，与参考的地面交点及点击放到原点有意不同。[src/renderer/src/features/editor/AssetPanel.tsx](../../src/renderer/src/features/editor/AssetPanel.tsx)、[src/renderer/src/features/editor/SceneViewport.tsx](../../src/renderer/src/features/editor/SceneViewport.tsx)、[src/engine/SceneRuntime.ts](../../src/engine/SceneRuntime.ts#L1240) | 在空地、桌面和近水平视线处各释放一次，核对释放点和包围盒底部中心。切项目后的陈旧拖放应被拒绝。 | [features.md L124](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L124) |
| <a id="d125"></a>模型、环境和天空的受管目录 | 部分 | 模型及其 glTF 依赖、环境与 HDR/EXR 按类型导入 `assets/packages/<assetId>`。文件入口支持多选，缺参考的模型包目录扫描。[src/main/services/assets/index.ts](../../src/main/services/assets/index.ts)、[src/renderer/src/features/editor/AssetPanel.tsx](../../src/renderer/src/features/editor/AssetPanel.tsx) | 同名模型和天空能分别取回全部依赖，移走原文件后能重开；用含多个一级模型包的目录核对发现范围。 | [features.md L125](../../.claude/parity-refs-20261118-Zeln5c/desktop/docs/features.md#L125) |

<a id="pages"></a>

## 中台页面路由

路由按固定配置文件顺序排列。每行最后一列同时给出声明及实际页面组件。未计入的六处为四个重定向（L8 `/`、L37 `/model`、L66 `/bigscreen`、L108 `/data-flow`）与两个分组（L104 `/data-flow`、L154 `/system`）。本地 Web 以 v3 工作区组织页面，表中比较的是用户经正常界面能完成的操作。

### 项目、资源与大屏

| 路由与行为 | 标记 | 本地行为与证据 | 验收要点 | 固定参考 |
|---|---|---|---|---|
| <a id="r3"></a>`/login` 登录工作台 | 部分 | 本地表单调用登录 API，读取真实会话和有权项目。参考入口提供免认证工作台，两者的匿名访问行为不同。本地按现有项目权限验收。[platform/web/src/LoginPage.tsx](../../platform/web/src/LoginPage.tsx)、[platform/web/src/api.ts](../../platform/web/src/api.ts) | 以有效、失效会话分别打开工作台，核对登录后可见项目；两标签切换用户时旧页操作应被拦住。 | [routes.ts L3](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/config/routes.ts#L3) · [Login/index.tsx](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/Login/index.tsx#L44) |
| <a id="r12"></a>`/visual-apps/:id/published` 展示已发布可视化应用 | 待实现 | 本地可预览项目内大屏快照。缺按应用 ID 读取已发布可视化应用、加载其绑定结果集的页面。[platform/web/src/DashboardReleasesPage.tsx](../../platform/web/src/DashboardReleasesPage.tsx) | 发布应用 A 后编辑草稿，使用发布入口仍看到 A。缺版本、无权和数据为空应呈现可区分的结果。 | [routes.ts L12](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/config/routes.ts#L12) · [DataFlow/VisualAppPublished/index.tsx](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/DataFlow/VisualAppPublished/index.tsx#L41) |
| <a id="r17"></a>`/dashboard` 聚合工作台 | 部分 | `Overview` 展示当前项目、权限及实际业务入口。缺参考的跨模块计数、最近更新及单模块失败降级。[platform/web/src/App.tsx](../../platform/web/src/App.tsx) | 让一个统计源超时，其他模块及最近项目仍可操作。区分无权限、未读取与真实计数 0。 | [routes.ts L17](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/config/routes.ts#L17) · [Dashboard/index.tsx](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/Dashboard/index.tsx#L394) |
| <a id="r22"></a>`/liquid-console` 数据链路控制台 | 待实现 | 有工作台和液态玻璃大屏组件，缺聚合来源、流程、结果、应用及资源的可操作控制台。[platform/web/src/App.tsx](../../platform/web/src/App.tsx) | 从同一项目沿五个节点导航，核对实际数据及最近记录。关闭动画后筛选、刷新和键盘导航仍能用。 | [routes.ts L22](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/config/routes.ts#L22) · [LiquidConsole/index.tsx](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/LiquidConsole/index.tsx#L291) |
| <a id="r27"></a>`/projects` 项目管理、配置与迁移 | 部分 | 已有服务端名称/分类/归档检索、分页、详情及归档恢复。缺共享资源绑定、完整迁入迁出及删除维护。[platform/web/src/ProjectsPage.tsx](../../platform/web/src/ProjectsPage.tsx)、[platform/backend/internal/store/projects.go](../../platform/backend/internal/store/projects.go) | 在第 13 条以后放置匹配项目，同名无权项目应被排除。更改列表筛选后核对工作区当前项目；归档后只读。 | [routes.ts L27](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/config/routes.ts#L27) · [Project/index.tsx](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/Project/index.tsx#L78) |
| <a id="r32"></a>`/scenes` 场景列表、引用及编辑 | 部分 | 项目内可新建、保存并重新读取场景文档，Web 编辑器可编辑基础体。缺参考的文件引用预览和场景对大屏、模型的配置。[platform/web/src/ProjectsPage.tsx](../../platform/web/src/ProjectsPage.tsx)、[platform/web/src/EditorPage.tsx](../../platform/web/src/EditorPage.tsx) | 同名场景分属两项目，核对打开、并发保存和文件身份。模型未接线时应明确提示。 | [routes.ts L32](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/config/routes.ts#L32) · [Scene/index.tsx](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/Scene/index.tsx#L36) |
| <a id="r41"></a>`/models` 模型目录、版本及迁移 | 部分 | 项目模型可按用途、单位等元数据登记，按名称、用途、设备类型、标签等检索并读不可变版本。资产修订 1/2/3 与文件修订 1/1/3、跨块逐字节及第 13 项跨页检索使用 PNG 检验共用目录。设备类型字典、跨项目绑定、批量进出及引用保护删除仍缺。[资源页](../../platform/web/src/ProjectAssetsPage.tsx) · [资产回执](../../.claude/parity-integration-20261118/handlers-c972dca0a7bc.json) | 用同名异内容的两个模型核对用途、许可和指定版文件摘要；跨项目迁入应预检引用范围，已发布引用仍读原版。 | [routes.ts L41](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/config/routes.ts#L41) · [Model/index.tsx](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/Model/index.tsx#L45) |
| <a id="r46"></a>`/env-models` 环境模型管理 | 部分 | 环境 GLB 可作为独立项目资产上传、检索及按版本取回。缺同步清单、关联项目及模板批量导入导出。[platform/web/src/ProjectAssetsPage.tsx](../../platform/web/src/ProjectAssetsPage.tsx)、[platform/backend/internal/domain/project_assets.go](../../platform/backend/internal/domain/project_assets.go) | 上传环境和普通同名模型，各自分类可找到对应文件。重导失败后仍能下载上一版。 | [routes.ts L46](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/config/routes.ts#L46) · [EnvModel/index.tsx](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/EnvModel/index.tsx#L39) |
| <a id="r51"></a>`/combo-models` 组合模型管理 | 部分 | 能保存 `combo` 分类、许可和 GLB 版本。缺参考的批量操作、跨项目关联及组合定义/预览的关联读取。[platform/web/src/project-assets-editor.tsx](../../platform/web/src/project-assets-editor.tsx)、[platform/web/src/ProjectAssetsPage.tsx](../../platform/web/src/ProjectAssetsPage.tsx) | 下载旧组合时能确认成员版本和预览属于同一修订。只有单 GLB 时应明确其编辑范围。 | [routes.ts L51](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/config/routes.ts#L51) · [ComboModel/index.tsx](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/ComboModel/index.tsx#L38) |
| <a id="r56"></a>`/skyboxes` 天空资产更名与换文件 | 部分 | 项目资源页可筛选天空、更改元数据、提交新文件版本及下载。缺天空专用预览和删除流程。[platform/web/src/ProjectAssetsPage.tsx](../../platform/web/src/ProjectAssetsPage.tsx)、[platform/backend/internal/api/project_assets.go](../../platform/backend/internal/api/project_assets.go) | 验证重命名复用原文件修订，更换天空新增文件修订，旧场景和旧版下载读取原内容。 | [routes.ts L56](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/config/routes.ts#L56) · [Skybox/index.tsx](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/Skybox/index.tsx#L33) |
| <a id="r61"></a>`/videos` 视频目录与观看地址 | 待实现 | 项目资源类别尚缺视频，正式页缺播放、观看地址和视频元数据编辑。[platform/backend/internal/domain/project_assets.go](../../platform/backend/internal/domain/project_assets.go)、[platform/web/src/App.tsx](../../platform/web/src/App.tsx) | 上传短片，验证分段播放/跳转、更名及受限访问。删除前展示会失效的观看引用。 | [routes.ts L61](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/config/routes.ts#L61) · [Video/index.tsx](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/Video/index.tsx#L12) |
| <a id="r70"></a>`/screens` 大屏管理与详情 | 部分 | 本地项目可编辑草稿、查版本、打开单屏发布页，并按画布或组件范围预览/应用整批换肤。缺跨项目绑定和删除前引用处理。[工作区](../../src/ui/dashboard/DashboardWorkspace.tsx) · [换肤操作](../../platform/web/src/DashboardThemeAction.tsx) | 新建两屏后在一屏设置组件覆盖，应用整屏主题仍保留它。换项目、归档及删除被引用屏时分别检查可见与可写范围。 | [routes.ts L70](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/config/routes.ts#L70) · [Screen/index.tsx](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/Screen/index.tsx#L29) |
| <a id="r75"></a>`/bigscreen-designer` 项目屏树及克隆 | 部分 | 工作区可进入所属项目的画布并新建草稿。缺跨屏引用树及批量克隆的预检/执行。[platform/web/src/App.tsx](../../platform/web/src/App.tsx)、[src/ui/dashboard/DashboardWorkspace.tsx](../../src/ui/dashboard/DashboardWorkspace.tsx) | 克隆 A 时连带检查 A 引用的 B，展示拟复制清单。取消后无新草稿，成功后引用指向选定副本。 | [routes.ts L75](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/config/routes.ts#L75) · [BigscreenDesigner/index.tsx](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/BigscreenDesigner/index.tsx#L476) |
| <a id="r80"></a>`/bigscreen-icons` 图标资产维护 | 待实现 | 组件库内置图标可显示，缺自定义图标目录、选项、编辑和删除后的引用处理。[src/ui/dashboard/DashboardWorkspace.tsx](../../src/ui/dashboard/DashboardWorkspace.tsx)、[platform/web/src/App.tsx](../../platform/web/src/App.tsx) | 新图标保存后从设计器选取，修改名称仍指向同一 ID。删除被引用图标时给出受影响组件。 | [routes.ts L80](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/config/routes.ts#L80) · [BigscreenIcon/index.tsx](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/BigscreenIcon/index.tsx#L33) |
| <a id="r85"></a>`/bigscreen-designer/editor/:id` 画布编辑与版本 | 部分 | 工作区有图层、组件属性、绑定、保存和交互预览，单屏版本从项目发布页创建。缺按 URL 深链、引用内容页以及部分动态数据/宿主交互。[src/ui/dashboard/DashboardWorkspace.tsx](../../src/ui/dashboard/DashboardWorkspace.tsx)、[platform/web/src/DashboardReleasesPage.tsx](../../platform/web/src/DashboardReleasesPage.tsx) | 以编辑者/观察员打开同一屏。保存 A、另存新修订，检查并发冲突、属性草稿及版本隔离。 | [routes.ts L85](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/config/routes.ts#L85) · [BigscreenDesigner/Editor/index.tsx](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/BigscreenDesigner/Editor/index.tsx#L761) |
| <a id="r89"></a>`/bigscreen-designer/preview/:id` 预览草稿 | 部分 | 工作区可用当前文档启动独立内存预览，缺按 screen ID 直接打开已保存草稿的独立页面。[src/ui/dashboard/DashboardWorkspace.tsx](../../src/ui/dashboard/DashboardWorkspace.tsx)、[platform/web/src/App.tsx](../../platform/web/src/App.tsx) | 同时开未保存的 B 和已保存的 A，分别预览并标明来源。点击组件并退出，核对草稿内容及修订。 | [routes.ts L89](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/config/routes.ts#L89) · [BigscreenDesigner/Preview/index.tsx](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/BigscreenDesigner/Preview/index.tsx#L112) |
| <a id="r94"></a>`/bigscreen-designer/published/:id` 发布版大屏 | 部分 | 成员可从历史打开按项目、大屏和版本定位的独立页。正式回环 HTTP 已回读两个不同背景的快照。直链界面夹具使用合成会话和 Fetch 响应，真实成员的两版画布须另取证。[独立页](../../platform/web/src/PublishedDashboard.tsx) · [回环 HTTP](../../.claude/parity-integration-20261118/http-69d80f0e.json) · [界面夹具](../../.claude/parity-web-recheck-20261119/release-checks.mjs) | 登录成员分别打开 v1/v2 固定直链，对照标题、画布、源修订；撤权后重开、依赖屏改版后回读。当前版及下载另按专项验收。 | [routes.ts L94](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/config/routes.ts#L94) · [BigscreenDesigner/Published/index.tsx](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/BigscreenDesigner/Published/index.tsx#L125) |
| <a id="r99"></a>`/publish` 发布中心、回滚及下线 | 部分 | 项目有单屏版本发布和历史查询，缺数字孪生任务、部署状态、回滚和稳定地址下线。[platform/web/src/DashboardReleasesPage.tsx](../../platform/web/src/DashboardReleasesPage.tsx)、[platform/backend/internal/api/dashboard_release.go](../../platform/backend/internal/api/dashboard_release.go) | 同时存在大屏版本和孪生部署时分开展示，指定任务可追到工件与目标。回滚应切换已验证版并保留审计。 | [routes.ts L99](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/config/routes.ts#L99) · [Publish/index.tsx](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/Publish/index.tsx#L40) |

### 数据编排与系统管理

| 路由与行为 | 标记 | 本地行为与证据 | 验收要点 | 固定参考 |
|---|---|---|---|---|
| <a id="r113"></a>`/data-flow/data-sources` 来源配置、探测及字段推断 | 部分 | 来源可登记、启停、修订；本地样例推断标作 `local_sample`。已绑定项目别名的 `http_json` 可发起一次受管 HTTPS GET，从响应提取字段路径及类型，回看最近 10 次脱敏记录。MQTT/Socket 限时探测及流程在线取数仍缺。[试读页面](../../platform/web/src/DataSourceHttpTests.tsx) · [本机合成 TLS 上游回执](../../.claude/http-source-check-20261119-zLSGW5/api-receipt.json) | 绑定获准别名后分别取成功、超时及已停用的来源。界面区分样例、本版试读与旧修订；再独立验收 MQTT/Socket 无消息超时后释放连接。 | [routes.ts L113](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/config/routes.ts#L113) · [DataFlow/DataSource/index.tsx](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/DataFlow/DataSource/index.tsx#L46) |
| <a id="r118"></a>`/data-flow/datasets` 结果集、字段及历史快照 | 部分 | 同一结果数据集页面分「人工录入」与「流程输出」。后者跨流程检索成功快照，按运行时流程名称过滤，关联固定流程、输入版本与运行编号，日志轮转后仍可分页读行。外部来源、定时及流式物化仍缺。[结果数据集](../../platform/web/src/DatasetsPage.tsx) · [目录浏览器回执](../../.claude/parity-integration-20261118/output-catalog-20874095344b/browser.json) | 改名后按旧名称查 129 行旧输出；轨迹过期仍可查第 2 页及长编号、空值。零行成功保留字段，失败不入目录。外部物化另按来源回读。 | [routes.ts L118](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/config/routes.ts#L118) · [DataFlow/Dataset/index.tsx](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/DataFlow/Dataset/index.tsx#L83) |
| <a id="r123"></a>`/data-flow/designer` 流程列表与运行 | 部分 | 项目内可保存、校验及手工执行固定流程版本，通过项目成功输出目录回查固定输入及运行。迁移、调度、发布生效指针与停止长时运行仍缺。[流程页](../../platform/web/src/ProjectFlowsPage.tsx) · [输出目录](../../platform/web/src/dataset-flow-outputs.tsx) | 固定输入 v1 后追加 v2，仍按 v1 执行并从目录读回原行。定时启停后核对各运行 ID、流程版本和实际触发来源。 | [routes.ts L123](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/config/routes.ts#L123) · [DataFlow/FlowList/index.tsx](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/DataFlow/FlowList/index.tsx#L94) |
| <a id="r128"></a>`/data-flow/designer/canvas` 图编排、节点试跑与对外发布 | 部分 | 支持静态数据集及八类节点，用服务端校验图与输出。缺参考的连接器节点试读、调度、图形画布交互和 API 发布。[platform/web/src/project-flow-nodes.tsx](../../platform/web/src/project-flow-nodes.tsx)、[platform/backend/internal/domain/project_flow.go](../../platform/backend/internal/domain/project_flow.go) | 保存分支/合并图并打开旧版，拒绝循环、缺输入及多输出。外部节点必须有独立探测结果才能声称可用。 | [routes.ts L128](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/config/routes.ts#L128) · [DataFlow/Designer/index.tsx](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/DataFlow/Designer/index.tsx#L1965) |
| <a id="r132"></a>`/data-flow/visual-apps` 可视化应用编排 | 待实现 | 缺可视化应用对象的配置、结果集绑定、预览和发布。大屏与数据集分属独立工作区。[platform/web/src/App.tsx](../../platform/web/src/App.tsx)、[platform/backend/internal/api/server.go](../../platform/backend/internal/api/server.go) | 将固定结果集绑定到应用草稿，预览与发布各有版本，删除应用前能看到受影响入口。 | [routes.ts L132](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/config/routes.ts#L132) · [DataFlow/VisualApp/index.tsx](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/DataFlow/VisualApp/index.tsx#L65) |
| <a id="r137"></a>`/data-flow/run-logs` 运行详情及按记录重跑 | 部分 | 手工运行保存逐节点轨迹及输入修订。每项目只保留最近 100 条轨迹；101 次运行后旧轨迹过期，成功输出仍可按运行 ID 翻页。缺按旧运行携参直接重跑。[运行事务](../../platform/backend/internal/store/project_flow_runs.go) · [目录回执](../../.claude/parity-integration-20261118/output-catalog-20874095344b/handlers.json) | 从过期轨迹的成功输出读回原版本与行。补齐重跑时先修改图和默认参数，检查新运行 ID、来源关联与原参数。 | [routes.ts L137](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/config/routes.ts#L137) · [DataFlow/RunLog/index.tsx](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/DataFlow/RunLog/index.tsx#L91) |
| <a id="r142"></a>`/data-flow/mqtt-data` 最新消息列表与详情 | 待实现 | 接入进程把原始信封送 Kafka，设备页展示登记信息。正式 Web 缺最新消息检索、按设备详情及存储状态。[platform/backend/internal/ingest/bridge.go](../../platform/backend/internal/ingest/bridge.go)、[platform/web/src/DevicesPage.tsx](../../platform/web/src/DevicesPage.tsx) | 用测试流区分采集时间、到达时间与未验证来源，检查乱序、失联及无观测时的展示。 | [routes.ts L142](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/config/routes.ts#L142) · [DataFlow/MqttData/index.tsx](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/DataFlow/MqttData/index.tsx#L14) |
| <a id="r147"></a>`/data-flow/alerts` 告警规则和处置 | 待实现 | 有操作审计和流程运行结果，缺规则、告警记录、逐条/批量处置及项目过滤。[platform/web/src/AuditPage.tsx](../../platform/web/src/AuditPage.tsx)、[platform/backend/internal/api/project_flows.go](../../platform/backend/internal/api/project_flows.go) | 产生阈值事件，保存规则，确认一次和重复处置。批量处理前应显示项目及影响条数。 | [routes.ts L147](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/config/routes.ts#L147) · [DataFlow/Alert/index.tsx](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/DataFlow/Alert/index.tsx#L51) |
| <a id="r158"></a>`/system/users` 用户管理入口（参考为占位） | 实现 | 参考组件 L6 提示第二阶段。本地管理员能列出、创建用户并指定平台角色，普通账号的页面按权限裁剪。[platform/web/src/AccessPage.tsx](../../platform/web/src/AccessPage.tsx)、[platform/backend/internal/api/server.go](../../platform/backend/internal/api/server.go) | 管理员创建测试账号并在分页列表读回，普通项目成员不能管理平台用户；参考占位不引出假定的编辑/注销需求。 | [routes.ts L158](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/config/routes.ts#L158) · [System/User/index.tsx](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/System/User/index.tsx#L3) |
| <a id="r163"></a>`/system/roles` 角色管理入口（参考为占位） | 实现 | 参考组件 L6 提示第二阶段。本地页面展示三种固定角色，可在项目内变更成员授权，范围可核对。[platform/web/src/AccessPage.tsx](../../platform/web/src/AccessPage.tsx)、[platform/backend/internal/api/members.go](../../platform/backend/internal/api/members.go) | 在项目 A 改一名成员权限，同时检查 B 及其平台角色。自定义角色 CRUD 没有参考实现依据。 | [routes.ts L163](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/config/routes.ts#L163) · [System/Role/index.tsx](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/System/Role/index.tsx#L3) |
| <a id="r168"></a>`/system/device-types` 设备类型字典 | 待实现 | 设备可登记标识、主题和配置，缺统一类型字典、启停、导入模板以及模型类型引用关系。[platform/web/src/DevicesPage.tsx](../../platform/web/src/DevicesPage.tsx)、[platform/backend/internal/api/devices.go](../../platform/backend/internal/api/devices.go) | 导入一条重复类型和一条新类型，列出行级结果。停用类型应保留历史设备并退出新建选择。 | [routes.ts L168](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/config/routes.ts#L168) · [System/DeviceType/index.tsx](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/System/DeviceType/index.tsx#L35) |
| <a id="r173"></a>`/system/menu-configs` 菜单名称与图标 | 待实现 | 正式导航来自代码配置，缺全局配置保存、按名称或图标分别恢复以及未保存变更提示。[platform/web/src/App.tsx](../../platform/web/src/App.tsx) | 改同一菜单的名称和图标后只恢复名称，刷新后图标仍保留。无权菜单仍受服务端保护。 | [routes.ts L173](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/config/routes.ts#L173) · [System/MenuConfig/index.tsx](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/System/MenuConfig/index.tsx#L140) |
| <a id="r178"></a>`/system/configs` 品牌、日志和 nginx 配置目录 | 待实现 | 正式 Web 有固定品牌和审计查询，缺参考中已接通的品牌设置、日志策略及 nginx 状态管理。参考该页的存储、数据编排和安全策略明确禁用。[platform/web/src/App.tsx](../../platform/web/src/App.tsx)、[platform/web/src/AuditPage.tsx](../../platform/web/src/AuditPage.tsx) | 从目录分别读取当前值、保存和恢复默认，失败时显示原因。禁用卡片保持可辨认。 | [routes.ts L178](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/config/routes.ts#L178) · [System/ConfigManagement/index.tsx](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/System/ConfigManagement/index.tsx#L47) |
| <a id="r183"></a>`/system/i18n` 语言包、词条与引用 | 待实现 | 正式 Web 使用内置文案，缺语言增改、词条批量保存、引用查询及删除保护。[platform/web/src/App.tsx](../../platform/web/src/App.tsx)、[platform/backend/internal/api/server.go](../../platform/backend/internal/api/server.go) | 保存两种语言，检查已引用词条的删除拦截、缺词回退和批量写入错误明细。 | [routes.ts L183](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/config/routes.ts#L183) · [System/I18n/index.tsx](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/System/I18n/index.tsx#L11) |
| <a id="r188"></a>`/system/operation-logs` 服务端操作日志 | 部分 | 服务端按项目或平台范围进行游标分页，页面可展开详情。关键词只筛当前页。尚缺按全体授权记录检索，以及参考的请求日志策略和清理。[platform/web/src/AuditPage.tsx](../../platform/web/src/AuditPage.tsx#L102)、[platform/backend/internal/api/audit.go](../../platform/backend/internal/api/audit.go) | 找到一项真实写入的操作人、目标、时间和结果。分别验证无记录、无权、请求失败与脱敏详情。 | [routes.ts L188](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/config/routes.ts#L188) · [System/OperationLog/index.tsx](../../.claude/parity-refs-20261118-Zeln5c/central/frontend/src/pages/System/OperationLog/index.tsx#L77) |

<a id="controllers"></a>

## 后端控制器

每行对应一个 Java 类。末列链接定位到类声明。验收从服务端取证，浏览器页面是否可见由上一节记录。完整的注解映射在本节末尾，可查同一类下的续传、HEAD、分片读取等独立动作。

### 项目、编辑工程与迁移

| 类与行为 | 标记 | 本地行为与证据 | 验收要点 | 固定参考 |
|---|---|---|---|---|
| <a id="cProjectController"></a>`ProjectController` 业务项目及资源绑定 | 部分 | 按权限列出、搜索、创建、更新、归档和恢复项目，事务检查修订。缺迁移数据、待重发变更清单及多资源绑定/解绑。[platform/backend/internal/api/projects.go](../../platform/backend/internal/api/projects.go)、[platform/backend/internal/store/projects.go](../../platform/backend/internal/store/projects.go) | 两账号查询同名跨页项目，校验结果范围。更新关联前并发改项目，旧修订整批返回冲突。 | [ProjectController.java L48](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectController.java#L48) |
| <a id="cSceneController"></a>`SceneController` 场景文档、文件引用与关联配置 | 部分 | 支持项目内场景列表、新建、校验、读取和修订保存。缺独立文件引用、关联屏/模型查询及解绑、删除接口。[platform/backend/internal/api/projects.go](../../platform/backend/internal/api/projects.go)、[platform/backend/internal/api/server.go](../../platform/backend/internal/api/server.go) | 保存 A 读回并比较文档身份。关联删除前列出引用，换错父项目时连文件信息也须受权限约束。 | [SceneController.java L37](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-scene/src/main/java/com/centraldataplatform/twin/scene/controller/SceneController.java#L37) |
| <a id="cProjectDeleteMaintenanceController"></a>`ProjectDeleteMaintenanceController` 预检归档删除与清理重试 | 待实现 | 项目有可逆归档状态，缺执行计划、删除操作 ID 和物理残留清理重试。[platform/backend/internal/api/projects.go](../../platform/backend/internal/api/projects.go) | 先预览关联工件、保留范围和修订。断在文件清理后用原操作 ID 重试，已处置部分有记录，共享资源仍可用。 | [ProjectDeleteMaintenanceController.java L21](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectDeleteMaintenanceController.java#L21) |
| <a id="cProjectTransferArchiveController"></a>`ProjectTransferArchiveController` 完整归档进出与进度 | 待实现 | 缺中台项目全量归档及服务端迁入/迁出进度会话。桌面已保存场景的 Viewer 导出另有用途。[platform/backend/internal/api/server.go](../../platform/backend/internal/api/server.go)、[src/main/services/export/index.ts](../../src/main/services/export/index.ts) | 两项目各开传输，分别查询进度。核对归档清单、字节数和摘要。中途取消后目标项目可重新打开。 | [ProjectTransferArchiveController.java L42](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectTransferArchiveController.java#L42) |
| <a id="cProjectTransferArchivePreviewController"></a>`ProjectTransferArchivePreviewController` 迁入预览、确认及丢弃 | 待实现 | 中台缺暂存预览、差异单、按预览 ID 执行及释放预览接口。[platform/backend/internal/api/server.go](../../platform/backend/internal/api/server.go) | 上传一次先看冲突与受影响对象，更改目标修订后再确认须重新预览。丢弃只释放该次暂存内容。 | [ProjectTransferArchivePreviewController.java L22](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectTransferArchivePreviewController.java#L22) |
| <a id="cProjectTransferOperationController"></a>`ProjectTransferOperationController` 按操作 ID 查迁移终态 | 待实现 | 缺跨请求持久化的归档操作查询，项目审计无法提供处理中进度与幂等终态。[platform/backend/internal/api/server.go](../../platform/backend/internal/api/server.go)、[platform/backend/internal/api/audit.go](../../platform/backend/internal/api/audit.go) | 客户端刷新后按原 ID 取得同一结果；检查失败明细、已提交清单及项目授权。 | [ProjectTransferOperationController.java L13](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectTransferOperationController.java#L13) |
| <a id="cTwinIntegrationController"></a>`TwinIntegrationController` 项目大屏树、聚合与外部写屏 | 部分 | 业务 API 可按项目查大屏、读详情及写草稿。缺外部联动契约下的屏树、项目配置聚合与标识转换。[platform/backend/internal/api/dashboard.go](../../platform/backend/internal/api/dashboard.go)、[platform/backend/internal/api/server.go](../../platform/backend/internal/api/server.go) | 用两个项目及两级屏关系取树。外部更新只落在获准屏草稿，并有修订检查与审计。 | [TwinIntegrationController.java L27](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-integration/src/main/java/com/centraldataplatform/twin/integration/controller/TwinIntegrationController.java#L27) |
| <a id="cEditorProjectController"></a>`EditorProjectController` 独立编辑工程及 manifest 进出 | 待实现 | 桌面有本地工程，Go API 管业务项目和场景文档。缺服务端 Editor 工程身份、工程 manifest 导入导出和生命周期。[src/main/services/projects/index.ts](../../src/main/services/projects/index.ts)、[platform/backend/internal/api/projects.go](../../platform/backend/internal/api/projects.go) | 一个业务项目关联工程后导出 manifest，在隔离项目预览依赖，名称冲突保持不同工程 ID。 | [EditorProjectController.java L26](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorProjectController.java#L26) |
| <a id="cEditorAssetController"></a>`EditorAssetController` 工程目录、资产和依赖图 | 部分 | 中台已有项目资产登记和查询，桌面可查看资产引用。缺中台工程资产目录、依赖图查询及原子更新。[platform/backend/internal/api/project_assets.go](../../platform/backend/internal/api/project_assets.go)、[src/main/services/assets/index.ts](../../src/main/services/assets/index.ts) | 建立 A→B、A→C 两条依赖，替换一条后旧版图可读。悬空或跨项目引用应给出具体资产。 | [EditorAssetController.java L27](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorAssetController.java#L27) |
| <a id="cEditorAssetVersionController"></a>`EditorAssetVersionController` 冻结资产元数据、文件和依赖 | 部分 | 项目资产有不可变元数据及文件修订，冻结许可/署名、文件名、大小和 SHA-256。跨块 PNG 的资产 v1/v2/v3 逐字节回读文件 v1/v1/v3。Editor 工程级版本依赖图仍缺。[资产存储](../../platform/backend/internal/store/project_assets.go) · [版本实测](../../.claude/parity-integration-20261118/handlers-c972dca0a7bc.json) | 同时修改文件和引用依赖后获取旧版本，按清单核对文件摘要、依赖修订与当时许可。 | [EditorAssetVersionController.java L24](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorAssetVersionController.java#L24) |
| <a id="cEditorProjectVersionController"></a>`EditorProjectVersionController` 工程版本与两类包下载 | 待实现 | 本地可导出 Viewer，服务端可读单个资产版本。缺按工程修订创建及下载 SOURCE/DIST 工件的读写路径。[src/main/services/export/index.ts](../../src/main/services/export/index.ts)、[platform/backend/internal/api/server.go](../../platform/backend/internal/api/server.go) | 固定版本 V 分别用下载入口取两包。SOURCE 可重开编辑，DIST 可独立启动，引用资产可追到同一组哈希。 | [EditorProjectVersionController.java L36](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorProjectVersionController.java#L36) |
| <a id="cEditorProjectPublishController"></a>`EditorProjectPublishController` 发布快照与指定/最新部署 | 待实现 | 缺工程发布记录和将指定或最新 **已验证** DIST 部署到目标的任务。现有 release 限于大屏文档。[platform/backend/internal/api/dashboard_release.go](../../platform/backend/internal/api/dashboard_release.go)、[platform/backend/internal/api/server.go](../../platform/backend/internal/api/server.go) | 建 V1、V2 两份部署包，指定 V1 时发布记录应指向 V1；准备 V2 中途失败可继续访问 V1。 | [EditorProjectPublishController.java L27](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorProjectPublishController.java#L27) |
| <a id="cEditorProjectRuntimeController"></a>`EditorProjectRuntimeController` 激活发布并读取生效状态 | 待实现 | 缺服务器持有的当前生效工程发布指针、切换修订和状态读取。[platform/backend/internal/api/server.go](../../platform/backend/internal/api/server.go) | 两操作者同时激活不同版，读取只出现一个确定版本。重新启动服务后可核对指针及审计。 | [EditorProjectRuntimeController.java L20](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorProjectRuntimeController.java#L20) |
| <a id="cDigitalTwinController"></a>`DigitalTwinController` 资源快照、可续传发布、回滚和下线 | 待实现 | 缺远端快照捕获/比对、任务准备、分片/续传状态、完成/提交/取消、项目状态、运行配置与上线指针。[platform/backend/internal/api/server.go](../../platform/backend/internal/api/server.go)、[src/main/services/export/files.ts](../../src/main/services/export/files.ts) | 引用变化时精确列出冲突。中断后只补缺片，重复提交获取确定结果。下线、回滚均保留已上传版本和原运行配置的可追溯记录。 | [DigitalTwinController.java L43](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/DigitalTwinController.java#L43) |
| <a id="cBabylonEditorImportController"></a>`BabylonEditorImportController` 旧编辑工程按路径、ZIP 或目录接入 | 待实现 | 本项目以原生 Three.js 与严格场景契约交付，旧 Babylon 工程迁移不在交付边界。可导入本项目场景及其已核实资产。[src/main/services/scenes/import-assets.ts](../../src/main/services/scenes/import-assets.ts)、[src/shared/schema.ts](../../src/shared/schema.ts) | 对外说明支持的格式。选择旧工程时提示格式/转换边界，项目保存文件按原内容可读。 | [BabylonEditorImportController.java L25](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/BabylonEditorImportController.java#L25) |

### 资产、媒体与大屏发布

| 类与行为 | 标记 | 本地行为与证据 | 验收要点 | 固定参考 |
|---|---|---|---|---|
| <a id="cModelController"></a>`ModelController` 模型、指定版本、单包/批量迁移 | 部分 | 项目模型支持元数据和文件分版、指定版附件、用途及设备类型检索。正式处理器八组标签组合与第 13 项检索用 PNG 验证共用目录；GLB 校验另见格式专题。模板、单包 ZIP、批量迁移删除及共享引用仍缺。[资产 API](../../platform/backend/internal/api/project_assets.go) · [资源专题](project-assets-20261118.md) | 上传同名异内容的两个 GLB，更名后旧文件仍可读，换文件后校验新旧摘要。批量迁入预览列出重名项及引用去向。 | [ModelController.java L46](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-model/src/main/java/com/centraldataplatform/twin/model/controller/ModelController.java#L46) |
| <a id="cEnvModelController"></a>`EnvModelController` 环境同步清单、内容探测及共享 | 部分 | 环境 GLB 随项目资产保存和校验，支持指定版本下载。缺同步清单、HEAD 探测契约、JSON/ZIP 批量导入及跨项目绑定。[platform/backend/internal/api/project_assets.go](../../platform/backend/internal/api/project_assets.go)、[platform/backend/internal/api/project_assets_files.go](../../platform/backend/internal/api/project_assets_files.go) | 元数据更新和换文件分别比较内容标识；HEAD 与 GET 应说明相同版本、大小和类型。 | [EnvModelController.java L63](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-env-model/src/main/java/com/centraldataplatform/twin/envmodel/controller/EnvModelController.java#L63) |
| <a id="cComboModelController"></a>`ComboModelController` 组合 GLB、批量迁移与项目关系 | 部分 | 支持 `combo` 资产、新修订和下载。缺批量删除、迁移模板、JSON/ZIP 导入和共享项目关系。[platform/backend/internal/domain/project_assets.go](../../platform/backend/internal/domain/project_assets.go)、[platform/backend/internal/api/project_assets.go](../../platform/backend/internal/api/project_assets.go) | 同一 GLB 更新名称与替换内容产生可辨认修订，批量解绑一个项目后检查其他项目的访问。 | [ComboModelController.java L47](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-combo-model/src/main/java/com/centraldataplatform/twin/combomodel/controller/ComboModelController.java#L47) |
| <a id="cEnvCompositionController"></a>`EnvCompositionController` 组合定义、成员解析与预览包 | 待实现 | 可保存单个 `combo` GLB。服务端缺成员及摆放定义、固定版本解析、版本化 `preview.glb` 与整包分发。[platform/backend/internal/domain/project_assets.go](../../platform/backend/internal/domain/project_assets.go)、[platform/backend/internal/api/project_assets.go](../../platform/backend/internal/api/project_assets.go) | 组合引用成员 v1，成员升至 v2 后下载组合 v1。定义、预览及包中依赖均应来自相同修订。 | [EnvCompositionController.java L14](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-env-model/src/main/java/com/centraldataplatform/twin/envmodel/controller/EnvCompositionController.java#L14) |
| <a id="cSkyboxController"></a>`SkyboxController` 天空上传、更名、替换和删除 | 部分 | 项目天空资产支持受管上传、元数据新修订、文件替换和详情。缺引用感知的删除操作。[platform/backend/internal/api/project_assets.go](../../platform/backend/internal/api/project_assets.go)、[platform/backend/internal/api/project_assets_exr.go](../../platform/backend/internal/api/project_assets_exr.go) | 仅改名应复用原文件，错误 EXR 被拒后仍可取上一版。删除前定位使用该修订的项目文档。 | [SkyboxController.java L31](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-skybox/src/main/java/com/centraldataplatform/twin/skybox/controller/SkyboxController.java#L31) |
| <a id="cFileController"></a>`FileController` 文件目录、上传、下载与受控内联 | 部分 | 有按项目及资产修订约束的文件上传和摘要复核下载。缺参考的通用文件目录/预览访问契约。[platform/backend/internal/api/project_assets_files.go](../../platform/backend/internal/api/project_assets_files.go)、[platform/backend/internal/store/project_assets.go](../../platform/backend/internal/store/project_assets.go) | 两用户分别取同名文件及旧版，核对项目权限、内容类型和摘要。预览按允许的文件类型提供。 | [FileController.java L45](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-file/src/main/java/com/centraldataplatform/twin/file/controller/FileController.java#L45) |
| <a id="cVideoController"></a>`VideoController` 视频登记、更新和 GET/HEAD 内容 | 待实现 | 当前受管资产分类缺视频，缺视频元数据、内容读取及删除生命周期。[platform/backend/internal/domain/project_assets.go](../../platform/backend/internal/domain/project_assets.go)、[platform/backend/internal/api/server.go](../../platform/backend/internal/api/server.go) | 上传、跳转播放、查长度、改标题、删除逐步取证。删除后旧观看地址返回明确状态。 | [VideoController.java L17](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-file/src/main/java/com/centraldataplatform/twin/file/video/VideoController.java#L17) |
| <a id="cDeviceTypeController"></a>`DeviceTypeController` 类型字典与模板进出 | 待实现 | 设备登记和项目资产分类已经存在，缺启用类型列表、字典 CRUD、模板进出与被引用类型处理。[platform/backend/internal/api/devices.go](../../platform/backend/internal/api/devices.go)、[platform/backend/internal/api/server.go](../../platform/backend/internal/api/server.go) | 停用类型后历史设备仍能解释，新登记只见启用项。重复代码、无效行及有效导入分别有结果。 | [DeviceTypeController.java L36](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-model/src/main/java/com/centraldataplatform/twin/model/controller/DeviceTypeController.java#L36) |
| <a id="cScreenController"></a>`ScreenController` 草稿、克隆、接口代理与视频墙会话 | 部分 | 有项目内草稿创建/读取/保存。缺克隆预检执行、屏归属管理、受管组件代理及视频墙会话的打开、续租、释放和 HLS 文件读取。[platform/backend/internal/api/dashboard.go](../../platform/backend/internal/api/dashboard.go)、[platform/backend/internal/api/server.go](../../platform/backend/internal/api/server.go) | 克隆含引用的屏应列出并重映射依赖。分别验证媒体会话过期、显式释放和跨项目访问。 | [ScreenController.java L51](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/ScreenController.java#L51) |
| <a id="cScreenPublishController"></a>`ScreenPublishController` 单屏发布、当前版及 JSON 下载 | 部分 | 正式 API 已回读两个单屏固定快照，独立页从版本历史按项目、大屏、版本打开。发布时冻结草稿修订及文档。当前版选择与指定版 JSON 下载的验收另列。[发布事务](../../platform/backend/internal/store/dashboard_release.go) · [独立页](../../platform/web/src/PublishedDashboard.tsx) · [HTTP 回执](../../.claude/parity-integration-20261118/http-69d80f0e.json) | 发布 A、编辑为 B，取 A 比对文档与静态值。重发同一草稿及撤权后再访问均须返回对应结果。 | [ScreenPublishController.java L30](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/ScreenPublishController.java#L30) |
| <a id="cProjectScreenPublishController"></a>`ProjectScreenPublishController` 整个项目的大屏原子发布 | 待实现 | 已有单屏发布事务。缺一次锁定项目全部归属草稿、创建一批版本并返回逐屏结果的服务操作。[platform/backend/internal/api/dashboard_release.go](../../platform/backend/internal/api/dashboard_release.go) | 三屏中设置一份无效草稿，提交整批后核对三个版本计数。修复后一次成功，遇提交超时可查该批结果。 | [ProjectScreenPublishController.java L18](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/ProjectScreenPublishController.java#L18) |
| <a id="cProjectScreenThemeController"></a>`ProjectScreenThemeController` 预检摘要与项目级草稿换肤 | 实现 | 项目预览在锁内复核范围、修订及内容摘要。`dashboard` 改画布，`widgets` 写组件 `styleOverrides.themeId`，`basic` 清除覆盖。综合处理器已核对九个主题、并发冲突、第二屏失败整批回滚、12 屏/32 MiB 上限、零更新及旧发布版。[换肤计划](../../platform/backend/internal/domain/dashboard_theme.go) · [事务回执](../../.claude/parity-integration-20261118/results.md#L31) | 混排继承、显式覆盖和自定义样式的卡片、图表与按钮，对照预览的逐屏组件数及实际视觉效果。追加一屏后用旧预览应整批冲突。 | [ProjectScreenThemeController.java L20](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/ProjectScreenThemeController.java#L20) |
| <a id="cBigscreenIconController"></a>`BigscreenIconController` 自定义图标与设计器选项 | 待实现 | 缺可增改、可选择、有引用保护的自定义图标资源集合。项目图片仅提供通用文件版本。[platform/backend/internal/api/project_assets.go](../../platform/backend/internal/api/project_assets.go)、[platform/backend/internal/api/server.go](../../platform/backend/internal/api/server.go) | 创建图标后从选项接口选择，更新后按 ID 仍可打开展示。删除使用中图标应返回引用清单。 | [BigscreenIconController.java L28](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/BigscreenIconController.java#L28) |
| <a id="cPublishController"></a>`PublishController` 通用发布记录 | 部分 | 已有项目大屏的发布记录、版本详情和操作审计。缺面向多类目标的发布登记、目标筛选及结果读取。[platform/backend/internal/api/dashboard_release.go](../../platform/backend/internal/api/dashboard_release.go)、[platform/backend/internal/api/audit.go](../../platform/backend/internal/api/audit.go) | 按项目及目标类别查询同名发布，将业务发布记录与部署成功时间分别核对。 | [PublishController.java L25](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-publish/src/main/java/com/centraldataplatform/twin/publish/controller/PublishController.java#L25) |

### 来源、流程、历史与系统

| 类与行为 | 标记 | 本地行为与证据 | 验收要点 | 固定参考 |
|---|---|---|---|---|
| <a id="cDataSourceController"></a>`DataSourceController` 登记、连接测试、试读与推断 | 部分 | 可登记来源、启停及修订；按项目受管别名绑定 `http_json`，一次 HTTPS GET 后返回字段及通用结果。失败同样记历史，按来源保留最近 10 条脱敏元数据。MQTT/Socket 试读与通用连接器仍缺。[受管试读 API](../../platform/backend/internal/api/data_source_http.go) · [试读回执](../../.claude/http-source-check-20261119-zLSGW5/api-receipt.json) | 在途试读期间改来源修订或撤权，旧响应不能写入；用另一个 API 实例读取已提交的历史，比较来源修订、时间与结果。 | [DataSourceController.java L33](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/datasource/controller/DataSourceController.java#L33) |
| <a id="cDataSourceV2Controller"></a>`DataSourceV2Controller` 按来源推断与测试历史 | 部分 | 可按来源读取受管 HTTPS 测试历史，成功记录含响应推断的字段路径/类型；旧版本与本版分开显示，本地样例在浏览器处理。独立的通用来源推断、其它协议试读仍缺。[正式 API](../../platform/backend/internal/api/data_source_http.go) · [历史显示](../../platform/web/src/DataSourceHttpTests.tsx) | 同一端点改变响应结构后再试读，两次元数据可分别读回。解除绑定后仍能查旧修订；按第 11 次提交核对最近十条。 | [DataSourceV2Controller.java L22](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/datasource/controller/DataSourceV2Controller.java#L22) |
| <a id="cDatasetController"></a>`DatasetController` 数据集列表、最新快照、字段和行 | 部分 | 手工静态集保留自己的当前版与历史行；项目级 `/flow-outputs` 统一列出各流程成功快照，提供按保存时名称检索及固定来源追溯。失败无输出，零行成功仍有字段。外部来源和流式物化仍缺。[手工集](../../platform/backend/internal/api/datasets.go) · [输出目录](../../platform/backend/internal/api/project_flows.go) | 先保存手工 v1、执行成功及失败流程，再改输入与流程名。查旧名称、旧版本和行分页，跨项目同一流程 ID 只能返回本项目输出。 | [DatasetController.java L26](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/dataset/controller/DatasetController.java#L26) |
| <a id="cDatasetV2Controller"></a>`DatasetV2Controller` 按数据集定位快照、字段与行 | 部分 | 按项目与手工数据集 ID 可查版本、字段及行。流程成功输出在同一正式页面以独立身份列出，保持 `/datasets` 兼容；可按固定流程版本和 runId 查旧行及保留状态。[手工集 API](../../platform/backend/internal/api/datasets.go) · [目录与行](../../platform/backend/internal/api/project_flows.go) | 将字段更名后核对旧字段、类型与空值；日志过期时读 129 行快照的末页，撤权后目录及单页均应拒绝。 | [DatasetV2Controller.java L25](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/dataset/controller/DatasetV2Controller.java#L25) |
| <a id="cDataFlowController"></a>`DataFlowController` 流程保存、校验、迁移及调度 | 部分 | 已有可持久化静态图、编译校验、版本和手工运行。缺跨项目导入导出、删除、定时及启停策略。[platform/backend/internal/api/project_flows.go](../../platform/backend/internal/api/project_flows.go)、[platform/backend/internal/domain/project_flow.go](../../platform/backend/internal/domain/project_flow.go) | 验证断环、缺上游及唯一输出。迁移到新项目时预检数据集版本映射；定时启停要有真实执行记录。 | [DataFlowController.java L31](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flow/controller/DataFlowController.java#L31) |
| <a id="cDataFlowV2Controller"></a>`DataFlowV2Controller` 调度启停、图校验及停止运行 | 部分 | 图校验已接通。缺运行时停止、查询/启停调度及删除流程的状态转换。[platform/backend/internal/api/project_flows.go](../../platform/backend/internal/api/project_flows.go) | 校验同一无效图应返回错误节点。停止活动运行后记录终态，再启调度时已有执行记录可追溯。 | [DataFlowV2Controller.java L25](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flow/controller/DataFlowV2Controller.java#L25) |
| <a id="cDataFlowPublishController"></a>`DataFlowPublishController` 发布版本、比较、回滚和转草稿 | 部分 | 可读取流程历史修订及固定版定义。缺区分草稿/生效发布的指针、回滚、比较和复制到草稿的操作。[platform/backend/internal/api/project_flows.go](../../platform/backend/internal/api/project_flows.go) | 发布 V1 后改草稿为 V2，比对节点和输入修订。回滚只切发布指针，转草稿前核对当前草稿修订。 | [DataFlowPublishController.java L25](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flow/controller/DataFlowPublishController.java#L25) |
| <a id="cFlowApiPublishController"></a>`FlowApiPublishController` 开放流程调用与密钥轮换 | 待实现 | 项目成员可授权发起手工运行，缺单个已发布流程的对外调用契约、停用和密钥轮换。[platform/backend/internal/api/project_flows.go](../../platform/backend/internal/api/project_flows.go)、[platform/backend/internal/api/server.go](../../platform/backend/internal/api/server.go) | 在隔离测试配置上核对调用目标版本、停用即时生效与审计脱敏；轮换后验证新旧授权分别生效/失效。 | [FlowApiPublishController.java L28](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flowapi/controller/FlowApiPublishController.java#L28) |
| <a id="cDataFlowRunController"></a>`DataFlowRunController` 指定执行类型、发布与参数重跑 | 部分 | 能手工执行固定项目流程修订，并落运行结果/输入修订。缺 `runType`、`publishId`、`runParams` 及按历史记录重跑的等价语义。[platform/backend/internal/store/project_flow_runs.go](../../platform/backend/internal/store/project_flow_runs.go)、[platform/backend/internal/api/project_flows.go](../../platform/backend/internal/api/project_flows.go) | 同一流程以两组参数运行，记录精确输入。重跑第一条后查看新运行 ID、关联来源和输出。 | [DataFlowRunController.java L18](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/run/controller/DataFlowRunController.java#L18) |
| <a id="cDataFlowRunV2Controller"></a>`DataFlowRunV2Controller` 携参运行、按 URL 中的 runId 重跑 | 部分 | 有手动运行及按 ID 读取日志。参考用 `/runs/{runId}/rerun` 从旧记录重跑；本地需另选流程修订才可再运行。[platform/backend/internal/api/project_flows.go](../../platform/backend/internal/api/project_flows.go) | 修改草稿与默认参数后仍可按旧 runId 复现。旧记录已过保留期时给出明确结果。 | [DataFlowRunV2Controller.java L20](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/run/controller/DataFlowRunV2Controller.java#L20) |
| <a id="cDataJobLogController"></a>`DataJobLogController` 作业记录查询与逐次详情 | 部分 | 按项目/流程/状态查手工运行、节点计数和错误码；101 次运行后确实保留最近 100 条轨迹，更早成功快照仍可读，失败运行无输出。调度与流式作业尚缺。[运行事务](../../platform/backend/internal/store/project_flow_runs.go) · [轮转回执](../../.claude/parity-integration-20261118/output-catalog-20874095344b/handlers.json) | 让一次成功、一次失败进入保留期，再触发轮转。核对旧轨迹不可得、成功输出仍可分页、归档可读、撤权后返回 404。 | [DataJobLogController.java L20](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/run/controller/DataJobLogController.java#L20) |
| <a id="cDataFlowAlertController"></a>`DataFlowAlertController` 规则、告警查询与处置 | 待实现 | 缺规则、按流程的规则查询、告警记录、单条和批量处置状态。运行失败目前体现在流程日志。[platform/backend/internal/api/project_flows.go](../../platform/backend/internal/api/project_flows.go)、[platform/backend/internal/api/server.go](../../platform/backend/internal/api/server.go) | 重复投递同一事件并重复处置，结果有明确身份。按项目批量处置时核对实际命中范围及审计。 | [DataFlowAlertController.java L30](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/alert/controller/DataFlowAlertController.java#L30) |
| <a id="cMqttLatestController"></a>`MqttLatestController` 最新 MQTT 存储和按设备明细 | 待实现 | 接入进程将原始信封转 Kafka。缺最新记录物化、查询/详情/按设备读取和存储状态接口。[platform/backend/internal/ingest/bridge.go](../../platform/backend/internal/ingest/bridge.go)、[platform/backend/internal/api/server.go](../../platform/backend/internal/api/server.go) | 乱序投递同设备两条消息，展示排序依据、设备时钟和接收时间。无设备观测时返回空结果。 | [MqttLatestController.java L15](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/mqttlatest/MqttLatestController.java#L15) |
| <a id="cMqttSubscribeTestController"></a>`MqttSubscribeTestController` 限时真实 MQTT 订阅 | 待实现 | 常驻 ingest 消费者与数据源登记均有实现，缺按测试请求开启、返回样本并关闭的受管订阅。[platform/backend/internal/ingest/bridge.go](../../platform/backend/internal/ingest/bridge.go)、[platform/backend/internal/api/data_sources.go](../../platform/backend/internal/api/data_sources.go) | 用获准测试主题分别观察到消息、无消息超时及连接被拒。请求结束核对订阅释放及样本脱敏。 | [MqttSubscribeTestController.java L19](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/run/controller/MqttSubscribeTestController.java#L19) |
| <a id="cSocketReceiveTestController"></a>`SocketReceiveTestController` 限时 Socket 接收探测 | 待实现 | 来源能登记协议与字段，缺项目范围内的受管连接、限时接收、样本与清理处理。[platform/backend/internal/api/data_sources.go](../../platform/backend/internal/api/data_sources.go) | 用获准回环测试源验证有数据、超时、取消三种结果；资源释放后可再次启动相同测试。 | [SocketReceiveTestController.java L19](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/run/controller/SocketReceiveTestController.java#L19) |
| <a id="cVisualAppController"></a>`VisualAppController` 应用配置、预览和发布视图 | 待实现 | 有静态结果集和大屏，缺独立应用模型、绑定、保存、删除、预览和发布读取。[platform/backend/internal/api/datasets.go](../../platform/backend/internal/api/datasets.go)、[platform/backend/internal/api/server.go](../../platform/backend/internal/api/server.go) | 应用绑定结果集 v1 发布，改草稿后分别查询草稿/发布版，核对读取权限、空数据和固定版本。 | [VisualAppController.java L22](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/visual/controller/VisualAppController.java#L22) |
| <a id="cVisualAppV2Controller"></a>`VisualAppV2Controller` 按应用身份发布与读取当前版 | 待实现 | 单屏版本和应用发布属于不同文档类型，服务端缺应用生效版本读写。[platform/backend/internal/api/dashboard_release.go](../../platform/backend/internal/api/dashboard_release.go)、[platform/backend/internal/api/server.go](../../platform/backend/internal/api/server.go) | 使用同名屏和应用验证读取目标。发布确认后，指定应用 ID 可读回发布时配置及依赖信息。 | [VisualAppV2Controller.java L20](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/visual/controller/VisualAppV2Controller.java#L20) |
| <a id="cHistoryController"></a>`HistoryController` 历史来源、探测、采集策略与任务 | 待实现 | 桌面有 SQLite 历史服务；中台缺该控制面的来源目录/导入候选、凭据引用更新、探测/退役、采集配置校验、提供者激活、暂停/恢复及任务取消。[src/main/services/history/service.ts](../../src/main/services/history/service.ts)、[platform/backend/internal/api/server.go](../../platform/backend/internal/api/server.go) | 在同一项目依次探测、应用策略、暂停、恢复、取消任务，核对任务 ID、操作者和状态。管理结果只含可公开来源描述。 | [HistoryController.java L28](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-history/src/main/java/com/centraldataplatform/twin/history/controller/HistoryController.java#L28) |
| <a id="cHistoryReadController"></a>`HistoryReadController` 覆盖区间、会话、时间点与分块 | 待实现 | 桌面快照和 Viewer 历史回放各有协议，中台缺按发布提供覆盖区间、打开会话、点查、分块、取消、变化、事件、关闭的读取平面。[src/main/services/history/worker.ts](../../src/main/services/history/worker.ts)、[platform/backend/internal/api/server.go](../../platform/backend/internal/api/server.go) | 固定版本开会话，跨无采样区间取点查/分块并取消。缺失与过期显式呈现，关闭后再查询应报告会话终态。 | [HistoryReadController.java L23](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-history/src/main/java/com/centraldataplatform/twin/history/controller/HistoryReadController.java#L23) |
| <a id="cAuthController"></a>`AuthController` 登录、退出、当前身份与权限 | 部分 | Go API 建立、读取和撤销真实会话，项目接口给出有效角色。参考四个入口提供匿名兼容行为及空权限集合。本地按正式鉴权验收，缺同形状的兼容协议。[platform/backend/internal/api/session.go](../../platform/backend/internal/api/session.go)、[platform/backend/internal/api/server.go](../../platform/backend/internal/api/server.go) | 用测试账号核对当前身份、项目角色、退出及会话切换；注销后的受保护读取应返回未认证。 | [AuthController.java L20](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/auth/AuthController.java#L20) |
| <a id="cSystemBrandConfigController"></a>`SystemBrandConfigController` 品牌读取、保存与恢复默认 | 待实现 | 页面品牌由本地组件提供，缺管理员持久化品牌配置和恢复默认的接口。[platform/web/src/components.tsx](../../platform/web/src/components.tsx)、[platform/backend/internal/api/server.go](../../platform/backend/internal/api/server.go) | 保存测试 Logo 后重载登录页及工作台，恢复默认后再读取配置，内容与显示一致。 | [SystemBrandConfigController.java L24](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/brandconfig/controller/SystemBrandConfigController.java#L24) |
| <a id="cMenuIconConfigController"></a>`MenuIconConfigController` 菜单配置及分项重置 | 待实现 | 名称和图标按正式 Web 配置渲染，服务端缺列表、保存、整项重置和名称/图标分项重置。[platform/web/src/App.tsx](../../platform/web/src/App.tsx)、[platform/backend/internal/api/server.go](../../platform/backend/internal/api/server.go) | 只重置图标并读回菜单名，检查稳定菜单 ID 及菜单权限。 | [MenuIconConfigController.java L24](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/menuconfig/controller/MenuIconConfigController.java#L24) |
| <a id="cI18nController"></a>`I18nController` 语言、词条、运行包与引用保护 | 待实现 | 缺语言/词条版本、运行包组装、引用查询、批量保存和仅导入缺项操作。[platform/backend/internal/api/server.go](../../platform/backend/internal/api/server.go) | 导入含已译词条的语言包，已有译文应保留。被草稿引用的词条可查询来源，删除时应提示依赖。 | [I18nController.java L11](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/i18n/controller/I18nController.java#L11) |
| <a id="cSystemNginxController"></a>`SystemNginxController` 部署配置、服务状态及重载 | 待实现 | 平台服务有健康与就绪检查，缺内置 nginx 配置管理和有回滚结果的部署重载。[platform/backend/internal/api/server.go](../../platform/backend/internal/api/server.go) | 在隔离环境保存待验证配置，失败返回可诊断的原因。读运行状态时能区分“已保存配置”与“实际生效版本”。 | [SystemNginxController.java L27](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/nginx/controller/SystemNginxController.java#L27) |
| <a id="cOperationLogController"></a>`OperationLogController` 日志配置、清理、查询与详情 | 部分 | 事务内审计和服务端分页查询已接入。UI 关键词只筛当前页，详情展开当前事件。缺参考的请求日志配置和清理触发。[platform/backend/internal/api/audit.go](../../platform/backend/internal/api/audit.go)、[platform/web/src/AuditPage.tsx](../../platform/web/src/AuditPage.tsx#L102) | 过滤翻页后仍能定位目标事件。清理前预估范围，核对审计保留策略和操作者可见范围。 | [OperationLogController.java L29](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/operationlog/controller/OperationLogController.java#L29) |
| <a id="cRunLogCleanupController"></a>`RunLogCleanupController` 清理策略、任务停续与存储回收 | 待实现 | 流程运行日志按项目固定条数裁剪，结果表独立保留。缺容量评估、清理配置、可查询/停止/恢复的清理任务和存储回收。[platform/backend/internal/store/project_flow_runs.go](../../platform/backend/internal/store/project_flow_runs.go)、[platform/backend/internal/api/server.go](../../platform/backend/internal/api/server.go) | 造隔离日志样本，先记录估算，再分批清理、暂停、恢复，最后核对剩余行、输出引用和实际回收量。 | [RunLogCleanupController.java L13](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/operationlog/controller/RunLogCleanupController.java#L13) |

<a id="api-mappings"></a>

## 控制器方法映射

55 个控制器共声明 325 处方法级映射。逐一展开路径别名与显式 HTTP 动词，得到 355 个方法、完整路径与请求格式组合。`—` 表示该注解未显式约束媒体类型。展开类名可查完整路径，右列定位到方法注解首行。

历史管理一处注解声明 21 个路径，历史读取一处声明 9 个。旧工程上传的 `/project/upload`、`/folder` 共用一个处理方法。视频内容同时声明 GET 与 HEAD。环境和组合资源的同一路径分别接受 JSON 与 multipart。

<details>
<summary><code>ProjectController</code> · 25 项</summary>

类级路径 `/api/v1/projects`。[类级注解 L47](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectController.java#L47)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/projects/query` | — | — | [L82](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectController.java#L82) |
| POST | `/api/v1/projects/create` | — | — | [L95](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectController.java#L95) |
| POST | `/api/v1/projects/update` | — | — | [L107](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectController.java#L107) |
| POST | `/api/v1/projects/detail` | — | — | [L119](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectController.java#L119) |
| POST | `/api/v1/projects/delete` | — | — | [L131](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectController.java#L131) |
| POST | `/api/v1/projects/{id}/transfer/export` | — | — | [L144](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectController.java#L144) |
| POST | `/api/v1/projects/transfer/import` | — | — | [L156](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectController.java#L156) |
| POST | `/api/v1/projects/config/resource-project-counts` | — | — | [L172](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectController.java#L172) |
| POST | `/api/v1/projects/{id}/resource-changes/query` | — | — | [L181](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectController.java#L181) |
| POST | `/api/v1/projects/config/save` | — | — | [L199](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectController.java#L199) |
| POST | `/api/v1/projects/{id}/config/scenes/query` | — | — | [L213](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectController.java#L213) |
| POST | `/api/v1/projects/config/scenes/bind` | — | — | [L227](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectController.java#L227) |
| POST | `/api/v1/projects/config/scenes/unbind` | — | — | [L240](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectController.java#L240) |
| POST | `/api/v1/projects/{id}/config/screens/query` | — | — | [L254](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectController.java#L254) |
| POST | `/api/v1/projects/config/screens/bind` | — | — | [L268](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectController.java#L268) |
| POST | `/api/v1/projects/config/screens/unbind` | — | — | [L281](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectController.java#L281) |
| POST | `/api/v1/projects/{id}/config/models/query` | — | — | [L295](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectController.java#L295) |
| POST | `/api/v1/projects/config/models/bind` | — | — | [L309](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectController.java#L309) |
| POST | `/api/v1/projects/config/models/unbind` | — | — | [L322](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectController.java#L322) |
| POST | `/api/v1/projects/{id}/config/env-models/query` | — | — | [L336](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectController.java#L336) |
| POST | `/api/v1/projects/config/env-models/bind` | — | — | [L350](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectController.java#L350) |
| POST | `/api/v1/projects/config/env-models/unbind` | — | — | [L363](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectController.java#L363) |
| POST | `/api/v1/projects/{id}/config/combo-models/query` | — | — | [L377](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectController.java#L377) |
| POST | `/api/v1/projects/config/combo-models/bind` | — | — | [L391](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectController.java#L391) |
| POST | `/api/v1/projects/config/combo-models/unbind` | — | — | [L404](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectController.java#L404) |

</details>

<details>
<summary><code>SceneController</code> · 13 项</summary>

类级路径 `/api/v1/scenes`。[类级注解 L36](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-scene/src/main/java/com/centraldataplatform/twin/scene/controller/SceneController.java#L36)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/scenes/query` | — | — | [L69](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-scene/src/main/java/com/centraldataplatform/twin/scene/controller/SceneController.java#L69) |
| POST | `/api/v1/scenes/create` | — | — | [L89](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-scene/src/main/java/com/centraldataplatform/twin/scene/controller/SceneController.java#L89) |
| POST | `/api/v1/scenes/detail` | — | — | [L117](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-scene/src/main/java/com/centraldataplatform/twin/scene/controller/SceneController.java#L117) |
| POST | `/api/v1/scenes/update` | — | — | [L138](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-scene/src/main/java/com/centraldataplatform/twin/scene/controller/SceneController.java#L138) |
| POST | `/api/v1/scenes/delete` | — | — | [L170](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-scene/src/main/java/com/centraldataplatform/twin/scene/controller/SceneController.java#L170) |
| POST | `/api/v1/scenes/{id}/file-reference` | — | — | [L183](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-scene/src/main/java/com/centraldataplatform/twin/scene/controller/SceneController.java#L183) |
| POST | `/api/v1/scenes/config/detail` | — | — | [L195](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-scene/src/main/java/com/centraldataplatform/twin/scene/controller/SceneController.java#L195) |
| POST | `/api/v1/scenes/{id}/config/screens/query` | — | — | [L208](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-scene/src/main/java/com/centraldataplatform/twin/scene/controller/SceneController.java#L208) |
| POST | `/api/v1/scenes/config/screens/bind` | — | — | [L222](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-scene/src/main/java/com/centraldataplatform/twin/scene/controller/SceneController.java#L222) |
| POST | `/api/v1/scenes/config/screens/unbind` | — | — | [L235](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-scene/src/main/java/com/centraldataplatform/twin/scene/controller/SceneController.java#L235) |
| POST | `/api/v1/scenes/{id}/config/models/query` | — | — | [L249](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-scene/src/main/java/com/centraldataplatform/twin/scene/controller/SceneController.java#L249) |
| POST | `/api/v1/scenes/config/models/bind` | — | — | [L263](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-scene/src/main/java/com/centraldataplatform/twin/scene/controller/SceneController.java#L263) |
| POST | `/api/v1/scenes/config/models/unbind` | — | — | [L276](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-scene/src/main/java/com/centraldataplatform/twin/scene/controller/SceneController.java#L276) |

</details>

<details>
<summary><code>ProjectDeleteMaintenanceController</code> · 4 项</summary>

类级路径 `/api/v1/projects/delete-maintenance`。[类级注解 L20](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectDeleteMaintenanceController.java#L20)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/projects/delete-maintenance/prepare` | — | — | [L30](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectDeleteMaintenanceController.java#L30) |
| POST | `/api/v1/projects/delete-maintenance/execute` | — | — | [L37](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectDeleteMaintenanceController.java#L37) |
| GET | `/api/v1/projects/delete-maintenance/operations/{operationId}` | — | — | [L45](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectDeleteMaintenanceController.java#L45) |
| POST | `/api/v1/projects/delete-maintenance/operations/{operationId}/retry-cleanup` | — | — | [L51](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectDeleteMaintenanceController.java#L51) |

</details>

<details>
<summary><code>ProjectTransferArchiveController</code> · 6 项</summary>

类级路径 `/api/v1/projects`。[类级注解 L41](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectTransferArchiveController.java#L41)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/projects/{id}/transfer/archive/export` | — | — | [L63](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectTransferArchiveController.java#L63) |
| POST | `/api/v1/projects/transfer/archive/export/progress` | — | — | [L131](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectTransferArchiveController.java#L131) |
| GET | `/api/v1/projects/transfer/archive/export/progress/{progressId}` | — | — | [L137](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectTransferArchiveController.java#L137) |
| POST | `/api/v1/projects/transfer/archive/import/progress` | — | — | [L144](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectTransferArchiveController.java#L144) |
| GET | `/api/v1/projects/transfer/archive/import/progress/{progressId}` | — | — | [L150](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectTransferArchiveController.java#L150) |
| POST | `/api/v1/projects/transfer/archive/import` | multipart/form-data | — | [L157](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectTransferArchiveController.java#L157) |

</details>

<details>
<summary><code>ProjectTransferArchivePreviewController</code> · 3 项</summary>

类级路径 `/api/v1/projects/transfer/archive`。[类级注解 L21](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectTransferArchivePreviewController.java#L21)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/projects/transfer/archive/preview` | multipart/form-data | — | [L32](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectTransferArchivePreviewController.java#L32) |
| POST | `/api/v1/projects/transfer/archive/execute` | — | — | [L43](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectTransferArchivePreviewController.java#L43) |
| DELETE | `/api/v1/projects/transfer/archive/preview/{previewId}` | — | — | [L59](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectTransferArchivePreviewController.java#L59) |

</details>

<details>
<summary><code>ProjectTransferOperationController</code> · 1 项</summary>

类级路径 `/api/v1/projects/transfer/archive/operations`。[类级注解 L12](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectTransferOperationController.java#L12)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| GET | `/api/v1/projects/transfer/archive/operations/{operationId}` | — | — | [L20](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-project/src/main/java/com/centraldataplatform/twin/project/controller/ProjectTransferOperationController.java#L20) |

</details>

<details>
<summary><code>TwinIntegrationController</code> · 4 项</summary>

类级路径 `/api/v1/integration`。[类级注解 L26](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-integration/src/main/java/com/centraldataplatform/twin/integration/controller/TwinIntegrationController.java#L26)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/integration/project-screens/tree` | — | — | [L41](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-integration/src/main/java/com/centraldataplatform/twin/integration/controller/TwinIntegrationController.java#L41) |
| POST | `/api/v1/integration/projects/detail` | — | — | [L53](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-integration/src/main/java/com/centraldataplatform/twin/integration/controller/TwinIntegrationController.java#L53) |
| POST | `/api/v1/integration/screens/create` | — | — | [L65](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-integration/src/main/java/com/centraldataplatform/twin/integration/controller/TwinIntegrationController.java#L65) |
| POST | `/api/v1/integration/screens/update` | — | — | [L77](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-integration/src/main/java/com/centraldataplatform/twin/integration/controller/TwinIntegrationController.java#L77) |

</details>

<details>
<summary><code>EditorProjectController</code> · 6 项</summary>

类级路径 `/api/v1/editor/projects`。[类级注解 L25](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorProjectController.java#L25)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/editor/projects/query` | — | — | [L35](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorProjectController.java#L35) |
| POST | `/api/v1/editor/projects/create` | — | — | [L42](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorProjectController.java#L42) |
| POST | `/api/v1/editor/projects/detail` | — | — | [L48](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorProjectController.java#L48) |
| POST | `/api/v1/editor/projects/delete` | — | — | [L54](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorProjectController.java#L54) |
| POST | `/api/v1/editor/projects/manifest/import` | — | — | [L61](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorProjectController.java#L61) |
| POST | `/api/v1/editor/projects/manifest/export` | — | — | [L67](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorProjectController.java#L67) |

</details>

<details>
<summary><code>EditorAssetController</code> · 5 项</summary>

完整路径声明在各方法的注解上。

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/editor/folders/create` | — | — | [L36](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorAssetController.java#L36) |
| POST | `/api/v1/editor/assets/create` | — | — | [L42](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorAssetController.java#L42) |
| POST | `/api/v1/editor/assets/query` | — | — | [L48](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorAssetController.java#L48) |
| POST | `/api/v1/editor/assets/dependencies/graph` | — | — | [L54](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorAssetController.java#L54) |
| POST | `/api/v1/editor/assets/dependencies/update` | — | — | [L60](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorAssetController.java#L60) |

</details>

<details>
<summary><code>EditorAssetVersionController</code> · 3 项</summary>

完整路径声明在各方法的注解上。

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/editor/assets/versions/create` | — | — | [L33](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorAssetVersionController.java#L33) |
| POST | `/api/v1/editor/assets/versions/list` | — | — | [L39](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorAssetVersionController.java#L39) |
| POST | `/api/v1/editor/assets/versions/detail` | — | — | [L45](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorAssetVersionController.java#L45) |

</details>

<details>
<summary><code>EditorProjectVersionController</code> · 7 项</summary>

完整路径声明在各方法的注解上。

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/editor/projects/versions/create` | — | — | [L48](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorProjectVersionController.java#L48) |
| POST | `/api/v1/editor/projects/versions/list` | — | — | [L54](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorProjectVersionController.java#L54) |
| POST | `/api/v1/editor/projects/versions/detail` | — | — | [L60](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorProjectVersionController.java#L60) |
| POST | `/api/v1/editor/projects/versions/package/export` | — | — | [L66](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorProjectVersionController.java#L66) |
| POST | `/api/v1/editor/projects/versions/dist-package/export` | — | — | [L72](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorProjectVersionController.java#L72) |
| GET | `/api/v1/editor/projects/{editorProjectId}/versions/{editorProjectVersionId}/package/export` | — | — | [L78](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorProjectVersionController.java#L78) |
| GET | `/api/v1/editor/projects/{editorProjectId}/versions/{editorProjectVersionId}/dist-package/export` | — | — | [L85](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorProjectVersionController.java#L85) |

</details>

<details>
<summary><code>EditorProjectPublishController</code> · 5 项</summary>

完整路径声明在各方法的注解上。

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/editor/projects/publishes/create` | — | — | [L39](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorProjectPublishController.java#L39) |
| POST | `/api/v1/editor/projects/publishes/list` | — | — | [L45](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorProjectPublishController.java#L45) |
| POST | `/api/v1/editor/projects/publishes/detail` | — | — | [L51](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorProjectPublishController.java#L51) |
| POST | `/api/v1/editor/projects/publishes/nginx/deploy` | — | — | [L57](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorProjectPublishController.java#L57) |
| POST | `/api/v1/editor/projects/publishes/nginx/deploy-latest` | — | — | [L63](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorProjectPublishController.java#L63) |

</details>

<details>
<summary><code>EditorProjectRuntimeController</code> · 2 项</summary>

完整路径声明在各方法的注解上。

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/editor/projects/runtime/activate` | — | — | [L29](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorProjectRuntimeController.java#L29) |
| POST | `/api/v1/editor/projects/runtime/detail` | — | — | [L35](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/EditorProjectRuntimeController.java#L35) |

</details>

<details>
<summary><code>DigitalTwinController</code> · 15 项</summary>

类级路径 `/api/v1/digital-twin`。[类级注解 L42](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/DigitalTwinController.java#L42)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/digital-twin/resource-snapshots/capture` | — | — | [L61](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/DigitalTwinController.java#L61) |
| POST | `/api/v1/digital-twin/resource-snapshots/validate` | — | — | [L67](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/DigitalTwinController.java#L67) |
| POST | `/api/v1/digital-twin/publish-tasks/prepare` | — | — | [L73](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/DigitalTwinController.java#L73) |
| PUT | `/api/v1/digital-twin/uploads/{id}/chunks/{index}` | — | — | [L79](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/DigitalTwinController.java#L79) |
| GET | `/api/v1/digital-twin/uploads/{id}` | — | — | [L91](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/DigitalTwinController.java#L91) |
| POST | `/api/v1/digital-twin/uploads/{id}/complete` | — | — | [L97](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/DigitalTwinController.java#L97) |
| POST | `/api/v1/digital-twin/publish-tasks/commit` | — | — | [L103](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/DigitalTwinController.java#L103) |
| POST | `/api/v1/digital-twin/publish-tasks/cancel` | — | — | [L109](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/DigitalTwinController.java#L109) |
| POST | `/api/v1/digital-twin/publish-tasks/query` | — | — | [L115](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/DigitalTwinController.java#L115) |
| POST | `/api/v1/digital-twin/publish-tasks/detail` | — | — | [L122](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/DigitalTwinController.java#L122) |
| POST | `/api/v1/digital-twin/projects/status` | — | — | [L128](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/DigitalTwinController.java#L128) |
| POST | `/api/v1/digital-twin/runtime-config/detail` | — | — | [L134](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/DigitalTwinController.java#L134) |
| POST | `/api/v1/digital-twin/runtime-config/save` | — | — | [L140](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/DigitalTwinController.java#L140) |
| POST | `/api/v1/digital-twin/publishes/rollback` | — | — | [L147](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/DigitalTwinController.java#L147) |
| POST | `/api/v1/digital-twin/projects/offline` | — | — | [L153](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/DigitalTwinController.java#L153) |

</details>

<details>
<summary><code>BabylonEditorImportController</code> · 4 项</summary>

类级路径 `/api/v1/editor/projects/babylon/import`。[类级注解 L24](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/BabylonEditorImportController.java#L24)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/editor/projects/babylon/import/path` | — | — | [L34](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/BabylonEditorImportController.java#L34) |
| POST | `/api/v1/editor/projects/babylon/import/upload` | multipart/form-data | — | [L40](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/BabylonEditorImportController.java#L40) |
| POST | `/api/v1/editor/projects/babylon/import/project/upload` | multipart/form-data | — | [L53](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/BabylonEditorImportController.java#L53) |
| POST | `/api/v1/editor/projects/babylon/import/folder` | multipart/form-data | — | [L53](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-editor/src/main/java/com/centraldataplatform/twin/editor/controller/BabylonEditorImportController.java#L53) |

</details>

<details>
<summary><code>ModelController</code> · 14 项</summary>

类级路径 `/api/v1/models`。[类级注解 L45](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-model/src/main/java/com/centraldataplatform/twin/model/controller/ModelController.java#L45)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/models/query` | — | — | [L73](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-model/src/main/java/com/centraldataplatform/twin/model/controller/ModelController.java#L73) |
| POST | `/api/v1/models/create` | — | — | [L98](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-model/src/main/java/com/centraldataplatform/twin/model/controller/ModelController.java#L98) |
| POST | `/api/v1/models/detail` | — | — | [L140](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-model/src/main/java/com/centraldataplatform/twin/model/controller/ModelController.java#L140) |
| POST | `/api/v1/models/update` | — | — | [L166](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-model/src/main/java/com/centraldataplatform/twin/model/controller/ModelController.java#L166) |
| POST | `/api/v1/models/delete` | — | — | [L212](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-model/src/main/java/com/centraldataplatform/twin/model/controller/ModelController.java#L212) |
| POST | `/api/v1/models/batch-delete` | — | — | [L222](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-model/src/main/java/com/centraldataplatform/twin/model/controller/ModelController.java#L222) |
| POST | `/api/v1/models/{id}/projects/query` | — | — | [L232](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-model/src/main/java/com/centraldataplatform/twin/model/controller/ModelController.java#L232) |
| POST | `/api/v1/models/{id}/versions/query` | — | — | [L246](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-model/src/main/java/com/centraldataplatform/twin/model/controller/ModelController.java#L246) |
| POST | `/api/v1/models/{id}/versions/{versionId}/detail` | — | — | [L252](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-model/src/main/java/com/centraldataplatform/twin/model/controller/ModelController.java#L252) |
| POST | `/api/v1/models/template/download` | — | — | [L264](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-model/src/main/java/com/centraldataplatform/twin/model/controller/ModelController.java#L264) |
| POST | `/api/v1/models/export` | — | — | [L276](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-model/src/main/java/com/centraldataplatform/twin/model/controller/ModelController.java#L276) |
| POST | `/api/v1/models/import` | multipart/form-data | — | [L291](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-model/src/main/java/com/centraldataplatform/twin/model/controller/ModelController.java#L291) |
| POST | `/api/v1/models/{id}/export` | — | — | [L297](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-model/src/main/java/com/centraldataplatform/twin/model/controller/ModelController.java#L297) |
| POST | `/api/v1/models/import-single` | multipart/form-data | — | [L303](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-model/src/main/java/com/centraldataplatform/twin/model/controller/ModelController.java#L303) |

</details>

<details>
<summary><code>EnvModelController</code> · 18 项</summary>

类级路径 `/api/v1/env-models`。[类级注解 L62](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-env-model/src/main/java/com/centraldataplatform/twin/envmodel/controller/EnvModelController.java#L62)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/env-models/query` | — | — | [L101](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-env-model/src/main/java/com/centraldataplatform/twin/envmodel/controller/EnvModelController.java#L101) |
| POST | `/api/v1/env-models/sync-manifest/query` | — | — | [L111](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-env-model/src/main/java/com/centraldataplatform/twin/envmodel/controller/EnvModelController.java#L111) |
| POST | `/api/v1/env-models/create` | application/json | — | [L124](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-env-model/src/main/java/com/centraldataplatform/twin/envmodel/controller/EnvModelController.java#L124) |
| POST | `/api/v1/env-models/create` | multipart/form-data | — | [L140](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-env-model/src/main/java/com/centraldataplatform/twin/envmodel/controller/EnvModelController.java#L140) |
| POST | `/api/v1/env-models/detail` | — | — | [L158](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-env-model/src/main/java/com/centraldataplatform/twin/envmodel/controller/EnvModelController.java#L158) |
| POST | `/api/v1/env-models/update` | application/json | — | [L170](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-env-model/src/main/java/com/centraldataplatform/twin/envmodel/controller/EnvModelController.java#L170) |
| POST | `/api/v1/env-models/update` | multipart/form-data | — | [L188](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-env-model/src/main/java/com/centraldataplatform/twin/envmodel/controller/EnvModelController.java#L188) |
| POST | `/api/v1/env-models/delete` | — | — | [L208](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-env-model/src/main/java/com/centraldataplatform/twin/envmodel/controller/EnvModelController.java#L208) |
| POST | `/api/v1/env-models/batch-delete` | — | — | [L218](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-env-model/src/main/java/com/centraldataplatform/twin/envmodel/controller/EnvModelController.java#L218) |
| POST | `/api/v1/env-models/template/download` | — | — | [L230](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-env-model/src/main/java/com/centraldataplatform/twin/envmodel/controller/EnvModelController.java#L230) |
| POST | `/api/v1/env-models/export` | — | — | [L242](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-env-model/src/main/java/com/centraldataplatform/twin/envmodel/controller/EnvModelController.java#L242) |
| POST | `/api/v1/env-models/import` | application/json | — | [L254](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-env-model/src/main/java/com/centraldataplatform/twin/envmodel/controller/EnvModelController.java#L254) |
| POST | `/api/v1/env-models/import` | multipart/form-data | — | [L266](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-env-model/src/main/java/com/centraldataplatform/twin/envmodel/controller/EnvModelController.java#L266) |
| POST | `/api/v1/env-models/{id}/projects/query` | — | — | [L279](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-env-model/src/main/java/com/centraldataplatform/twin/envmodel/controller/EnvModelController.java#L279) |
| POST | `/api/v1/env-models/projects/bind` | — | — | [L293](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-env-model/src/main/java/com/centraldataplatform/twin/envmodel/controller/EnvModelController.java#L293) |
| POST | `/api/v1/env-models/projects/unbind` | — | — | [L306](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-env-model/src/main/java/com/centraldataplatform/twin/envmodel/controller/EnvModelController.java#L306) |
| GET | `/api/v1/env-models/{id}/file` | — | — | [L316](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-env-model/src/main/java/com/centraldataplatform/twin/envmodel/controller/EnvModelController.java#L316) |
| HEAD | `/api/v1/env-models/{id}/file` | — | — | [L350](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-env-model/src/main/java/com/centraldataplatform/twin/envmodel/controller/EnvModelController.java#L350) |

</details>

<details>
<summary><code>ComboModelController</code> · 14 项</summary>

类级路径 `/api/v1/combo-models`。[类级注解 L46](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-combo-model/src/main/java/com/centraldataplatform/twin/combomodel/controller/ComboModelController.java#L46)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/combo-models/query` | — | — | [L79](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-combo-model/src/main/java/com/centraldataplatform/twin/combomodel/controller/ComboModelController.java#L79) |
| POST | `/api/v1/combo-models/create` | — | — | [L92](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-combo-model/src/main/java/com/centraldataplatform/twin/combomodel/controller/ComboModelController.java#L92) |
| POST | `/api/v1/combo-models/upload` | multipart/form-data | — | [L106](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-combo-model/src/main/java/com/centraldataplatform/twin/combomodel/controller/ComboModelController.java#L106) |
| POST | `/api/v1/combo-models/detail` | — | — | [L120](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-combo-model/src/main/java/com/centraldataplatform/twin/combomodel/controller/ComboModelController.java#L120) |
| POST | `/api/v1/combo-models/update` | — | — | [L132](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-combo-model/src/main/java/com/centraldataplatform/twin/combomodel/controller/ComboModelController.java#L132) |
| POST | `/api/v1/combo-models/delete` | — | — | [L144](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-combo-model/src/main/java/com/centraldataplatform/twin/combomodel/controller/ComboModelController.java#L144) |
| POST | `/api/v1/combo-models/batch-delete` | — | — | [L154](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-combo-model/src/main/java/com/centraldataplatform/twin/combomodel/controller/ComboModelController.java#L154) |
| POST | `/api/v1/combo-models/template/download` | — | — | [L166](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-combo-model/src/main/java/com/centraldataplatform/twin/combomodel/controller/ComboModelController.java#L166) |
| POST | `/api/v1/combo-models/export` | — | — | [L178](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-combo-model/src/main/java/com/centraldataplatform/twin/combomodel/controller/ComboModelController.java#L178) |
| POST | `/api/v1/combo-models/import` | application/json | — | [L190](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-combo-model/src/main/java/com/centraldataplatform/twin/combomodel/controller/ComboModelController.java#L190) |
| POST | `/api/v1/combo-models/import` | multipart/form-data | — | [L202](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-combo-model/src/main/java/com/centraldataplatform/twin/combomodel/controller/ComboModelController.java#L202) |
| POST | `/api/v1/combo-models/{id}/projects/query` | — | — | [L215](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-combo-model/src/main/java/com/centraldataplatform/twin/combomodel/controller/ComboModelController.java#L215) |
| POST | `/api/v1/combo-models/projects/bind` | — | — | [L229](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-combo-model/src/main/java/com/centraldataplatform/twin/combomodel/controller/ComboModelController.java#L229) |
| POST | `/api/v1/combo-models/projects/unbind` | — | — | [L242](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-combo-model/src/main/java/com/centraldataplatform/twin/combomodel/controller/ComboModelController.java#L242) |

</details>

<details>
<summary><code>EnvCompositionController</code> · 8 项</summary>

类级路径 `/api/v1/env-models/compositions`。[类级注解 L13](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-env-model/src/main/java/com/centraldataplatform/twin/envmodel/controller/EnvCompositionController.java#L13)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/env-models/compositions/query` | — | — | [L18](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-env-model/src/main/java/com/centraldataplatform/twin/envmodel/controller/EnvCompositionController.java#L18) |
| POST | `/api/v1/env-models/compositions/save` | multipart/form-data | — | [L22](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-env-model/src/main/java/com/centraldataplatform/twin/envmodel/controller/EnvCompositionController.java#L22) |
| POST | `/api/v1/env-models/compositions/resolve` | — | — | [L29](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-env-model/src/main/java/com/centraldataplatform/twin/envmodel/controller/EnvCompositionController.java#L29) |
| GET | `/api/v1/env-models/compositions/{id}/versions` | — | — | [L31](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-env-model/src/main/java/com/centraldataplatform/twin/envmodel/controller/EnvCompositionController.java#L31) |
| GET | `/api/v1/env-models/compositions/{id}/versions/{revision}/definition` | — | — | [L33](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-env-model/src/main/java/com/centraldataplatform/twin/envmodel/controller/EnvCompositionController.java#L33) |
| GET | `/api/v1/env-models/compositions/{id}/versions/{revision}` | — | — | [L35](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-env-model/src/main/java/com/centraldataplatform/twin/envmodel/controller/EnvCompositionController.java#L35) |
| GET | `/api/v1/env-models/compositions/{id}/versions/{revision}/preview.glb` | — | — | [L37](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-env-model/src/main/java/com/centraldataplatform/twin/envmodel/controller/EnvCompositionController.java#L37) |
| GET | `/api/v1/env-models/compositions/{id}/versions/{revision}/package` | — | — | [L43](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-env-model/src/main/java/com/centraldataplatform/twin/envmodel/controller/EnvCompositionController.java#L43) |

</details>

<details>
<summary><code>SkyboxController</code> · 6 项</summary>

类级路径 `/api/v1/skyboxes`。[类级注解 L29](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-skybox/src/main/java/com/centraldataplatform/twin/skybox/controller/SkyboxController.java#L29)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/skyboxes/query` | — | — | [L45](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-skybox/src/main/java/com/centraldataplatform/twin/skybox/controller/SkyboxController.java#L45) |
| POST | `/api/v1/skyboxes/detail` | application/json | — | [L54](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-skybox/src/main/java/com/centraldataplatform/twin/skybox/controller/SkyboxController.java#L54) |
| POST | `/api/v1/skyboxes/create` | multipart/form-data | — | [L59](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-skybox/src/main/java/com/centraldataplatform/twin/skybox/controller/SkyboxController.java#L59) |
| POST | `/api/v1/skyboxes/update-name` | application/json | — | [L92](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-skybox/src/main/java/com/centraldataplatform/twin/skybox/controller/SkyboxController.java#L92) |
| POST | `/api/v1/skyboxes/replace-file` | multipart/form-data | — | [L98](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-skybox/src/main/java/com/centraldataplatform/twin/skybox/controller/SkyboxController.java#L98) |
| POST | `/api/v1/skyboxes/delete` | application/json | — | [L140](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-skybox/src/main/java/com/centraldataplatform/twin/skybox/controller/SkyboxController.java#L140) |

</details>

<details>
<summary><code>FileController</code> · 4 项</summary>

类级路径 `/api/v1/files`。[类级注解 L44](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-file/src/main/java/com/centraldataplatform/twin/file/controller/FileController.java#L44)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/files/query` | — | — | [L63](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-file/src/main/java/com/centraldataplatform/twin/file/controller/FileController.java#L63) |
| POST | `/api/v1/files/upload` | multipart/form-data | — | [L75](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-file/src/main/java/com/centraldataplatform/twin/file/controller/FileController.java#L75) |
| POST | `/api/v1/files/download` | — | — | [L104](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-file/src/main/java/com/centraldataplatform/twin/file/controller/FileController.java#L104) |
| GET | `/api/v1/files/**` | — | — | [L119](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-file/src/main/java/com/centraldataplatform/twin/file/controller/FileController.java#L119) |

</details>

<details>
<summary><code>VideoController</code> · 7 项</summary>

类级路径 `/api/v1/videos`。[类级注解 L15](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-file/src/main/java/com/centraldataplatform/twin/file/video/VideoController.java#L15)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/videos/upload` | multipart/form-data | — | [L23](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-file/src/main/java/com/centraldataplatform/twin/file/video/VideoController.java#L23) |
| POST | `/api/v1/videos/query` | — | — | [L28](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-file/src/main/java/com/centraldataplatform/twin/file/video/VideoController.java#L28) |
| GET | `/api/v1/videos/{id}` | — | — | [L32](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-file/src/main/java/com/centraldataplatform/twin/file/video/VideoController.java#L32) |
| POST | `/api/v1/videos/update` | — | — | [L36](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-file/src/main/java/com/centraldataplatform/twin/file/video/VideoController.java#L36) |
| POST | `/api/v1/videos/delete` | — | — | [L40](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-file/src/main/java/com/centraldataplatform/twin/file/video/VideoController.java#L40) |
| GET | `/api/v1/videos/{id}/content` | — | — | [L44](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-file/src/main/java/com/centraldataplatform/twin/file/video/VideoController.java#L44) |
| HEAD | `/api/v1/videos/{id}/content` | — | — | [L44](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-file/src/main/java/com/centraldataplatform/twin/file/video/VideoController.java#L44) |

</details>

<details>
<summary><code>DeviceTypeController</code> · 8 项</summary>

类级路径 `/api/v1/device-types`。[类级注解 L35](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-model/src/main/java/com/centraldataplatform/twin/model/controller/DeviceTypeController.java#L35)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/device-types/query` | — | — | [L54](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-model/src/main/java/com/centraldataplatform/twin/model/controller/DeviceTypeController.java#L54) |
| POST | `/api/v1/device-types/list-enabled` | — | — | [L66](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-model/src/main/java/com/centraldataplatform/twin/model/controller/DeviceTypeController.java#L66) |
| POST | `/api/v1/device-types/create` | — | — | [L78](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-model/src/main/java/com/centraldataplatform/twin/model/controller/DeviceTypeController.java#L78) |
| POST | `/api/v1/device-types/update` | — | — | [L90](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-model/src/main/java/com/centraldataplatform/twin/model/controller/DeviceTypeController.java#L90) |
| POST | `/api/v1/device-types/delete` | — | — | [L102](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-model/src/main/java/com/centraldataplatform/twin/model/controller/DeviceTypeController.java#L102) |
| POST | `/api/v1/device-types/template/download` | — | — | [L114](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-model/src/main/java/com/centraldataplatform/twin/model/controller/DeviceTypeController.java#L114) |
| POST | `/api/v1/device-types/export` | — | — | [L125](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-model/src/main/java/com/centraldataplatform/twin/model/controller/DeviceTypeController.java#L125) |
| POST | `/api/v1/device-types/import` | — | — | [L137](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-model/src/main/java/com/centraldataplatform/twin/model/controller/DeviceTypeController.java#L137) |

</details>

<details>
<summary><code>ScreenController</code> · 15 项</summary>

类级路径 `/api/v1/screens`。[类级注解 L50](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/ScreenController.java#L50)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/screens/query` | — | — | [L101](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/ScreenController.java#L101) |
| POST | `/api/v1/screens/create` | — | — | [L114](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/ScreenController.java#L114) |
| POST | `/api/v1/screens/clone/preview` | — | — | [L124](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/ScreenController.java#L124) |
| POST | `/api/v1/screens/clone/execute` | — | — | [L133](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/ScreenController.java#L133) |
| POST | `/api/v1/screens/detail` | — | — | [L145](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/ScreenController.java#L145) |
| POST | `/api/v1/screens/update` | — | — | [L157](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/ScreenController.java#L157) |
| POST | `/api/v1/screens/delete` | — | — | [L169](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/ScreenController.java#L169) |
| POST | `/api/v1/screens/{id}/projects/query` | — | — | [L183](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/ScreenController.java#L183) |
| POST | `/api/v1/screens/projects/bind` | — | — | [L197](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/ScreenController.java#L197) |
| POST | `/api/v1/screens/projects/unbind` | — | — | [L210](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/ScreenController.java#L210) |
| POST | `/api/v1/screens/component-interface/proxy` | — | — | [L223](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/ScreenController.java#L223) |
| POST | `/api/v1/screens/video-wall/streams/open` | — | — | [L244](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/ScreenController.java#L244) |
| POST | `/api/v1/screens/video-wall/streams/{sessionId}/heartbeat` | — | — | [L257](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/ScreenController.java#L257) |
| POST | `/api/v1/screens/video-wall/streams/{sessionId}/release` | — | — | [L269](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/ScreenController.java#L269) |
| GET | `/api/v1/screens/video-wall/streams/{sessionId}/{fileName}` | — | — | [L283](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/ScreenController.java#L283) |

</details>

<details>
<summary><code>ScreenPublishController</code> · 4 项</summary>

类级路径 `/api/v1/screens`。[类级注解 L29](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/ScreenPublishController.java#L29)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/screens/{screenId}/publish` | — | — | [L46](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/ScreenPublishController.java#L46) |
| GET | `/api/v1/screens/{screenId}/versions` | — | — | [L59](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/ScreenPublishController.java#L59) |
| GET | `/api/v1/screens/{screenId}/published` | — | — | [L71](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/ScreenPublishController.java#L71) |
| GET | `/api/v1/screens/{screenId}/versions/{versionId}/json/download` | — | — | [L84](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/ScreenPublishController.java#L84) |

</details>

<details>
<summary><code>ProjectScreenPublishController</code> · 1 项</summary>

类级路径 `/api/v1/screens/project-publish`。[类级注解 L17](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/ProjectScreenPublishController.java#L17)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/screens/project-publish` | — | — | [L26](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/ProjectScreenPublishController.java#L26) |

</details>

<details>
<summary><code>ProjectScreenThemeController</code> · 2 项</summary>

类级路径 `/api/v1/screens/project-theme`。[类级注解 L19](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/ProjectScreenThemeController.java#L19)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/screens/project-theme/preview` | — | — | [L28](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/ProjectScreenThemeController.java#L28) |
| POST | `/api/v1/screens/project-theme/apply` | — | — | [L34](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/ProjectScreenThemeController.java#L34) |

</details>

<details>
<summary><code>BigscreenIconController</code> · 5 项</summary>

类级路径 `/api/v1/bigscreen-icons`。[类级注解 L27](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/BigscreenIconController.java#L27)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/bigscreen-icons/query` | — | — | [L43](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/BigscreenIconController.java#L43) |
| POST | `/api/v1/bigscreen-icons/options` | — | — | [L54](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/BigscreenIconController.java#L54) |
| POST | `/api/v1/bigscreen-icons/create` | — | — | [L66](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/BigscreenIconController.java#L66) |
| POST | `/api/v1/bigscreen-icons/update` | — | — | [L78](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/BigscreenIconController.java#L78) |
| POST | `/api/v1/bigscreen-icons/delete` | — | — | [L90](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-screen/src/main/java/com/centraldataplatform/twin/screen/controller/BigscreenIconController.java#L90) |

</details>

<details>
<summary><code>PublishController</code> · 3 项</summary>

类级路径 `/api/v1/publishes`。[类级注解 L24](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-publish/src/main/java/com/centraldataplatform/twin/publish/controller/PublishController.java#L24)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/publishes/query` | — | — | [L40](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-publish/src/main/java/com/centraldataplatform/twin/publish/controller/PublishController.java#L40) |
| POST | `/api/v1/publishes/create` | — | — | [L58](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-publish/src/main/java/com/centraldataplatform/twin/publish/controller/PublishController.java#L58) |
| POST | `/api/v1/publishes/detail` | — | — | [L70](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-publish/src/main/java/com/centraldataplatform/twin/publish/controller/PublishController.java#L70) |

</details>

<details>
<summary><code>DataSourceController</code> · 9 项</summary>

类级路径 `/api/v1/data-sources`。[类级注解 L32](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/datasource/controller/DataSourceController.java#L32)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/data-sources/query` | — | — | [L43](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/datasource/controller/DataSourceController.java#L43) |
| POST | `/api/v1/data-sources/create` | — | — | [L49](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/datasource/controller/DataSourceController.java#L49) |
| POST | `/api/v1/data-sources/detail` | — | — | [L54](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/datasource/controller/DataSourceController.java#L54) |
| POST | `/api/v1/data-sources/update` | — | — | [L59](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/datasource/controller/DataSourceController.java#L59) |
| POST | `/api/v1/data-sources/delete` | — | — | [L64](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/datasource/controller/DataSourceController.java#L64) |
| POST | `/api/v1/data-sources/test` | — | — | [L70](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/datasource/controller/DataSourceController.java#L70) |
| POST | `/api/v1/data-sources/test-records` | — | — | [L75](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/datasource/controller/DataSourceController.java#L75) |
| POST | `/api/v1/data-sources/fetch` | — | — | [L80](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/datasource/controller/DataSourceController.java#L80) |
| POST | `/api/v1/data-sources/infer-schema` | — | — | [L112](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/datasource/controller/DataSourceController.java#L112) |

</details>

<details>
<summary><code>DataSourceV2Controller</code> · 2 项</summary>

类级路径 `/api/v1/dataflow/data-sources`。[类级注解 L21](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/datasource/controller/DataSourceV2Controller.java#L21)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/dataflow/data-sources/{id}/infer-schema` | — | — | [L33](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/datasource/controller/DataSourceV2Controller.java#L33) |
| GET | `/api/v1/dataflow/data-sources/{id}/test-records` | — | — | [L41](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/datasource/controller/DataSourceV2Controller.java#L41) |

</details>

<details>
<summary><code>DatasetController</code> · 6 项</summary>

类级路径 `/api/v1/datasets`。[类级注解 L25](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/dataset/controller/DatasetController.java#L25)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/datasets/query` | — | — | [L34](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/dataset/controller/DatasetController.java#L34) |
| POST | `/api/v1/datasets/detail` | — | — | [L40](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/dataset/controller/DatasetController.java#L40) |
| POST | `/api/v1/datasets/snapshot` | — | — | [L45](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/dataset/controller/DatasetController.java#L45) |
| POST | `/api/v1/datasets/snapshots` | — | — | [L50](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/dataset/controller/DatasetController.java#L50) |
| POST | `/api/v1/datasets/fields` | — | — | [L55](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/dataset/controller/DatasetController.java#L55) |
| POST | `/api/v1/datasets/rows` | — | — | [L60](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/dataset/controller/DatasetController.java#L60) |

</details>

<details>
<summary><code>DatasetV2Controller</code> · 3 项</summary>

类级路径 `/api/v1/dataflow/datasets`。[类级注解 L24](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/dataset/controller/DatasetV2Controller.java#L24)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| GET | `/api/v1/dataflow/datasets/{id}/snapshots` | — | — | [L36](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/dataset/controller/DatasetV2Controller.java#L36) |
| GET | `/api/v1/dataflow/datasets/{id}/fields` | — | — | [L44](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/dataset/controller/DatasetV2Controller.java#L44) |
| POST | `/api/v1/dataflow/datasets/{id}/rows` | — | — | [L52](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/dataset/controller/DatasetV2Controller.java#L52) |

</details>

<details>
<summary><code>DataFlowController</code> · 10 项</summary>

类级路径 `/api/v1/data-flows`。[类级注解 L30](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flow/controller/DataFlowController.java#L30)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/data-flows/query` | — | — | [L48](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flow/controller/DataFlowController.java#L48) |
| POST | `/api/v1/data-flows/save` | — | — | [L54](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flow/controller/DataFlowController.java#L54) |
| POST | `/api/v1/data-flows/detail` | — | — | [L59](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flow/controller/DataFlowController.java#L59) |
| POST | `/api/v1/data-flows/delete` | — | — | [L64](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flow/controller/DataFlowController.java#L64) |
| POST | `/api/v1/data-flows/validate` | — | — | [L70](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flow/controller/DataFlowController.java#L70) |
| POST | `/api/v1/data-flows/{id}/transfer/export` | — | — | [L75](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flow/controller/DataFlowController.java#L75) |
| POST | `/api/v1/data-flows/transfer/import` | — | — | [L80](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flow/controller/DataFlowController.java#L80) |
| POST | `/api/v1/data-flows/enable` | — | — | [L85](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flow/controller/DataFlowController.java#L85) |
| POST | `/api/v1/data-flows/disable` | — | — | [L100](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flow/controller/DataFlowController.java#L100) |
| POST | `/api/v1/data-flows/schedule` | — | — | [L106](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flow/controller/DataFlowController.java#L106) |

</details>

<details>
<summary><code>DataFlowV2Controller</code> · 6 项</summary>

类级路径 `/api/v1/dataflow`。[类级注解 L24](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flow/controller/DataFlowV2Controller.java#L24)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/dataflow/schedules/{flowId}/enable` | — | — | [L42](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flow/controller/DataFlowV2Controller.java#L42) |
| POST | `/api/v1/dataflow/schedules/{flowId}/disable` | — | — | [L61](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flow/controller/DataFlowV2Controller.java#L61) |
| GET | `/api/v1/dataflow/schedules/{flowId}` | — | — | [L70](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flow/controller/DataFlowV2Controller.java#L70) |
| POST | `/api/v1/dataflow/flows/validate` | — | — | [L78](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flow/controller/DataFlowV2Controller.java#L78) |
| POST | `/api/v1/dataflow/flows/{flowId}/delete` | — | — | [L86](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flow/controller/DataFlowV2Controller.java#L86) |
| POST | `/api/v1/dataflow/flows/{flowId}/runtime/stop` | — | — | [L95](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flow/controller/DataFlowV2Controller.java#L95) |

</details>

<details>
<summary><code>DataFlowPublishController</code> · 7 项</summary>

类级路径 `/api/v1/dataflow`。[类级注解 L24](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flow/controller/DataFlowPublishController.java#L24)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/dataflow/flows/{flowId}/publish` | — | — | [L36](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flow/controller/DataFlowPublishController.java#L36) |
| GET | `/api/v1/dataflow/flows/{flowId}/versions` | — | — | [L45](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flow/controller/DataFlowPublishController.java#L45) |
| GET | `/api/v1/dataflow/flows/{flowId}/published` | — | — | [L53](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flow/controller/DataFlowPublishController.java#L53) |
| GET | `/api/v1/dataflow/flow-versions/{versionId}` | — | — | [L61](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flow/controller/DataFlowPublishController.java#L61) |
| POST | `/api/v1/dataflow/flow-versions/{versionId}/rollback` | — | — | [L69](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flow/controller/DataFlowPublishController.java#L69) |
| POST | `/api/v1/dataflow/flow-versions/{versionId}/copy-to-draft` | — | — | [L77](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flow/controller/DataFlowPublishController.java#L77) |
| POST | `/api/v1/dataflow/flow-versions/compare` | — | — | [L85](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flow/controller/DataFlowPublishController.java#L85) |

</details>

<details>
<summary><code>FlowApiPublishController</code> · 5 项</summary>

类级路径 `/api/v1/dataflow`。[类级注解 L27](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flowapi/controller/FlowApiPublishController.java#L27)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| GET | `/api/v1/dataflow/flows/{flowId}/api-publish` | — | — | [L39](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flowapi/controller/FlowApiPublishController.java#L39) |
| POST | `/api/v1/dataflow/flows/{flowId}/api-publish` | — | — | [L47](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flowapi/controller/FlowApiPublishController.java#L47) |
| POST | `/api/v1/dataflow/flows/{flowId}/api-publish/disable` | — | — | [L56](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flowapi/controller/FlowApiPublishController.java#L56) |
| POST | `/api/v1/dataflow/flows/{flowId}/api-publish/reset-key` | — | — | [L64](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flowapi/controller/FlowApiPublishController.java#L64) |
| POST | `/api/v1/dataflow/open/apis/{apiCode}/invoke` | — | — | [L72](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/flowapi/controller/FlowApiPublishController.java#L72) |

</details>

<details>
<summary><code>DataFlowRunController</code> · 2 项</summary>

类级路径 `/api/v1/data-flows`。[类级注解 L17](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/run/controller/DataFlowRunController.java#L17)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/data-flows/run` | — | — | [L26](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/run/controller/DataFlowRunController.java#L26) |
| POST | `/api/v1/data-flows/rerun` | — | — | [L36](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/run/controller/DataFlowRunController.java#L36) |

</details>

<details>
<summary><code>DataFlowRunV2Controller</code> · 2 项</summary>

类级路径 `/api/v1/dataflow`。[类级注解 L19](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/run/controller/DataFlowRunV2Controller.java#L19)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/dataflow/runs` | — | — | [L31](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/run/controller/DataFlowRunV2Controller.java#L31) |
| POST | `/api/v1/dataflow/runs/{runId}/rerun` | — | — | [L44](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/run/controller/DataFlowRunV2Controller.java#L44) |

</details>

<details>
<summary><code>DataJobLogController</code> · 2 项</summary>

类级路径 `/api/v1/data-job-logs`。[类级注解 L19](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/run/controller/DataJobLogController.java#L19)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/data-job-logs/query` | — | — | [L28](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/run/controller/DataJobLogController.java#L28) |
| POST | `/api/v1/data-job-logs/detail` | — | — | [L34](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/run/controller/DataJobLogController.java#L34) |

</details>

<details>
<summary><code>DataFlowAlertController</code> · 6 项</summary>

类级路径 `/api/v1/dataflow/alerts`。[类级注解 L29](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/alert/controller/DataFlowAlertController.java#L29)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/dataflow/alerts/rules/save` | — | — | [L41](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/alert/controller/DataFlowAlertController.java#L41) |
| GET | `/api/v1/dataflow/alerts/rules` | — | — | [L49](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/alert/controller/DataFlowAlertController.java#L49) |
| GET | `/api/v1/dataflow/alerts/flows/{flowId}/rules` | — | — | [L57](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/alert/controller/DataFlowAlertController.java#L57) |
| POST | `/api/v1/dataflow/alerts/records/query` | — | — | [L65](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/alert/controller/DataFlowAlertController.java#L65) |
| POST | `/api/v1/dataflow/alerts/records/resolve` | — | — | [L73](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/alert/controller/DataFlowAlertController.java#L73) |
| POST | `/api/v1/dataflow/alerts/records/resolve-all` | — | — | [L82](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/alert/controller/DataFlowAlertController.java#L82) |

</details>

<details>
<summary><code>MqttLatestController</code> · 4 项</summary>

类级路径 `/api/v1/dataflow/mqtt-storage`。[类级注解 L14](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/mqttlatest/MqttLatestController.java#L14)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/dataflow/mqtt-storage/query` | — | — | [L22](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/mqttlatest/MqttLatestController.java#L22) |
| POST | `/api/v1/dataflow/mqtt-storage/detail` | — | — | [L28](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/mqttlatest/MqttLatestController.java#L28) |
| POST | `/api/v1/dataflow/mqtt-storage/detail/by-device` | — | — | [L34](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/mqttlatest/MqttLatestController.java#L34) |
| GET | `/api/v1/dataflow/mqtt-storage/status` | — | — | [L40](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/mqttlatest/MqttLatestController.java#L40) |

</details>

<details>
<summary><code>MqttSubscribeTestController</code> · 1 项</summary>

类级路径 `/api/v1/dataflow/mqtt-subscriptions`。[类级注解 L18](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/run/controller/MqttSubscribeTestController.java#L18)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/dataflow/mqtt-subscriptions/test` | — | — | [L33](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/run/controller/MqttSubscribeTestController.java#L33) |

</details>

<details>
<summary><code>SocketReceiveTestController</code> · 1 项</summary>

类级路径 `/api/v1/dataflow/socket-receivers`。[类级注解 L18](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/run/controller/SocketReceiveTestController.java#L18)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/dataflow/socket-receivers/test` | — | — | [L33](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/run/controller/SocketReceiveTestController.java#L33) |

</details>

<details>
<summary><code>VisualAppController</code> · 8 项</summary>

类级路径 `/api/v1/visual-apps`。[类级注解 L21](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/visual/controller/VisualAppController.java#L21)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/visual-apps/query` | — | — | [L30](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/visual/controller/VisualAppController.java#L30) |
| POST | `/api/v1/visual-apps/create` | — | — | [L36](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/visual/controller/VisualAppController.java#L36) |
| POST | `/api/v1/visual-apps/update` | — | — | [L41](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/visual/controller/VisualAppController.java#L41) |
| POST | `/api/v1/visual-apps/detail` | — | — | [L46](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/visual/controller/VisualAppController.java#L46) |
| POST | `/api/v1/visual-apps/delete` | — | — | [L51](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/visual/controller/VisualAppController.java#L51) |
| POST | `/api/v1/visual-apps/preview` | — | — | [L57](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/visual/controller/VisualAppController.java#L57) |
| POST | `/api/v1/visual-apps/publish` | — | — | [L62](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/visual/controller/VisualAppController.java#L62) |
| POST | `/api/v1/visual-apps/published` | — | — | [L67](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/visual/controller/VisualAppController.java#L67) |

</details>

<details>
<summary><code>VisualAppV2Controller</code> · 2 项</summary>

类级路径 `/api/v1/dataflow/visual-apps`。[类级注解 L19](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/visual/controller/VisualAppV2Controller.java#L19)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/dataflow/visual-apps/{id}/publish` | — | — | [L31](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/visual/controller/VisualAppV2Controller.java#L31) |
| GET | `/api/v1/dataflow/visual-apps/{id}/published` | — | — | [L39](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-dataflow/src/main/java/com/centraldataplatform/twin/dataflow/visual/controller/VisualAppV2Controller.java#L39) |

</details>

<details>
<summary><code>HistoryController</code> · 21 项</summary>

类级路径 `/api/v1/twin-history`。[类级注解 L25](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-history/src/main/java/com/centraldataplatform/twin/history/controller/HistoryController.java#L25)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/twin-history/capabilities` | application/json | application/json | [L39](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-history/src/main/java/com/centraldataplatform/twin/history/controller/HistoryController.java#L39) |
| POST | `/api/v1/twin-history/publications/query` | application/json | application/json | [L39](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-history/src/main/java/com/centraldataplatform/twin/history/controller/HistoryController.java#L39) |
| POST | `/api/v1/twin-history/projectors/query` | application/json | application/json | [L39](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-history/src/main/java/com/centraldataplatform/twin/history/controller/HistoryController.java#L39) |
| POST | `/api/v1/twin-history/sources/query` | application/json | application/json | [L39](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-history/src/main/java/com/centraldataplatform/twin/history/controller/HistoryController.java#L39) |
| POST | `/api/v1/twin-history/sources/import-candidates` | application/json | application/json | [L39](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-history/src/main/java/com/centraldataplatform/twin/history/controller/HistoryController.java#L39) |
| POST | `/api/v1/twin-history/sources/import` | application/json | application/json | [L39](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-history/src/main/java/com/centraldataplatform/twin/history/controller/HistoryController.java#L39) |
| POST | `/api/v1/twin-history/sources/detail` | application/json | application/json | [L39](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-history/src/main/java/com/centraldataplatform/twin/history/controller/HistoryController.java#L39) |
| POST | `/api/v1/twin-history/sources/draft/save` | application/json | application/json | [L39](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-history/src/main/java/com/centraldataplatform/twin/history/controller/HistoryController.java#L39) |
| POST | `/api/v1/twin-history/sources/credential/update` | application/json | application/json | [L39](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-history/src/main/java/com/centraldataplatform/twin/history/controller/HistoryController.java#L39) |
| POST | `/api/v1/twin-history/sources/probe` | application/json | application/json | [L39](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-history/src/main/java/com/centraldataplatform/twin/history/controller/HistoryController.java#L39) |
| POST | `/api/v1/twin-history/sources/usage` | application/json | application/json | [L39](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-history/src/main/java/com/centraldataplatform/twin/history/controller/HistoryController.java#L39) |
| POST | `/api/v1/twin-history/sources/retire` | application/json | application/json | [L39](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-history/src/main/java/com/centraldataplatform/twin/history/controller/HistoryController.java#L39) |
| POST | `/api/v1/twin-history/capture/config/query` | application/json | application/json | [L39](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-history/src/main/java/com/centraldataplatform/twin/history/controller/HistoryController.java#L39) |
| POST | `/api/v1/twin-history/capture/config/validate` | application/json | application/json | [L39](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-history/src/main/java/com/centraldataplatform/twin/history/controller/HistoryController.java#L39) |
| POST | `/api/v1/twin-history/providers/activate` | application/json | application/json | [L39](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-history/src/main/java/com/centraldataplatform/twin/history/controller/HistoryController.java#L39) |
| POST | `/api/v1/twin-history/capture/policy/apply` | application/json | application/json | [L39](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-history/src/main/java/com/centraldataplatform/twin/history/controller/HistoryController.java#L39) |
| POST | `/api/v1/twin-history/capture/pause` | application/json | application/json | [L39](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-history/src/main/java/com/centraldataplatform/twin/history/controller/HistoryController.java#L39) |
| POST | `/api/v1/twin-history/capture/resume` | application/json | application/json | [L39](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-history/src/main/java/com/centraldataplatform/twin/history/controller/HistoryController.java#L39) |
| POST | `/api/v1/twin-history/capture/status` | application/json | application/json | [L39](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-history/src/main/java/com/centraldataplatform/twin/history/controller/HistoryController.java#L39) |
| POST | `/api/v1/twin-history/capture/tasks/detail` | application/json | application/json | [L39](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-history/src/main/java/com/centraldataplatform/twin/history/controller/HistoryController.java#L39) |
| POST | `/api/v1/twin-history/capture/tasks/cancel` | application/json | application/json | [L39](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-history/src/main/java/com/centraldataplatform/twin/history/controller/HistoryController.java#L39) |

</details>

<details>
<summary><code>HistoryReadController</code> · 9 项</summary>

类级路径 `/api/v1/twin-history`。[类级注解 L21](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-history/src/main/java/com/centraldataplatform/twin/history/controller/HistoryReadController.java#L21)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/twin-history/read/capabilities` | application/json | application/json | [L31](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-history/src/main/java/com/centraldataplatform/twin/history/controller/HistoryReadController.java#L31) |
| POST | `/api/v1/twin-history/coverage` | application/json | application/json | [L31](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-history/src/main/java/com/centraldataplatform/twin/history/controller/HistoryReadController.java#L31) |
| POST | `/api/v1/twin-history/sessions/open` | application/json | application/json | [L31](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-history/src/main/java/com/centraldataplatform/twin/history/controller/HistoryReadController.java#L31) |
| POST | `/api/v1/twin-history/state/at` | application/json | application/json | [L31](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-history/src/main/java/com/centraldataplatform/twin/history/controller/HistoryReadController.java#L31) |
| POST | `/api/v1/twin-history/state/chunk` | application/json | application/json | [L31](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-history/src/main/java/com/centraldataplatform/twin/history/controller/HistoryReadController.java#L31) |
| POST | `/api/v1/twin-history/state/cancel` | application/json | application/json | [L31](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-history/src/main/java/com/centraldataplatform/twin/history/controller/HistoryReadController.java#L31) |
| POST | `/api/v1/twin-history/changes/query` | application/json | application/json | [L31](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-history/src/main/java/com/centraldataplatform/twin/history/controller/HistoryReadController.java#L31) |
| POST | `/api/v1/twin-history/events/query` | application/json | application/json | [L31](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-history/src/main/java/com/centraldataplatform/twin/history/controller/HistoryReadController.java#L31) |
| POST | `/api/v1/twin-history/sessions/close` | application/json | application/json | [L31](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-history/src/main/java/com/centraldataplatform/twin/history/controller/HistoryReadController.java#L31) |

</details>

<details>
<summary><code>AuthController</code> · 4 项</summary>

类级路径 `/api/v1/auth`。[类级注解 L19](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/auth/AuthController.java#L19)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/auth/login` | — | — | [L35](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/auth/AuthController.java#L35) |
| POST | `/api/v1/auth/logout` | — | — | [L46](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/auth/AuthController.java#L46) |
| POST | `/api/v1/auth/current-user` | — | — | [L58](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/auth/AuthController.java#L58) |
| POST | `/api/v1/auth/permissions` | — | — | [L69](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/auth/AuthController.java#L69) |

</details>

<details>
<summary><code>SystemBrandConfigController</code> · 3 项</summary>

类级路径 `/api/v1/system/brand-config`。[类级注解 L23](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/brandconfig/controller/SystemBrandConfigController.java#L23)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| GET | `/api/v1/system/brand-config` | — | — | [L44](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/brandconfig/controller/SystemBrandConfigController.java#L44) |
| POST | `/api/v1/system/brand-config/save` | — | — | [L57](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/brandconfig/controller/SystemBrandConfigController.java#L57) |
| POST | `/api/v1/system/brand-config/reset` | — | — | [L69](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/brandconfig/controller/SystemBrandConfigController.java#L69) |

</details>

<details>
<summary><code>MenuIconConfigController</code> · 5 项</summary>

类级路径 `/api/v1/system/menu-configs`。[类级注解 L23](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/menuconfig/controller/MenuIconConfigController.java#L23)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| POST | `/api/v1/system/menu-configs/list` | — | — | [L38](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/menuconfig/controller/MenuIconConfigController.java#L38) |
| POST | `/api/v1/system/menu-configs/save` | — | — | [L50](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/menuconfig/controller/MenuIconConfigController.java#L50) |
| POST | `/api/v1/system/menu-configs/reset` | — | — | [L62](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/menuconfig/controller/MenuIconConfigController.java#L62) |
| POST | `/api/v1/system/menu-configs/reset-name` | — | — | [L75](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/menuconfig/controller/MenuIconConfigController.java#L75) |
| POST | `/api/v1/system/menu-configs/reset-icon` | — | — | [L88](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/menuconfig/controller/MenuIconConfigController.java#L88) |

</details>

<details>
<summary><code>I18nController</code> · 9 项</summary>

类级路径 `/api/v1/system/i18n`。[类级注解 L10](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/i18n/controller/I18nController.java#L10)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| GET | `/api/v1/system/i18n/languages` | — | — | [L17](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/i18n/controller/I18nController.java#L17) |
| POST | `/api/v1/system/i18n/languages/save` | — | — | [L18](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/i18n/controller/I18nController.java#L18) |
| POST | `/api/v1/system/i18n/messages/query` | — | — | [L19](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/i18n/controller/I18nController.java#L19) |
| POST | `/api/v1/system/i18n/messages/save` | — | — | [L20](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/i18n/controller/I18nController.java#L20) |
| POST | `/api/v1/system/i18n/bundle` | — | — | [L21](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/i18n/controller/I18nController.java#L21) |
| POST | `/api/v1/system/i18n/references` | — | — | [L22](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/i18n/controller/I18nController.java#L22) |
| POST | `/api/v1/system/i18n/messages/delete` | — | — | [L23](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/i18n/controller/I18nController.java#L23) |
| POST | `/api/v1/system/i18n/messages/batch-save` | — | — | [L24](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/i18n/controller/I18nController.java#L24) |
| POST | `/api/v1/system/i18n/messages/import-missing` | — | — | [L25](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/i18n/controller/I18nController.java#L25) |

</details>

<details>
<summary><code>SystemNginxController</code> · 4 项</summary>

类级路径 `/api/v1/system/nginx`。[类级注解 L26](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/nginx/controller/SystemNginxController.java#L26)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| GET | `/api/v1/system/nginx/config` | — | — | [L46](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/nginx/controller/SystemNginxController.java#L46) |
| POST | `/api/v1/system/nginx/config/save` | — | — | [L56](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/nginx/controller/SystemNginxController.java#L56) |
| GET | `/api/v1/system/nginx/status` | — | — | [L66](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/nginx/controller/SystemNginxController.java#L66) |
| POST | `/api/v1/system/nginx/reload` | — | — | [L76](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/nginx/controller/SystemNginxController.java#L76) |

</details>

<details>
<summary><code>OperationLogController</code> · 5 项</summary>

类级路径 `/api/v1/system/operation-logs`。[类级注解 L28](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/operationlog/controller/OperationLogController.java#L28)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| GET | `/api/v1/system/operation-logs/config` | — | — | [L50](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/operationlog/controller/OperationLogController.java#L50) |
| POST | `/api/v1/system/operation-logs/config/save` | — | — | [L59](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/operationlog/controller/OperationLogController.java#L59) |
| POST | `/api/v1/system/operation-logs/cleanup/run` | — | — | [L68](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/operationlog/controller/OperationLogController.java#L68) |
| POST | `/api/v1/system/operation-logs/query` | — | — | [L77](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/operationlog/controller/OperationLogController.java#L77) |
| POST | `/api/v1/system/operation-logs/detail` | — | — | [L86](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/operationlog/controller/OperationLogController.java#L86) |

</details>

<details>
<summary><code>RunLogCleanupController</code> · 7 项</summary>

类级路径 `/api/v1/system/operation-logs/dataflow-cleanup`。[类级注解 L12](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/operationlog/controller/RunLogCleanupController.java#L12)

| HTTP | 完整路径 | consumes | produces | 方法注解 |
|---|---|---|---|---|
| GET | `/api/v1/system/operation-logs/dataflow-cleanup` | — | — | [L18](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/operationlog/controller/RunLogCleanupController.java#L18) |
| POST | `/api/v1/system/operation-logs/dataflow-cleanup/storage-recovery` | — | — | [L21](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/operationlog/controller/RunLogCleanupController.java#L21) |
| POST | `/api/v1/system/operation-logs/dataflow-cleanup/config` | — | — | [L28](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/operationlog/controller/RunLogCleanupController.java#L28) |
| POST | `/api/v1/system/operation-logs/dataflow-cleanup/tasks` | — | — | [L33](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/operationlog/controller/RunLogCleanupController.java#L33) |
| GET | `/api/v1/system/operation-logs/dataflow-cleanup/tasks/{id}` | — | — | [L36](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/operationlog/controller/RunLogCleanupController.java#L36) |
| POST | `/api/v1/system/operation-logs/dataflow-cleanup/tasks/{id}/stop` | — | — | [L39](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/operationlog/controller/RunLogCleanupController.java#L39) |
| POST | `/api/v1/system/operation-logs/dataflow-cleanup/tasks/{id}/resume` | — | — | [L42](../../.claude/parity-refs-20261118-Zeln5c/central/backend/twin-module-system/src/main/java/com/centraldataplatform/twin/system/operationlog/controller/RunLogCleanupController.java#L42) |

</details>

### 已有运行证据

各行按单份回执的入口和范围引用。不同轮次的请求、业务断言、浏览器操作和原生窗口检查不相加。

| 范围与入口 | 已观察到的行为 | 待验或待实现的边界 | 记录 |
|---|---|---|---|
| 正式 Gin + MySQL 综合轮 | `httptest.NewRecorder` 调正式 Gin、MySQL 8.4 及 Node 校验器，431 次请求和 107 项断言通过。覆盖项目/资产跨页检索、不可变版本与文件修订、手工流程、整屏和组件换肤。12 屏/32 MiB 上限、第二次写失败的回滚、锁内复核及已发布 v1 的原文均有读回。 | 视频与可编辑组合、跨项目依赖与迁入；项目整批发布。 | [综合回执](../../.claude/parity-integration-20261118/handlers-c972dca0a7bc.json) · [事务明细](../../.claude/parity-integration-20261118/results.md#L31) |
| 旧 8080 回环 HTTP；数据库升级另测 | 正式会话的 61 次 HTTP 请求覆盖来源登记、手工结果集和两版大屏快照及权限。迁移专项在九组隔离库核对 001–008 与旧版升级、拒绝异常状态。 | 新路由按各自回执判断。单屏正式成员直链的浏览器画布须单验。 | [HTTP](../../.claude/parity-integration-20261118/http-69d80f0e.json) · [迁移](../../.claude/parity-integration-20261118/migration-cb457edff3.json) |
| 成功输出目录专项与真实会话浏览器 | 276 次正式处理器请求、20 项断言。101 次运行轮转到 100 条轨迹后，旧名仍命中，129 行旧结果可读。20 项中有一项核对独立 Chromium 的 16 项交互：正式 Web 经回环 Gin 用实际观察员会话验证分页、来源详情、空结果与 375px 布局。 | 按旧 runId 携原参数重跑、定时或流式运行、外部物化。 | [处理器](../../.claude/parity-integration-20261118/output-catalog-20874095344b/handlers.json) · [浏览器](../../.claude/parity-integration-20261118/output-catalog-20874095344b/browser.json) |
| 受管 HTTPS 试读 | 隔离正式 API、MySQL 和本机合成 HTTPS 上游，116 次 API 请求、40 项检查。实际 TLS 请求验证响应推断、超时/重定向失败、在途改修订/撤权防止保存陈旧结果，以及最近十次记录。 | 生产授权端点、MQTT/Socket 限时测试、图内在线取数和持续观测。 | [试读回执](../../.claude/http-source-check-20261119-zLSGW5/api-receipt.json) |
| 固定版独立页与换肤界面 | 发布中心有固定版本直链。独立页的标题、颜色、无效/无权链接有合成会话与 Fetch 夹具；61 次 HTTP 回执另证两版真实快照。换肤的浏览器夹具记录七项交互，覆盖清除组件覆盖后恢复继承、冲突后重预览、只读/归档、超限与窄屏。 | 同版正式成员登录后分别打开 v1/v2；核对跨屏冻结及多种实际组件的继承/覆盖外观。 | [独立页](../../platform/web/src/PublishedDashboard.tsx) · [固定版夹具](../../.claude/parity-web-recheck-20261119/release-checks.mjs) · [换肤界面回执](../../.claude/dashboard-theme-workcheck/ui-results.json) |
| 桌面视角与导出 Viewer | 编辑队列、落盘重开、Viewer v9 目录/ZIP 与历史 r1/r2 均有核验。另一次隔离浏览器回执中，独立页及跨源 iframe 各通过 16 项相机检查，含实际移动清空书签、重选、巡检接管、切场和历史版本。 | 正式大屏宿主下拉、可重开的 SOURCE 与同批 DIST。 | [Viewer 相机回执](../../.claude/viewer-region-camera-J0URn6/after-result.json) · [编辑与导出核验](../../.claude/parity-region-validated-WA4MgF/verify.mjs) · [实际 Viewer ZIP](../../.claude/parity-viewer-recheck-20261118/run-GkJY4V/viewer.zip) · [双版本历史 ZIP](../../.claude/parity-viewer-recheck-20261118/run-GkJY4V/history-full.zip) |
| Windows 原生全屏；隔离 Chromium 树剪贴 | 全屏四组分别记录默认 66、权限拒绝 66、组字 6、延迟授权 11 项，以实际 HWND 边界和窗口状态取证。树剪贴在浏览器夹具验证右键、Ctrl/Meta+C/V、重做、Delete 解散、输入保护与选区。 | 在正式宿主核对外层 KPI 全屏。树操作另用原生桌面复验锁定项、整树撤销和资源库定位。 | [原生全屏](../../.claude/desktop-fullscreen-fCobCV/acceptance.json) · [树剪贴](../../.claude/scene-tree-clipboard-20261118/browser-check.log) |

<a id="priority"></a>

## 优先修复与回归

优先级依据是用户可能公开的文件、被覆盖的编辑以及可能读错的设备或发布版本。下列后果按源码路径推演，验收场景供隔离项目复现。

| 优先级与操作 | 现状及用户影响 | 具体修复 | 可观察的复验 | 索引定位 |
|---|---|---|---|---|
| 高 · 发布带 CAD 的场景 | 桌面 Viewer 导出先从原场景收集依赖，再校验被引用的 DXF 并复制。含图纸的包可能将厂区底图一并交付，缺图也可能阻断本来只需要三维模型的交付。 | 在内存中先生成发布用场景副本，移除 CAD 实体及其专属关联，再从副本遍历依赖。保留本地编辑场景及原图。对未来 SOURCE/DIST 各自使用明确的收录策略。 | 用同一场景分别在图纸完好、原图缺失时导出。解包核对场景、资源清单和实际文件三处均无 CAD，其他模型可加载，本地保存文件摘要相同。 | [桌面 L74](#d74) · [桌面 L81](#d81) |
| 高 · 发布或恢复跨中台的同名资源 | 本地已有受管复制与摘要复核。远端工程绑定、分片任务、上线指针尚缺。只按名称重绑会让另一项目的模型进入场景，分开准备两包会让源工程与线上画面展示不同修订。 | 用目标来源、项目、资产 ID、包内路径和内容摘要锁定一份多场景清单。上传完成时由服务端复核该清单；全部工件就绪后一次切换生效版本，任务 ID 可查询或幂等重试。 | 准备两个同名异内容的模型，上传中替换一个被引用文件。检查冲突项、两个包的摘要及原生效版本，再按原任务读回取消或提交的终态。 | [桌面 L51](#d51) · [桌面 L72](#d72) · [孪生发布](#cDigitalTwinController) |
| 高 · 替换已调参的模型 | 桌面换模型会重置动画选择，兼容参数沿用。不兼容值先留在实例中，显示时采用默认值，用户点“清理”才移除。相同资源的多个实例可能因各自参数不同而产生不同画面。 | 对每个受影响实例分别列出保留值、回退值、将清理的键和动画变化。批量替换前复核当前场景修订，将兼容参数和隔离项作为一次可撤销操作提交。 | 两个实例分别显式设 0 和非零值，加入改类型、删键和新默认值。替换、清理、撤销并重开，逐项比较实例 ID、参数、动画、绑定与源资源摘要。 | [桌面 L57](#d57) · [桌面 L123](#d123) |
| 高 · 项目整批发布与组件换肤 | 单屏发布已有固定版本，逐屏调用遇错可能只发布一部分。批量换肤已按整屏/组件范围预检、统计、应用，并保护已发版本。 | 项目发布应锁定归属及草稿修订，同事务保存所有发布版本和批次记录。换肤保留当前事务，补实际组件外观的比较。 | 三屏中留一份无效草稿，整批失败时版本数均应保持原值。对混合继承、显式覆盖及自定义色的组件，核对预览计数、实际主题和旧发布版。 | [整批发布](#cProjectScreenPublishController) · [批量换肤](#cProjectScreenThemeController) |
| 高 · 整理文件夹、迁入项目与删除资源 | 桌面树已区分解散和递归删除，并支持整树复制。中台可逆归档尚不能预览完整迁入差异、覆盖范围及删除残留。误把归档或恢复入口当作完整迁移，会让用户无法判断哪些文件会被替换。 | 保留解散为默认操作。中台迁入与删除先生成含归属、共享引用、摘要、目标修订的预览，确认后事务提交。后台操作留可查的 ID，残留清理允许按同一任务重试。 | 在源树中混入空目录、重叠父子选区和锁定项，检查整树复制、解散和单步撤销。迁入预览后修改目标，旧预览须报冲突，取消后两项目均可打开。 | [桌面 L96](#d96) · [迁入预览](#cProjectTransferArchivePreviewController) · [删除维护](#cProjectDeleteMaintenanceController) |
| 高 · 使用遥测、样例或历史回放判断现场状态 | 来源登记、浏览器样例推断与 Kafka 接收都有代码，消息当前标为 `unverified`。若画布把到达时间或手工样例解释为设备观测，断流设备可能看起来仍在运动。 | 分别显示数据来源、验证状态、设备观测时间和接收时间。缺观测时返回空值，动作提示按过期或故障状态撤除。受管探测与历史读取独立记录来源、修订和结果。 | 用有设备时间、仅有接收时间、乱序、断流及手工样例五组数据，对照最新值、历史分块与画布。无观测处应呈现空档，静态输入仍可追溯至其版本。 | [桌面 L121](#d121) · [最新消息](#cMqttLatestController) · [历史读取](#cHistoryReadController) |
| 中 · 根据 DXF 方向布置设备 | 本地将图纸正 Y 映射到场景负 Z，固定参考映射到正 Z。用户按另一约定核对方位会看到镜像效果；整体翻转旧图又会使已摆放的设备错位。 | 把参考方向与单位显示在导入预览，作为版本化导入选项保存。旧项目沿用已有变换，用户可对照方位标记决定是否迁移。 | 导入带指北针、已知距离、镜像 INSERT 的图纸，测量两基准点。重开并比较旧项目已放设备与底图的相对位置。 | [桌面 L92](#d92) |
| 中 · 搜索跨页项目和审计记录 | 项目检索已在服务端执行。审计页清楚标明关键词只筛当前页，用户仍需翻页才能找到较早的操作。 | 保留项目权限过滤先于分页。需全局查审计时，让后端在授权范围内按条件和稳定游标查询，并在界面标明搜索范围。 | 把有权同名项目和一条已知审计事件各放到第二页，在首页检索。再换低权限账号，验证返回的命中数量与字段。 | [项目页](#r27) · [审计页](#r188) |

<a id="checks"></a>

## 漏项检查与复核方法

按“固定树内文件路径 + 源码行”双向比较。一个列表行、路由对象或类即使有多个操作，也只占一个主表位置。

| 对象 | 固定源码 | 索引 | 缺失 | 多出 | 重复 |
|---|---:|---:|---:|---:|---:|
| 桌面列表行 | 84 | 84 | 0 | 0 | 0 |
| 页面路由 | 33 | 33 | 0 | 0 | 0 |
| 控制器类声明 | 55 | 55 | 0 | 0 | 0 |
| 显式 HTTP 方法、路径及媒体类型组合（附录） | 355 | 355 | 0 | 0 | 0 |

33 个页面的组件链接均与路由声明相符。172 行都有本地实现路径或缺口依据、状态和可观察的验收要点。附录另外核对了 325 处方法注解的起始行。主表、方法附录和回归证据的文件链接、源码行号及文内跳转均可定位，占位符为 0。

<details>
<summary>复核脚本（在仓库根目录的 Git Bash 中运行）</summary>

以下命令通过标准输入运行 Python，只读取固定源码和本文。主表核对的是实际链接目标，方法附录另按控制器、动词、路径、媒体类型及注解行号比对。

```bash
python -I -X utf8 - <<'PY'
from collections import Counter
from pathlib import Path
import re

root = Path.cwd().resolve()
fixed = root / '.claude/parity-refs-20261118-Zeln5c'
index = root / 'docs/tasks/reference-capability-index-20261118.md'
features = fixed / 'desktop/docs/features.md'
routes = fixed / 'central/frontend/config/routes.ts'


def read(path):
    return path.read_text(encoding='utf-8-sig')


def number(text, offset):
    return text.count('\n', 0, offset) + 1


expected = {key: {} for key in 'drc'}
for n, text in enumerate(read(features).splitlines(), 1):
    if re.match(r'^\s*[-*+]\s+', text):
        expected['d'][features, n] = (f'd{n}', '', None)

route_text = read(routes)
for obj in re.finditer(r'\{([^{}]*)\}', route_text, re.S):
    path = re.search(r"\bpath:\s*'([^']+)'", obj[1])
    component = re.search(r"\bcomponent:\s*'@/([^']+)'", obj[1])
    if path and component:
        n = number(route_text, obj.start(1) + path.start())
        base = fixed / 'central/frontend/src' / component[1]
        page, = (p for p in (base.with_suffix('.tsx'), base / 'index.tsx',
                             base.with_suffix('.ts'), base / 'index.ts') if p.is_file())
        expected['r'][routes, n] = (f'r{n}', path[1], page)

methods = Counter()
annotation_count = 0
for java in (fixed / 'central/backend').rglob('*Controller.java'):
    if '/src/main/java/' not in java.as_posix():
        continue
    source = read(java)
    cls = re.search(r'\bclass\s+' + java.stem + r'\b', source)
    n = number(source, cls.start())
    expected['c'][java, n] = ('c' + java.stem, java.stem, None)
    prefix = ''
    for m in re.finditer(r'(?m)^[ \t]*@(\w+)Mapping\b(?:\s*\(([^)]*)\))?', source):
        kind, args = m[1], m[2] or ''
        paths = re.findall(r'"(/[^"\n]*)"', args) or ['']
        if m.start() < cls.start():
            prefix, = paths
            continue
        annotation_count += 1
        verbs = re.findall(r'RequestMethod\.(\w+)', args) if kind == 'Request' else [kind.upper()]
        types = []
        for key in ('consumes', 'produces'):
            value = re.search(r'\b' + key + r'\s*=\s*MediaType\.(\w+)', args)
            types.append({'APPLICATION_JSON_VALUE': 'application/json',
                          'MULTIPART_FORM_DATA_VALUE': 'multipart/form-data'}[value[1]] if value else '—')
        for verb in verbs:
            for path in paths:
                methods[java, verb, prefix + path, *types, number(source, m.start())] += 1

body = read(index).split('\n```bash\n', 1)[0]
seen = {key: Counter() for key in expected}
listed_methods = Counter()
for row in body.splitlines():
    if not row.startswith('| '):
        continue
    cells = [cell.strip() for cell in row.strip('|').split('|')]
    links = re.findall(r'\]\(([^)#]+)#L(\d+)\)', cells[-1])
    marker = re.match(r'<a id="([drc])([^"]+)"></a>(.+)', cells[0])
    if marker:
        group = marker[1]
        source, line = links[0]
        key = (index.parent.joinpath(source).resolve(), int(line))
        seen[group][key] += 1
        if key in expected[group]:
            identity, caption, page = expected[group][key]
            assert identity == group + marker[2] and caption in cells[0], cells[0]
            if page:
                assert len(links) == 2 and index.parent.joinpath(links[1][0]).resolve() == page
        assert len(cells) == 5 and cells[1] in {'实现', '部分', '待实现', '待验'}
        assert re.search(r'\]\(\.\./\.\./(?:src|platform)/', cells[2]) and cells[3]
    elif cells[0] in {'GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'}:
        (source, line), = links
        java = index.parent.joinpath(source).resolve()
        listed_methods[java, cells[0], cells[1].strip('`'), cells[2], cells[3], int(line)] += 1


def compare(label, wanted, actual):
    absent, extra = wanted.keys() - actual.keys(), actual.keys() - wanted.keys()
    repeated = [key for key, value in actual.items() if value > 1]
    print(label, '源码', len(wanted), '索引', sum(actual.values()), '缺失', len(absent),
          '多出', len(extra), '重复', len(repeated))
    assert not (absent or extra or repeated), (absent, extra, repeated)


for group, label in [('d', '桌面'), ('r', '页面'), ('c', '控制器')]:
    compare(label, expected[group], seen[group])
assert annotation_count == 325 and all(n == 1 for n in methods.values())
compare('HTTP', methods, listed_methods)

anchors = Counter(re.findall(r'<a id="([^"]+)"></a>', body))
lengths = {}
for target in re.findall(r'\[[^\]\n]+\]\(([^)\s]+)\)', body):
    filename, _, fragment = target.partition('#')
    if not filename:
        assert anchors[fragment] == 1, target
        continue
    path = (index.parent / filename).resolve()
    assert path.is_file(), target
    if fragment:
        if path not in lengths:
            lengths[path] = len(read(path).splitlines())
        assert re.fullmatch(r'L[1-9]\d*', fragment) and int(fragment[1:]) <= lengths[path], target
assert not re.search(r'<!--|@[DRC]\w+@', body)
print('方法注解', annotation_count, '文件、行号和文内链接检查通过')
PY
```

</details>
