# Twin Studio 数据中台「悬浮水晶小球」UX 架构与功能规划规格书

- **文档路径**：`design/platform-crystal-orb/SPEC.md`
- **对应可交互原型**：`design/platform-crystal-orb/preview.html`（100% 离线自包含审阅原型）
- **适用工程**：Twin Studio Go 数据中台 Web 前端（`platform/web/`），向下兼容已确认管理扩展基准 UI v3（`design/platform-v3/review.html`）及多主题大屏组件库（`src/shared/dashboard-themes.ts`、`src/ui/dashboard/`）
- **当前阶段**：交互原型设计评审阶段（遵循 `AGENTS.md` 原型先行原则，未修改任何 `platform/web/` 或 `src/` 正式源码）

---

## 1. 产品定位与非侵入设计原则

### 1.1 产品定位

「悬浮水晶小球（Crystal Orb）」是 Twin Studio 数据中台的**全局随行空间控制中枢与个人视觉工作台**。它以一颗带有五彩斑斓光晕呼吸特效的晶透悬浮球体常驻界面边缘，定位上**不替代** v3 既有左侧导航栏、顶部项目上下文选择器或三维编辑器外部工具栏，而是以极低视觉侵入度，解决数据中台高频跨模块操作中的四类核心痛点：

1. **多场景信息密度适配**：运维值守排障需要高密度同屏对比（`紧凑`），日常建模配置需要均衡舒展（`中等`），会议投屏与高分屏远距监看需要大字清晰（`大`）。
2. **多光照环境与视觉材质切换**：一键在晶透亮色白玻（`水晶玻璃`）、深邃沉浸液态水滴（`幽蓝液态水滴`）及 4 套官方扩展液态玻璃主题间无缝切换，同时联动控制台与悬浮球自身折射材质。
3. **跨 20 个 v3 模块的瞬时跃迁**：无需反复滚动或展开多层导航，即可从任意页面通过悬浮球星环、`Ctrl+K` 命令检索直达目标页面或设备。
4. **复杂画布空间的防遮挡掌控**：面对三维场景编辑（`editor`）与大屏编排（`screens`），可一键折叠侧栏、切入全屏，或双击将小球贴边收纳为极简发光水晶耳标，做到“随时呼出、绝不挡景”。

### 1.2 架构红线与非侵入设计原则（对齐 `AGENTS.md`）

| 约束维度 | 硬性规范 | 落地方案 |
|---|---|---|
| **原型先行（UI v3 基准）** | 沿用 `design/platform-v3/review.html` 的 20 页信息架构；超出 v3 的全局悬浮交互必须先经离线原型审阅确认。 | 先交付单文件离线原型 `preview.html` 与本 `SPEC.md`，获确认后再按第 5 章架构接入 `platform/web/`。 |
| **三维/大屏视口零遮挡** | 严禁在三维视口内叠加阻塞性变换面板或遮挡模型画面（`AGENTS.md` §5.3）。 | 默认停泊于视口右下角非关键区；支持自由拖拽与**贴边收纳极简水晶耳标**；进入 `editor` / `screens` 支持「自动半隐贴边」策略。 |
| **数据诚实性红线** | 严禁将模拟数据、`unverified` 消息或 `null` 缺口冒充真实后端运行态（`AGENTS.md` §5.7）。 | 原型中的所有状态脉搏胶囊与指标必须显著标注 **「原型演示数据 · 未连接真实后端」**；正式版仅读取真实 `/readyz` 与运行态接口，缺失项如实显示 `未知`/`未连接`。 |
| **状态安全与权限边界** | 不得绕过未保存草稿守卫，不得静默修改服务端项目/大屏文档。 | 经小球跳转页面或切换项目前必须触发 `platform/web/src/App.tsx` 的 `canLeave` 守卫（保护 `flows` 与 `dashboard` 未保存草稿）；小球换肤仅作用于**本设备控制台个人外观**，与服务端「项目大屏批量换肤」（`DashboardThemeAction.tsx`）严格解耦。 |
| **离线自包含与开源合规** | 100% 免费开源方案，零外部 CDN/字体/脚本请求，不引入商业许可依赖。 | 原型全部样式、SVG、粒子逻辑与系统回退字体内联自包含；正式版复用仓库现有 React `19.3.1` + Ant Design `6.6.8` + Zod `4.6.7`。 |
| **图表色槽与对比度保障** | 图表 4 分类色槽与皮肤解耦，明暗主题均须满足 WCAG 2.1 AA 可读性。 | 亮/暗主题均制定独立文字与玻璃底色不透明度下限，并提供「实色降级（`solid`）」开关兼顾低端显卡与强光环境。 |

---

## 2. 完整功能规划矩阵

### 2.1 功能全景总览

| 功能域 | 功能项 | 触发入口 | 原型演示范围 (`preview.html`) | 正式版接入数据源 (`platform/web/`) | 核心业务价值 |
|---|---|---|---|---|---|
| **核心 · 页面样式** | 页面密度三档切换：`紧凑` / `中等` / `大` | 悬停浮岛顶部「页面样式」分段器 | 实时联动整个中台舞台的侧栏、顶栏、间距、字号、表格行高 | Ant Design 6 `ConfigProvider` + `:root` CSS Token | 适配密集排障、日常配置、大屏投屏三类场景 |
| **核心 · 样式主题** | 主题切换：`水晶玻璃` / `幽蓝液态水滴` / `极光青玻` / `曜石黑玻` / `暖金香槟` / `钛空冰蓝`（完整映射官方 9 套体系） | 悬停浮岛「样式主题」色卡矩阵 + 星环快切按钮 | 6 套主题实时全局换肤，并同步联动水晶球折射基调 | 复用 `src/shared/dashboard-themes.ts` + Ant Design 6 `darkAlgorithm/defaultAlgorithm` | 统一中台与大屏液态玻璃美学，兼顾日间高透与夜间低蓝光 |
| **特效 · 光学实验室** | 光晕模式（`五彩虹彩呼吸` / `极光流光` / `液态星云` / `状态脉搏`）、光晕强度与呼吸速度滑块、液态玻璃/实色开关、`减弱动效` | 浮岛「光晕实验室」折叠/标签区 | 全部参数实时渲染生效，肉眼直观对比呼吸与光学质感 | 本地偏好状态驱动 CSS 变量与轻量粒子控制器 | 兼顾视觉惊艳度、状态感知与无障碍/省电需求 |
| **扩展 · 模块瞬时直达** | v3 20 模块导航清单 + 高频快捷切换 + `Ctrl+K` 命令搜索 | 浮岛快捷视图标签 + 顶栏/星环搜索按钮 + `Ctrl+K` | 6 大代表性中台舞台视图即时切换 + 模糊检索演示模块与 `PUMP-*` 设备 | 对接 `App.tsx` 页面路由、`canLeave` 草稿守卫与真实项目/设备列表 | 缩短跨模块跳转路径，1 秒直达任意业务页面 |
| **扩展 · 健康脉搏微监控** | API / MQTT v5 / Kafka / MySQL / 待处理告警状态脉搏胶囊 | 浮岛顶部微状态栏（及「状态脉搏」光晕联动） | 模拟脉搏状态切换，显式标注「原型演示数据 · 未连接真实后端」 | 低频轮询 `/readyz` 与当前项目告警计数 API（只读、断连诚实降级） | 在任意编辑页随时感知中台关键链路与告警异常 |
| **扩展 · 空间防遮挡掌控** | 贴边收纳（极简水晶耳标）、左侧导航折叠/展开、浏览器沉浸全屏、点击钉住面板 | 球体双击 / 外围星环微按钮 / 浮岛快捷栏 | 完整实现贴边耳标收放、侧栏折叠、Fullscreen API、钉住锁 | 同原型能力 + 进入 `editor`/`screens` 自动半隐贴边开关 | 释放最大三维场景与大屏编辑可视面积 |
| **扩展 · 个人偏好持久化** | 坐标比例、吸附边、收纳态、密度、主题、光晕与动效设置持久化 + 一键重置 | 自动保存；浮岛底部「重置位置与默认样式」 | `localStorage` 持久化 + 一键恢复默认右下角位置与默认外观 | `localStorage` (`twin-studio.platform-orb.v1`) + Zod 4 严格校验回退 | 刷新页面或跨标签页保持一致个人工作习惯 |

---

### 2.2 页面样式（密度体系：紧凑 · 中等 · 大）精确布局指标

以 `design/platform-v3/src/styles.css` 与 `platform/web/src/styles.css` 既有基准作为「中等（`medium`）」标准，向上下构建等比缩放且严格对齐 `4px` 栅格的三档密度体系：

| 布局维度 | CSS 变量名 | 紧凑 (`compact`) | 中等 (`medium` · v3 基准) | 大 (`large` · 舒展大字) |
|---|---|---|---|---|
| **典型场景** | — | 高频排障 / 多表对比 / 1366 窄屏 | 日常建模配置 / v3 确认基准 | 会议投屏 / 值守大屏 / 高分屏 |
| **左侧导航宽度** | `--orb-sidebar-w` | `188px` | `216px` | `248px` |
| **顶部栏高度** | `--orb-header-h` | `48px` | `58px` | `68px` |
| **底部状态栏高度** | `--orb-status-h` | `24px` | `27px` | `32px` |
| **页面外边距（上下 / 左右）** | `--orb-page-pad-y` / `-x` | `12px` / `16px` | `20px` / `28px` | `28px` / `36px` |
| **面板卡片内边距** | `--orb-card-pad` | `12px` | `18px` | `24px` |
| **面板标题栏最小高度** | `--orb-panel-head-h` | `42px` | `55px` | `64px` |
| **栅格卡片间距** | `--orb-grid-gap` | `12px` | `20px` | `26px` |
| **导航项最小高度** | `--orb-nav-h` | `32px` | `38px` | `46px` |
| **正文字号基准** | `--orb-font-base` | `12px` | `13px` | `15px` |
| **页面主标题 (`h1`)** | `--orb-font-h1` | `19px` | `24px` | `28px` |
| **辅助说明字号** | `--orb-font-sm` | `11px` | `12px` | `13px` |
| **KPI 核心数值字号** | `--orb-font-kpi` | `20px` | `24px` | `30px` |
| **表格单行高度** | `--orb-row-h` | `34px` | `44px` | `56px` |
| **表格单元格内边距** | `--orb-cell-pad` | `6px 10px` | `11px 14px` | `15px 18px` |
| **Ant Design 6 控件高度** | `token.controlHeight` | `28px`（叠 `compactAlgorithm`） | `32px`（默认算法） | `38px`（放大 Token） |
| **平滑过渡时长** | `--orb-density-dur` | `220ms cubic-bezier(0.22, 1, 0.36, 1)`（减弱动效时为 `0ms`） | 同左 | 同左 |

---

### 2.3 样式主题体系与官方 9 套 `DASHBOARD_THEME_IDS` 精确映射

Twin Studio 在 `src/shared/dashboard-themes.ts` 与 `src/ui/dashboard/themes.ts` 中已注册 9 套持久化主题标识（`glacier`、`obsidian`、`aurora`、`champagne`、`azure`、`droplet`、`airGlassCyan`、`airGlassLight`、`titaniumIceBlue`，默认 `azure`）。悬浮水晶小球将用户直观呼唤的 **「水晶玻璃」**、**「幽蓝液态水滴」** 与 **「更多」** 扩展主题精准锚定到仓库既有色板与材质体系：

#### (1) 原型首推 6 套核心样式主题色板与光学联动规范

| 展示名称 | 原型 ID (`data-theme`) | 官方 `DASHBOARD_THEME_IDS` 映射 | 明暗模式 | 画布氛围底色 | 卡片玻璃面 / 实色回退 | 边框与亮弧高光 | 主字 / 次字 / 强调色 | 正 / 警 / 危语义色 | 水晶球光学联动策略 |
|---|---|---|---|---|---|---|---|---|---|
| **幽蓝液态水滴**（原型默认首屏） | `droplet` | 融合 `azure`（幽蓝液态玻璃）+ `droplet`（晶露液态水滴） | `dark` | `#081927 → #0d263a → #133148` + 青蓝水韵光晕 | `rgba(16, 46, 70, 0.56)`（`blur(18px) saturate(145%)`） / `#102a3f` | `rgba(195, 242, 255, 0.28)` + 顶部亮白弧 / 底部青白焦散池 | `#f2faff` / `#b9d8ea` / `#72ecff` | `#8ef2cc` / `#ffd98a` / `#ff9eaa` | 纯水张力弯月面、强青白底部焦散、虹彩光晕偏冰蓝青紫流转 |
| **水晶玻璃** | `crystal` | `glacier`（冰川白玻璃） | `light` | `#eff9fc → #d7e5ef` + `#c8e7ff` 冷白顶光 | `rgba(246, 252, 255, 0.76)`（`blur(18px) saturate(125%)`） / `#eaf4fa` | `rgba(255, 255, 255, 0.92)` + 内阴影 `#b8d5e665` | `#203344` / `#4b6578` / `#2878bd` | `#17664e` / `#80500c` / `#aa3348` | 白底高反差折射：加深内折射浅蓝暗槽与底部青紫焦散投影，避免白底“发灰消失” |
| **极光青玻** | `aurora` | `aurora`（极光流彩） | `dark` | `#1c1739 → #292044` + `#6d3a92` 紫 / `#325f7c` 青极光晕 | `rgba(37, 25, 68, 0.68)` / `#281d45` | `rgba(221, 205, 255, 0.34)`（顶紫左蓝右青微彩边） | `#f4efff` / `#c6bddf` / `#bcacff`（辅 `#7ce8de`） | `#9fe5cb` / `#f1cf8b` / `#ffafbd` | 棱镜色散环增益至 `1.15x`，极光紫青与洋红丝滑漫射 |
| **曜石黑玻** | `obsidian` | `obsidian`（深海黑曜） | `dark` | `#07111d → #102c40` + `#225a72` 深海微光 | `rgba(14, 36, 52, 0.80)` / `#102636` | `rgba(143, 205, 233, 0.22)` | `#eaf5fc` / `#aac1d2` / `#76d5f7` | `#8bdfbe` / `#f1cf8b` / `#ffabb6` | 克制烟晶暗壳，收敛漫反射强度，凸显五彩外环的深空聚焦感 |
| **暖金香槟** | `champagne` | `champagne`（香槟暖晶） | `dark` | `#211c17 → #33291d` + `#6b5840` 暖金漫射 | `rgba(46, 39, 31, 0.80)` / `#31291f` | `rgba(224, 195, 149, 0.30)` | `#f4eddf` / `#cbbda8` / `#e0be83` | `#a8dbb4` / `#f4cb80` / `#ffadb2` | 球体折射叠加琥珀暖金高光，夜间长时间值守柔和护眼 |
| **钛空冰蓝** | `titanium` | `titaniumIceBlue`（钛银·冰蓝） | `dark` | `#0c1c2b → #223b50 → #122738` | `rgba(10, 27, 44, 0.58)` / `#15293b` | 拉丝钛银边 `#8397aa` + 冰蓝细镶边 `#83dfef` | `#edf6ff` / `#c0d1e0` / `#83dfef` | `#a0e4c9` / `#f3d59e` / `#ffb4bf` | 球壳外沿增加冷冽钛金属反射细环，凸显精密工业仪表质感 |

> **为什么中台工作区玻璃面不透明度高于纯大屏组件？**
> 在 `src/ui/dashboard/dashboard.css` 中，大屏 `droplet`/`azure` 卡片表面透明度低至 `2.8%~4.5%`，适合全屏背景大图上的稀疏指标卡片；而数据中台工作区承载密集表格、表单与 JSON 日志，因此中台玻璃容器采用 **`0.56~0.80` 半透基底 + 顶弧亮白/底弧焦散高光层**，确保正文对比度始终 `>= 7:1`（远超 WCAG AA `4.5:1` 标准），同时保留液态玻璃的透光层次感。

#### (2) 正式版扩展主题与无玻璃降级完整映射

接入 `platform/web/` 后，在“更多主题”中完整开放其余官方主题与经典降级项，确保与 `DASHBOARD_THEME_IDS` 100% 同构：

- **其余官方主题**：`azure`（独立标准幽蓝）、`droplet`（独立纯水凝露）、`airGlassCyan`（全息无界 · 对角细线青光）、`airGlassLight`（晶魄空灵 · 对角细线浅霜）。
- **经典无玻璃回退**：`platform-light`（v3 经典浅色 `#f1f5f9 / #ffffff / #286abb`）、`platform-dark`（v3 经典深色 `#182b3c / #1d3041 / #72b0f0`）。
- **实色高性能开关（`data-transparency="solid"`）**：任一主题下开启后立即移除 `backdrop-filter` 与多层光斑，回退至上表对应的实色基底（如 `#112c40` / `#eaf4fa`），确保无硬件加速或远程桌面环境下流畅零卡顿。

---

### 2.4 贴合 Twin Studio Go 数据中台的高价值扩展功能规划

#### (1) v3 20 页面模块全量对照与 `Ctrl+K` 命令面板

权威来源于 `design/platform-v3/src/App.tsx` 的 `NAV` 清单（20 入口），并标明与当前 `platform/web/src/App.tsx` 的路由对齐关系：

| # | 分组 | v3 页面标题 | v3 `PageId` | `platform/web` 现状路由 | 原型快捷视图映射 | 常用命令检索别名 |
|---|---|---|---|---|---|---|
| 1 | 入口预览 | 登录入口预览 | `login` | `LoginPage`（独立未登录态） | — | 登录、认证、会话 |
| 2 | 工作空间 | 项目工作台 | `overview` | `overview` | **视图 1：项目工作台** | 工作台、总览、首页 |
| 3 | 工作空间 | 项目与场景 | `projects` | `projects` | 归属工作台快速跳转 | 项目、新建项目、归档 |
| 4 | 工作空间 | 资源中心 | `assets` | `assets` | 归属场景/资源预览 | GLB、HDR、EXR、模型资产 |
| 5 | 工作空间 | 脚本管理（v3 新增） | `scripts` | 待接入（v3 基准） | 检索可见（标注演示/规划） | QuickJS、参数脚本、授权 |
| 6 | 数据接入与处理 | 设备接入 | `devices` | `devices` | **视图 4：设备与遥测** | MQTT、PUMP、设备注册 |
| 7 | 数据接入与处理 | 数据源 | `sources` | `data-sources` | 归属设备与遥测联动 | HTTP、受管端点、字段映射 |
| 8 | 数据接入与处理 | 数据编排 | `flows` | `flows` | **视图 5：数据流编排** | DAG、流程节点、开放 API |
| 9 | 数据接入与处理 | 结果数据集 | `datasets` | `datasets` | 归属数据流编排联动 | 静态数据集、快照 |
| 10 | 孪生应用 | 孪生场景编辑 | `editor` | `editor` | **视图 2：三维场景** | 3D、Three.js、模型绑定 |
| 11 | 孪生应用 | 大屏管理（v3 新增） | `screens` | `dashboard-components` | **视图 3：大屏编排** | 63 组件、液态大屏、换肤 |
| 12 | 孪生应用 | 发布中心 | `publish` | `dashboard-releases` | 归属大屏/场景发布预览 | 快照、只读版本 |
| 13 | 孪生应用 | 实时运行 | `live` | `runtime` | 归属设备与遥测联动 | 实时遥测、最新快照 |
| 14 | 孪生应用 | 历史回放 | `history` | `history` | 归属设备与遥测联动 | 时间轴、缺口、采样策略 |
| 15 | 运营与治理 | 告警中心 | `alerts` | `alerts` | 顶部脉搏胶囊直达 | 异常、温度预警、离线 |
| 16 | 运营与治理 | 运行与审计 | `logs` | `audit` | 归属存储与日志视图 | 审计日志、流程运行记录 |
| 17 | 运营与治理 | 日志清理（v3 新增） | `cleanup` | 待接入（v3 基准） | **视图 6：存储与日志清理** | 保留策略、清理预览 |
| 18 | 运营与治理 | 存储管理（v3 新增） | `storage` | 待接入（v3 基准） | **视图 6：存储与日志清理** | 容量配额、512MiB、ClickHouse |
| 19 | 运营与治理 | 成员与权限 | `access` | `access` | 检索可见 | 角色、管理员、观察员 |
| 20 | 运营与治理 | 系统设置 | `settings` | `system-settings` | 检索可见 | 品牌配置、容量边界 |

- **命令面板能力**：支持模糊匹配上述 20 个模块、当前项目设备编号（如 `PUMP-001`~`PUMP-008`）以及快捷动作指令（如输入“紧凑”“水晶”“收纳”“重置”直接执行）。

#### (2) 中台健康脉搏微监控胶囊（严守数据诚实原则）

在浮岛顶部内置紧凑一行式状态条，直观映射 Twin Studio Go 后端四大已接入核心链路：

- **API 就绪**：正式版映射 `GET /readyz`（含 `store.SchemaReady` 8 个迁移核验状态）。
- **MySQL 8.4**：正式版映射 `/readyz` 数据库连通态与项目修订同步状态。
- **MQTT v5 采集 / Kafka 落盘**：正式版映射运行态汇总接口中 `cmd/ingest` 状态与未验证消息提示（绝不把 `unverified` 当作已确认数据）。
- **待处理告警**：显示当前项目 `open` 告警数，点击直达告警中心。
- **原型诚实性硬标识**：在 `preview.html` 中，脉搏条旁必须固定呈现徽章 **`原型演示数据 · 未连接真实后端`**；若用户切换「状态脉搏」光晕模式，仅演示正常/预警/异常三种视觉态，且提示文字明确说明为演示模拟。

#### (3) 液态视觉与光晕动效实验室

- **4 种光晕呼吸模式**：`五彩虹彩呼吸`（`rainbow`，默认）、`极光流光`（`aurora`）、`液态星云`（`nebula`）、`状态脉搏`（`pulse`）。
- **实时微调滑块**：光晕强度（`25%`–`150%`，步长 `5%`，默认 `100%`）、呼吸速度（`0.4x`–`2.0x`，内部值 `40`–`200`，步长 `10`，默认 `1.0x`）。
- **材质与交互开关**：`液态玻璃 / 实色降级` 切换、`减弱动效` 独立开关（默认跟随系统 `prefers-reduced-motion`）、`边缘磁吸` 开关（默认开启）。

#### (4) 视野掌控与 3D/大屏防遮挡套件

- **贴边收纳为极简水晶耳标**：双击球体或点击「贴边收纳」按钮，球体沿最近左/右视口边界平滑收缩为 `20px × 58px` 精致发光水晶侧耳标（含微弱虹彩边线，不遮挡三维视口或 `ViewHelper` 罗盘）；鼠标悬停或点击即可弹回完整球体。
- **三维/大屏编辑态自动避让（正式版可选偏好，默认开启）**：检测到当前路由切换至 `editor` 或 `screens`/`dashboard-components` 编辑态时，若小球未钉住且遮挡画布区域，自动轻柔收起至最近边缘耳标，离开页面后恢复。
- **侧栏折叠与沉浸全屏**：浮岛与外围星环提供「折叠左侧栏」「沉浸全屏」一键开关，快速为三维视口、流程画布（DAG）与大屏画布腾出最大工作空间。

---

## 3. 光学材质与五彩斑斓光晕特效分层设计

### 3.1 水晶小球 7 层物理光学堆叠结构

水晶小球标准交互尺寸为精致的 **`48px × 48px`**（整体视觉面积较初版减半且保持舒适触控靶区，可触控/悬停缓冲热区为 `64px × 64px` 中心对齐，外围星环微按钮同步收紧为 **`30px × 30px`**），通过 7 层由底向顶的纯 GPU 合成层叠构筑真实通透的光学水晶宝石质感：

```mermaid
flowchart BT
    L0["Layer 0 · 五彩斑斓多环光晕呼吸场 (Halo Aura)<br/>双层错相旋转柔光晕 · 电光蓝/青碧/紫罗兰/洋红/暖金/极光绿"]
    L1["Layer 1 · 底部焦散投射与接触阴影 (Caustic Cast Shadow)<br/>随主题与拖拽抬升动态变化"]
    L2["Layer 2 · 水晶折射球壳主体 (Crystal Shell)<br/>backdrop-filter 折射 + 弯月面亮顶弧 + 全反射暗槽 + 底弧焦散池"]
    L3["Layer 3 · 旋转棱镜色散内环 (Prismatic Dispersion Ring)<br/>conic-gradient 2.5px 虹彩折射环带 (mask-composite: exclude)"]
    L4["Layer 4 · 内部流体焦散光丝与微光粒子 (Internal Caustics)<br/>轻量 Canvas / SVG 12-18 颗缓慢漂浮折射微尘"]
    L5["Layer 5 · 顶部弯月镜面高光与 3D 视差层 (Specular & Parallax)<br/>跟随指针向量微调高光与 ±10° 立体倾斜"]
    L6["Layer 6 · 中心极简晶核徽标与状态微点 (Core Emblem)<br/>双菱晶核图标 · 极克制不遮挡内部通透感"]

    L0 --> L1 --> L2 --> L3 --> L4 --> L5 --> L6
```

### 3.2 各层精确视觉参数与性能规范

1. **Layer 0（五彩斑斓多环光晕呼吸场）**：
   - 采用两层错相叠加的径向/锥形渐变柔光晕（外晕直径约球体 `1.65x` 即 `~80px`，内晕 `1.28x` 即 `~62px`，柔和模糊 `filter: blur(13px~18px)`），收紧角落占屏并禁止硬边高饱和霓虹圈。
   - 虹彩色谱锚点：电光蓝 `#38bdf8`、青碧 `#2dd4bf`、紫罗兰 `#a78bfa`、柔洋红 `#f472b6`、暖琥珀金 `#fbbf24`、极光绿 `#34d399`。
   - 呼吸曲线：主呼吸周期 `4.8s`（`cubic-bezier(0.42, 0, 0.58, 1)`），缩放范围 `0.94 → 1.14`，不透明度 `0.55 → 0.92`；配合次环 `11s` 缓速旋转，形成“呼吸起伏 + 虹彩流转”的活体光学观感。
2. **Layer 2（水晶折射球壳）**：
   - 借鉴仓库 `droplet` 与 `azure` 主题的物理弯月面技法：
     - 顶部 `2px` 锐利镜面亮弧：`inset 0 2px 1.5px rgba(255, 255, 255, 0.96)`；
     - 顶弧内侧全反射暗槽：`inset 0 6px 8px -2px rgba(4, 20, 38, 0.42)`（制造玻璃厚度感）；
     - 底部折射焦散池：`inset 0 -10px 14px -5px rgba(114, 236, 255, 0.72)`；
     - 球面折射模糊：`backdrop-filter: blur(8px) saturate(165%)`。
3. **Layer 3（旋转棱镜色散环）**：
   - 利用 `padding: 2.5px` + `mask-composite: exclude` 仅保留球体边缘一圈 `2.5px` 的色散环带，以 `conic-gradient` 缓慢自转（`14s linear infinite`），模拟日光穿透水晶球边缘时的色散分光效果。
4. **Layer 4（内部流体焦散与微光粒子）**：
   - 粒子数量严格控制在 `12~18` 颗、球内独立裁剪渲染（`border-radius: 50%; overflow: hidden`），遵循低频柔和漂移轨迹；当页面切入后台（`document.hidden === true`）或开启「减弱动效」时立即停止 `requestAnimationFrame`，后台 CPU 占用为 `0%`。
5. **Layer 5（光标 3D 视差高光跟随）**：
   - 指针进入球体 `140px` 感应半径或悬停球体时，计算归一化相对位移 `nx, ny ∈ [-1, 1]`，平滑插值驱动高光锚点偏移（`±18%`）与球壳 3D 微倾（`rotateX(-ny * 10deg) rotateY(nx * 10deg)`），离开后 `360ms` 弹性回正。

### 3.3 四种光晕呼吸特效模式规范

| 模式名称 | 模式 ID (`data-aura`) | 色彩与动效特征 | 适用场景 |
|---|---|---|---|
| **五彩虹彩呼吸**（默认） | `rainbow` | 六色虹彩双环错相呼吸 + 棱镜色散环缓速旋转，层次丰盈晶莹 | 默认首屏展示，全天候高辨识度 |
| **极光流光** | `aurora` | 极光青绿 `#34d399`、冰蓝 `#22d3ee` 与暮紫 `#818cf8` 丝带波纹旋转流淌 | 偏爱冷色调科技极光氛围 |
| **液态星云** | `nebula` | 紫晶 `#a855f7`、洋红 `#ec4899` 与深海蓝 `#3b82f6` 在球内呈双涡旋缓慢弥散，呼吸更深沉 | 暗色大屏值守、沉浸式三维场景编辑 |
| **状态脉搏** | `pulse` | 光晕色调与呼吸节律绑定中台健康态：正常（平稳青蓝 `5.2s`）、预警（琥珀金双搏 `2.8s`）、告警（玫红急促脉冲 `1.8s`） | 运维值班室异常态势直觉感知 |

### 3.4 拖拽物理形变与光晕尾迹

- **按压蓄力**：`pointerdown` 后 `80ms` 内轻微收缩 `scale(0.95)`，反馈即时触感。
- **拖拽弹性拉伸**：根据每帧移动速度向量 `(vx, vy)` 计算速度模长 `v`，沿运动方向角度 `θ = atan2(vy, vx)` 施加克制拉伸 `scaleX(1 + min(0.06, v * 0.0022)) scaleY(1 - min(0.05, v * 0.0018))`，呈现柔韧的液态水晶张力而绝不失真。
- **五彩微光尾迹**：移动位移每累计 `12px` 在球心轨迹处释放 1 枚轻柔虹彩光尘（直径 `5px~9px`，`380ms` 淡出消散，池化上限 `18` 个节点/粒子，零 GC 抖动）；「减弱动效」模式下自动关闭形变与尾迹。
- **释放回弹**：`pointerup` 后按弹性缓动 `cubic-bezier(0.22, 1.35, 0.36, 1)` 在 `320ms` 内复原正圆并完成边缘磁吸落位。

---

## 4. 完整交互状态机与空间防裁切边界算法

### 4.1 交互状态机

```mermaid
stateDiagram-v2
    [*] --> IDLE_BREATHING: 初始化落位于右下角安全停泊位

    IDLE_BREATHING --> HOVER_BLOOM: 指针悬停 >= 90ms / 键盘聚焦
    HOVER_BLOOM --> IDLE_BREATHING: 指针离开球体+桥接区+浮岛 >= 260ms

    HOVER_BLOOM --> PINNED_OPEN: 单击球体 (位移 < 5px) / 按 Enter
    IDLE_BREATHING --> PINNED_OPEN: 单击球体 (位移 < 5px) / 按 Alt+O
    PINNED_OPEN --> IDLE_BREATHING: 再次单击球体 / 点击外部 / 按 Esc

    IDLE_BREATHING --> PRESS_PENDING: pointerdown (主按键)
    HOVER_BLOOM --> PRESS_PENDING: pointerdown (主按键)
    PINNED_OPEN --> PRESS_PENDING: pointerdown (主按键)

    PRESS_PENDING --> PINNED_OPEN: pointerup 且位移 < 5px (原非钉住)
    PRESS_PENDING --> IDLE_BREATHING: pointerup 且位移 < 5px (原已钉住)
    PRESS_PENDING --> DRAGGING: pointermove 位移 >= 5px (锁定指针捕获并收起浮岛)

    DRAGGING --> SETTLING_SNAP: pointerup / pointercancel
    SETTLING_SNAP --> DOCKED_EDGE: 拖出左右边界超阈 (> 28px) 或点击收纳
    SETTLING_SNAP --> IDLE_BREATHING: 视口钳制与边缘磁吸完成

    IDLE_BREATHING --> DOCKED_EDGE: 双击球体 / 进入 3D 编辑自动避让
    HOVER_BLOOM --> DOCKED_EDGE: 点击「贴边收纳」按钮
    PINNED_OPEN --> DOCKED_EDGE: 点击「贴边收纳」按钮
    DOCKED_EDGE --> IDLE_BREATHING: 点击耳标 / 悬停耳标 >= 180ms 弹回
```

### 4.2 防误触与无断触悬停桥接设计

1. **点击与拖拽分离**：
   - 使用 Pointer Events 并在 `pointerdown` 时记录 `(startX, startY)` 与 `pointerId`。
   - 当欧氏位移 `Math.hypot(e.clientX - startX, e.clientY - startY) >= 5` 时才调用 `setPointerCapture(e.pointerId)` 正式进入 `DRAGGING`，同时设置 `justDragged = true` 抑制紧随其后的 `click` 触发，彻底消除松手误开关面板。
2. **安全桥接热区（Safe Hover Bridge）**：
   - 球体与控制浮岛之间保持 `14px` 呼吸间隙；在展开瞬间，于球体边缘与浮岛近侧边之间动态覆盖一层不可见透明桥接区（`pointer-events: auto`，覆盖纵向包络与间隙），配合 `leaveDelay = 260ms` 延迟折叠定时器。
   - 当指针从球体向斜上方或斜下方移入星环微按钮或浮岛面板时，桥接区持续维持 `HOVER_BLOOM` 活跃态，做到 **100% 零闪烁、不断触**。
3. **点击钉住（Pin）机制**：
   - 单击小球（位移 `< 5px`）切换 `PINNED_OPEN`，球体与面板右上角点亮「已钉住」徽记；钉住期间用户可自由移开鼠标观察背后页面变化、滑动特效滑块或反复切换主题密度，按 `Esc`、点球体或点击画布空白处即可解除钉住。

### 4.3 边界钳制、边缘磁吸与四象限智能防裁切展开算法

#### 常量定义
- 球体直径 `ORB = 48`
- 外围星环微按钮直径 `SATELLITE = 30`（弯月星轨偏移 `[{ dx: 3, dy: 49 }, { dx: 9, dy: 86 }, { dx: 7, dy: 123 }, { dx: -1, dy: 160 }]`，距球体净距 `10px`、相邻星环净距 `7px`）
- 视口安全边距 `M = 14`（底部安全边距 `M_BOTTOM = max(14, statusBarHeight + 12)`，在 v3 基准下为 `39px`）
- 边缘磁吸阈值 `SNAP_THRESHOLD = 78`
- 浮岛与球体间隙 `GAP = 14`
- 浮岛设计尺寸：`PANEL_W = min(356, vw - 2 * M)`，`PANEL_H = min(measuredPanelHeight, vh - 2 * M)`（浮岛内部内容区自带 `overflow-y: auto` 兜底，适应低高度视口）

#### 核心算法（确定性数学公式）

```ts
function clamp(v: number, min: number, max: number): number {
  return Math.min(Math.max(v, min), Math.max(min, max));
}

/** 1. 球体位置钳制与边缘磁吸 */
function settleOrbPosition(rawX: number, rawY: number, vw: number, vh: number, snapEnabled = true) {
  const minX = M;
  const maxX = vw - ORB - M;
  const minY = M;
  const maxY = vh - ORB - M_BOTTOM;

  let x = clamp(rawX, minX, maxX);
  const y = clamp(rawY, minY, maxY);

  let dockedSide: 'left' | 'right' = (x + ORB / 2) < vw / 2 ? 'left' : 'right';
  if (snapEnabled) {
    if (x - minX <= SNAP_THRESHOLD) { x = minX; dockedSide = 'left'; }
    else if (maxX - x <= SNAP_THRESHOLD) { x = maxX; dockedSide = 'right'; }
  }
  const nx = maxX > minX ? (x - minX) / (maxX - minX) : 0;
  const ny = maxY > minY ? (y - minY) / (maxY - minY) : 0;
  return { x, y, dockedSide, nx, ny };
}

/** 2. 四象限智能防裁切浮岛定位 */
function computePanelRect(orbX: number, orbY: number, panelW: number, panelH: number, vw: number, vh: number) {
  const cx = orbX + ORB / 2;
  const cy = orbY + ORB / 2;
  const inRightHalf = cx > vw / 2;
  const inBottomHalf = cy > vh / 2;

  // 水平方向：优先朝向开阔半屏展开，不足时切换对侧，最终严格钳制
  const spaceLeft = orbX - GAP - M;
  const spaceRight = vw - (orbX + ORB) - GAP - M;
  let openLeft = inRightHalf ? (spaceLeft >= panelW || spaceLeft >= spaceRight) : (spaceRight < panelW && spaceLeft > spaceRight);
  let left = openLeft ? (orbX - GAP - panelW) : (orbX + ORB + GAP);
  left = clamp(left, M, vw - panelW - M);

  // 垂直方向：下半屏向上对齐展开，上半屏向下对齐展开，最终严格钳制
  let top = inBottomHalf ? (orbY + ORB - panelH) : orbY;
  top = clamp(top, M, vh - panelH - M);

  // 外围星环微按钮仅在朝向画布内侧的 120°~150° 安全弧段绽放
  const quadrant = `${inBottomHalf ? 'bottom' : 'top'}-${inRightHalf ? 'right' : 'left'}` as const;
  return { left, top, openLeft, openUp: inBottomHalf, quadrant };
}
```

#### 四象限展开行为验证表

| 小球所在区域 | 浮岛水平展开方向 | 浮岛垂直展开方向 | 星环快捷微按钮绽放弧段 | 防裁切保障 |
|---|---|---|---|---|
| **右下象限（默认）** | 向左展开（`left < orbX`） | 底边对齐向上生长 | 左上至正上方弧段（`175° → 275°`） | `left >= 14` 且 `top >= 14` |
| **左下象限** | 向右展开（`left > orbX + ORB`） | 底边对齐向上生长 | 正上方至右上弧段（`-95° → 5°`） | `right <= vw - 14` 且 `top >= 14` |
| **左上象限** | 向右展开（`left > orbX + ORB`） | 顶边对齐向下生长 | 右下至正下方弧段（`-5° → 95°`） | `right <= vw - 14` 且 `bottom <= vh - 14` |
| **右上象限** | 向左展开（`left < orbX`） | 顶边对齐向下生长 | 正下方至左下弧段（`85° → 185°`） | `left >= 14` 且 `bottom <= vh - 14` |
| **视口中央区域** | 朝剩余像素更宽一侧展开 | 按 `cy` 偏上/偏下自适应 | 朝开阔侧 140° 扇区对称排列 | 全方向四边严格 `>= 14px` |
| **窗口缩放 (`resize`)** | 由归一化 `(nx, ny)` 重算像素位置 | 自动重跑 `clamp` 与 `computePanelRect` | 同步刷新弧段 | 小球与面板永不丢失在屏外 |

### 4.4 键盘操作与无障碍规范（WCAG 2.1 AA）

- **ARIA 语义**：球体触发器设 `role="button"`、`aria-haspopup="dialog"`、`aria-expanded={open}`、`aria-controls="orb-control-island"`；浮岛面板设 `role="dialog"`、`aria-label="悬浮水晶控制中枢"`；密度/主题选项均采用 `role="radio"` / `aria-pressed`。
- **完整键盘路径**：
  - `Alt + O`：随时聚焦或展开/收起悬浮水晶控制浮岛；
  - `Ctrl + K`（macOS 兼容 `Cmd + K`）：展开浮岛并立即聚焦快捷命令搜索输入框；
  - `Escape`：关闭浮岛 / 取消钉住；
  - 当球体处于键盘聚焦态时，支持 `↑ ↓ ← →` 以 `16px` 步长微调位置（按住 `Shift` 以 `48px` 快速移动），为无鼠标用户提供完整定位能力。
- **减弱动效与高对比度**：
  - 自动读取 `window.matchMedia('(prefers-reduced-motion: reduce)')`，并在浮岛内提供显式覆盖开关；开启时停止所有光晕脉冲、棱镜旋转、Canvas 粒子与拖拽弹性形变，保留静态柔和光晕与清晰边界。
  - `@media (forced-colors: active)` 下采用 `CanvasText` 实边框与 `Highlight` 焦点外框，保证系统高对比度模式完整可用。

---

## 5. 接入 `platform/web/` 的前端工程架构设计

> 本章为原型审阅通过后的正式接入蓝图，**当前原型阶段不修改 `platform/web/` 与 `src/` 任何文件**。

### 5.1 非侵入模块目录规划

在 `platform/web/src/` 下新增完全隔离的 `orb/` 子目录，并通过 `ReactDOM.createPortal` 挂载到独立浮层根节点，外层包裹专属 `ErrorBoundary` 确保即便视觉特效异常也绝不阻断数据中台核心业务：

```text
platform/web/src/
├── App.tsx                      # 仅接入 OrbThemeProvider 与 <CrystalOrbPortal />，不侵入业务页面逻辑
├── styles.css                   # 将固定尺寸（216px/58px/18px 等）改为消费 --orb-* 密度与主题变量（保留 v3 默认值）
└── orb/
    ├── types.ts                 # Zod 4 .strict() 偏好契约 (PlatformOrbPreferencesSchema)
    ├── useOrbPreferences.ts     # localStorage('twin-studio.platform-orb.v1') 持久化、损坏回退、跨标签页同步
    ├── themeRegistry.ts         # 复用 src/shared/dashboard-themes.ts + 生成 Ant Design 6 ThemeConfig 与 CSS 变量表
    ├── CrystalOrbPortal.tsx     # 球体渲染、Pointer Events 拖拽/磁吸、Canvas 粒子与四象限定位 Hook
    ├── OrbControlIsland.tsx     # 密度、主题、光晕实验室、v3 命令检索、健康脉搏胶囊与空间控制
    ├── OrbSafeBridge.tsx        # 透明防误触悬停桥接热区与外围快捷星环微按钮
    └── orb.css                  # .orb-* 独立命名空间样式，零耦合 .ant-* 内部 DOM
```

### 5.2 React 19 + Ant Design 6 `ConfigProvider` 与 CSS 变量联动机制

当前 `platform/web/src/App.tsx` 使用单一 `dark: boolean` 驱动 `ConfigProvider`。接入后升级为统一外观状态源 `OrbAppearanceContext`，单次切换同时驱动三层样式：

```tsx
// 概念蓝图：接入时替代 App.tsx 中单一 dark 布尔状态
const themeMeta = getPlatformOrbTheme(prefs.themeId); // 映射到官方 DASHBOARD_THEME_IDS 或经典明暗
const densityMeta = DENSITY_PRESETS[prefs.density];   // compact | medium | large

const antdThemeConfig: ThemeConfig = useMemo(() => ({
  algorithm: [
    themeMeta.colorScheme === 'dark' ? antTheme.darkAlgorithm : antTheme.defaultAlgorithm,
    ...(prefs.density === 'compact' ? [antTheme.compactAlgorithm] : []),
  ],
  token: {
    motion: !prefs.reducedMotion,
    colorPrimary: themeMeta.accent,
    colorText: themeMeta.ink,
    colorTextSecondary: themeMeta.muted,
    colorBgContainer: prefs.transparency === 'glass' ? themeMeta.glassSurface : themeMeta.solidSurface,
    colorBgElevated: themeMeta.solidElevated, // 下拉弹层与 Modal 保持高不透明度以保清晰可读
    colorBgLayout: themeMeta.pageBg,
    colorBorder: themeMeta.border,
    colorBorderSecondary: themeMeta.line,
    borderRadius: themeMeta.radius,
    fontFamily: '"Microsoft YaHei UI", "Segoe UI", sans-serif',
    fontSize: densityMeta.fontBase,
    controlHeight: densityMeta.controlHeight,
  },
  components: {
    Button: { primaryShadow: 'none' },
    Table: {
      headerBg: themeMeta.tableHeaderBg,
      cellPaddingBlockSM: densityMeta.tableCellPadY,
      cellPaddingInlineSM: densityMeta.tableCellPadX,
    },
  },
}), [themeMeta, densityMeta, prefs.density, prefs.transparency, prefs.reducedMotion]);
```

同时在 `useLayoutEffect` 中向 `document.documentElement` 同步 4 个语义属性，供 `styles.css` 消费（原型中简记为 `data-theme` / `data-density` / `data-transparency` / `data-motion`，接入正式工程后加上 `platform-` 前缀以免与现有 `data-theme="dark" | "light"` 冲突）：

- `data-platform-theme`: `'droplet' | 'crystal' | 'aurora' | 'obsidian' | 'champagne' | 'titanium' | DashboardThemeId`
- `data-platform-density`: `'compact' | 'medium' | 'large'`
- `data-platform-transparency`: `'glass' | 'solid'`
- `data-platform-motion`: `'full' | 'reduced'`
- 向后兼容保留 `data-theme="dark" | "light"`，确保登录页、弹窗及未改造局部样式无缝衔接。

### 5.3 与现有子系统的关键隔离边界

1. **与 `src/ui/dashboard/` 大屏画布的 CSS 隔离**：
   - 仓库内 `src/ui/dashboard/dashboard-theme-effects.css` 已使用 `@scope (.td-surface) to (.td-surface)` 封装大屏样式；控制台外壳变量使用 `--orb-*` 与 `--page/--surface` 体系，**严禁覆写 `--td-*`**，确保用户在中台切换控制台皮肤时，大屏编辑器和发布预览中的画布保持其自身文档保存的主题。
2. **`z-index` 层级契约**：
   - 页面顶栏/侧栏：`10`；
   - 悬浮水晶小球与控制浮岛：`920`（浮岛 `925`）；
   - Ant Design 6 `Modal` / `Drawer` / `Dropdown` / `Popconfirm`：`1000+`（维持官方默认，确保业务保存确认弹窗、删除确认框与登录会话失效提示始终高于悬浮球）。
3. **偏好持久化 Schema（Zod 4 `.strict()`）与错误降级**：
   - 存储键：`twin-studio.platform-orb.v1`（与大屏偏好键 `twin-studio.dashboard-components.v1` 独立，互不干扰）。
   - 字段结构：
     ```ts
     {
       version: 1,
       density: 'compact' | 'medium' | 'large',
       theme: 'droplet' | 'crystal' | 'aurora' | 'obsidian' | 'champagne' | 'titanium' | DashboardThemeId,
       auraMode: 'rainbow' | 'aurora' | 'nebula' | 'pulse',
       auraIntensity: number,   // 25 ~ 150 (step 5)
       auraSpeed: number,       // 40 ~ 200 (对应 0.4x ~ 2.0x)
       transparency: 'glass' | 'solid',
       reducedMotion: boolean,
       snapEnabled: boolean,
       sidebarCollapsed: boolean,
       autoDockInCanvas: boolean,
       docked: boolean,
       dockSide: 'left' | 'right',
       pos: { nx: number, ny: number }, // 归一化安全坐标 [0, 1]，跨分辨率自适配
     }
     ```
   - 读取解析失败或被外部篡改时，参考 `src/ui/dashboard/preferences.ts` 静默回退至默认配置并给出温和非阻塞提示，严禁抛出未捕获异常。
4. **安全与隐私红线**：
   - `localStorage` 仅存上述纯 UI 展示偏好，严禁写入用户身份信息、会话令牌、项目机密或设备遥测。
   - 接入完成后须按 `AGENTS.md` 必跑验证：`npm --prefix platform/web exec -- tsc -b --pretty false`、`npm --prefix platform/web run build` 以及 Playwright 跨象限与多密度回归测试。

---

## 6. 交互原型验收核对清单（供 QA 验收与设计评审）

本清单作为 `design/platform-crystal-orb/preview.html` 与本规格书的一致性验收基准：

1. **离线自包含与零错误**：独立静态服务或 `file://` 打开，0 console error、0 page error、0 外部网络请求，全部 UI 文案为简体中文。
2. **五彩斑斓光晕呼吸水晶球**：球体呈现通透折射壳、旋转棱镜色散环、内部焦散微光、顶部弯月镜面高光与多环五彩呼吸光晕；支持指针 3D 视差高光跟随，以及 4 种光晕模式、光晕强度/呼吸速度滑块、液态玻璃/实色开关与减弱动效开关实时生效。
3. **拖拽、磁吸与四象限防裁切**：`pointerdown -> pointermove -> pointerup` 位移 `>= 5px` 丝滑拖动（含轻微弹性形变与五彩尾迹），严格钳制在视口内；拖至左上/左下/右上/右下任意象限后悬停展开，星环与控制浮岛自动朝开阔区翻转，包围盒四边完全在视口内无裁切。
4. **防断触悬停与钉住**：指针由球体移入控制浮岛不闪烁、不意外折叠；单击球体可钉住/取消钉住面板；双击或点击收纳按钮可贴边收起为极简发光水晶耳标，悬停/点击无缝弹回。
5. **页面样式三档联动**：切换 `紧凑` / `中等` / `大` 时，背后模拟中台页面的侧栏宽度、顶栏高度、卡片内边距、栅格间距、基准字号与表格行高均有可观测的真实数值变化。
6. **样式主题联动与对比度**：切换 `幽蓝液态水滴`、`水晶玻璃`、`极光青玻`、`曜石黑玻`、`暖金香槟`、`钛空冰蓝` 时，背后中台页面与水晶球光学基调同步变化，亮色与暗色主题文字均清晰易读无低对比度问题。
7. **贴合数据中台的扩展功能与数据诚实性**：支持 6 大 v3 代表性中台视图切换、快捷命令搜索（含 `Ctrl+K`）、侧栏折叠、沉浸全屏、一键重置位置与默认样式；健康脉搏胶囊与图表/列表均显式标注「原型演示数据 · 未连接真实后端」。
