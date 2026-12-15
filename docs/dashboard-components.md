# 多主题大屏组件库

正式可复用 React + TypeScript 组件位于 `src/ui/dashboard/`。桌面端、中台与独立预览共用这套源码。`design/liquid-glass/index.html` 保存早期静态设计稿。

## 使用入口

- 桌面端：标题栏 **大屏组件**，切换至 **大屏编辑** 可按项目新建、编辑和保存大屏；打开期间保留当前场景并阻断场景快捷键及视口操作。
- 中台：登录后 **孪生应用 → 大屏组件**，选择项目后可进入大屏编辑。服务端须配置大屏验证器，否则接口返回 503。
- 独立开发预览：在项目根目录执行下方命令，访问 `http://127.0.0.1:5227/`。

```bash
npm exec -- vite --config design/liquid-glass/components.vite.config.ts
```

点击任一主题按钮，一次切换所有组件。分段选择器复用玻璃滑块，按所选主题以 180–420ms 滑移；减少动态模式下直接切换。主题、动效开关及透明度偏好使用版本化 localStorage 保存；只影响当前设备/浏览器，不修改场景文件或编辑器/中台明暗主题。存储不可用时仍可切换，会明确提示无法保存。

## 大屏编辑与当前限制

工作区支持组件配置、静态 JSON 查询、主题切换、显隐规则、组件组、变量、撤销及按版本保存。桌面提供只读历史查询和当前场景已运行的 MQTT 会话适配器；实时查询要求场景、绑定、设备与字段参数匹配，不会自动启动连接或录制，模拟会话尚未接入该适配器。历史范围为 UTC 毫秒半开区间，结果包含覆盖信息和截断标记。

中台大屏接口依赖 `TWIN_DASHBOARD_VALIDATOR_SCRIPT` 指向使用 `node platform/dashboard-validator/build.mjs` 构建的验证器；未配置时拒绝访问。目前中台校验器仅接受不含外部资源引用的静态配置。中台业务查询、实时、告警、受控 HTTP 和命令服务尚未接入；设备控制不可执行。未知组件版本只拒绝覆盖，尚不支持只读恢复；资源引用保护、场景嵌入以及复杂数据映射仍未完成。项目大屏发布、草稿批量换肤及数据库升级已在隔离 MySQL 8.4.13 回读验证。真实设备闭环仍待联调。[隔离验收记录](../.claude/parity-integration-20261118/results.md)

## 主题

九款运行时主题为 `glacier`（冰川白玻璃）、`obsidian`（深海黑曜）、`aurora`（极光流彩）、`champagne`（香槟暖晶）、`azure`（幽蓝液态玻璃）、`droplet`（晶露液态水滴）、`airGlassCyan`（全息无界）、`airGlassLight`（晶魄空灵）和 `titaniumIceBlue`（钛银 · 冰蓝）。首次使用默认幽蓝，已有有效偏好优先。

幽蓝保留 4.5% 浅蓝底色、2px 轻模糊及 3px 抛光倒角环带。晶露液态水滴（`droplet`）采用 2.8% 超清纯水透明基底、1.5px 轻模糊、3.5px 表面张力弯月面（亮白顶弧 + 深海全反射暗槽 + 底部青色焦散池）、卡片底面外部焦散投射光斑及四级 3D 光学凝露水珠，并内置表面张力呼吸、边沿水珠滑落水痕、指针双极凸透镜追光与触水涟漪、液滴胶囊拉丝回弹、数据液脉流光与末端同心水环五重动态效果。所有材质由局部 CSS 变量控制，支持减少动态效果、实色模式和不支持 `backdrop-filter` 时的实色回退。它是浏览器视觉模拟，不是物理光学折射。

## 接入示例

```tsx
import { useState } from 'react';
import { DashboardSurface, DashboardThemeSwitcher, MetricCard, TrendChart } from './src/ui/dashboard/components';
import type { DashboardThemeId } from './src/ui/dashboard/themes';

export function OperationsDashboard() {
  const [theme, setTheme] = useState<DashboardThemeId>('azure');
  return <>
    <DashboardThemeSwitcher value={theme} onChange={setTheme} />
    <DashboardSurface theme={theme}>
      <MetricCard title="在线设备" value={1286} unit="台" />
      <TrendChart title="数据接入量" unit="万条" data={[
        { label: '09:00', value: 38 },
        { label: '10:00', value: null },
        { label: '11:00', value: 54 },
      ]} />
    </DashboardSurface>
  </>;
}
```

以上路径以项目根目录中的调用文件为例，实际使用时按调用文件位置调整。需要本机持久化时可使用 `useDashboardPreferences`，将 `preferences` 和 `update` 绑定到上述受控组件；组件本身不强制写入存储。

### 组件接口

| 组件 | 主要属性 |
| --- | --- |
| `DashboardSurface` | `theme`、`motion`、`transparency`、`background`；作用域内整套组件统一换肤 |
| `DashboardThemeSwitcher` | `value`、`onChange`、`disabled`；每个注册主题对应一个按钮，支持键盘切换 |
| `GlassPanel` | `title`、`extra`、`children`、`className`；复用玻璃容器 |
| `DashboardHeader` | `title`、`subtitle`、`extra` |
| `MetricCard` | `title`、`value`、`unit`、`description`、`change` |
| `TrendChart` | `title`、`data: { label, value }[]`、`unit`、`description` |
| `RankingList` | `title`、`items: { id, label, value }[]`、`unit`；按数值降序显示 |
| `ProgressGauge` | `title`、`value`、`total`、`unit`、`description` |
| `StatusBadge` | `status: success / warning / error / info / offline`，可传入业务文字 |
| `DashboardText` | `title`、`children`、`extra` |
| `SegmentedControl` | `label`、`value`、`options`、`onChange`、`disabled` |

指标、趋势、排行与进度共同支持 `state: ready / loading / empty / error`、`error` 文案和 `onRetry`。`null` 或无有效观测不会伪装成零；趋势缺失观测处断线，包含键盘/指针提示与完整数据表。排行拒绝非有限值与负值；进度拒绝无效总量，超过目标时保留实际百分比，图形最大填满。

`DashboardSurface background="transparent"` 可取消示例背景，叠加调用方的场景；需要调用方保证背景与文字的对比度，必要时关闭透明度。多个主题容器可共存，CSS 不修改全局页面主题。

## 扩展组件目录

组件库现按调研清单提供 63 项目录，支持分类、名称或编号搜索。每项的示例可随上方多主题切换；目录里的数据、告警、地图与设备标记仅为明确标注的示例。涉及真实业务的组件接收调用方提供的数据和回调，本组件库不创建实时连接，也不提供生产发布服务。

扩展 API：

- `src/ui/dashboard/extended-charts.tsx`：组合指标、仪表、条形/液位/温度/电量/信号、翻牌器、多序列曲线、面积和堆叠面积、柱状和分组柱状、饼/环、散点/气泡、热力、雷达、漏斗、桑基、拓扑、树/矩形树、状态时间线、直方图和箱线图。所有图表支持数据状态和数据表；空值不当作零。桑基节点列由调用方指定，不自动验证流量守恒；矩形树以叶节点条带表示。
- `src/ui/dashboard/extended-widgets.tsx`：属性和数据表、轮播表、告警/事件/工单、图片、视频、时间范围与时间轴、筛选、设备开关和参数控制、弹窗/抽屉以及状态反馈。图片及视频需由调用方提供可访问的资源；视频使用浏览器原生能力，不直接支持 HLS/DASH。控制组件需要调用方提供具备鉴权的异步命令函数；提交成功不等于设备状态已改变，界面显示的当前状态仍由调用方维护。
- `src/ui/dashboard/extended-spatial.tsx`：场景视窗与投影标记、图层控制、设备详情、巡检时间控制、GeoJSON 地图及点位聚合/路线/热度、经纬度边界地球。场景由宿主提供并维护生命周期；点位屏幕投影和业务绑定由宿主负责。地球不提供在线影像或外部 GIS 服务，聚合采用传入投影坐标的固定半径。巡检时间轴只发出控制意图，不能声称底层引擎支持任意时刻定位。
- `src/ui/dashboard/linkage.tsx`：按稳定业务实体 ID 在同一 `DashboardLinkProvider` 内共享选择；应用仍须负责项目隔离、获取数据与权限。

图表分类色与主题外观分离：蓝、橙、青、黄使用固定色槽，避免主题切换或筛选改变实体颜色。多系列组件最多四个系列；曲线、堆叠面积与分组柱支持显式 `labels` 确定类别顺序，无法安全推断时会提示调用方提供完整顺序。调用方可通过 `colors` 为系列 ID 指定稳定色槽；气泡图最多三个系列且仅使用 1–3 色槽。浅色表面及幽蓝部分颜色对比存在警告，需保留数据表或文字标签；透明材质叠加任意背景时，调用方需再次确认实际对比度。

## 范围

组件接收调用方传入的真实数据，不绑定网络协议。组件库页面为明确标记的示例数据，提供时间范围和数据状态演示；这不等于已实现大屏编排、设备绑定、后端保存或发布。当前任务未改变这些功能的既有实现范围。
