# 默认模型来源与使用边界

编辑器“资源 → 默认模型”提供 9 个离线 GLB 模型及真实渲染缩略图。模型、贴图、原始许可证和来源 manifest 共约 1.40 MB，缩略图约 0.34 MB。应用运行时不访问以下外部地址。

## 数字孪生参考

仅参考以下项目的场景用途和单体分类，没有复制其中许可不明确的模型或业务代码：

- [anyone-yuren/degital-twin-3d](https://github.com/anyone-yuren/degital-twin-3d/tree/6628c0b3ebe526121982617dd53d07aae9db839f)：智能仓储，借鉴设备、货物和建筑组合的组织方式。
- [lhpCode/three3d](https://github.com/lhpCode/three3d/tree/f23d975a22d2c9758def77d336c6d6cda0e30646)：工业园区、车间及设备定位，借鉴厂房、设施和设备的单体分类。

仓库代码的 MIT 等许可不能自动证明其中每个模型的授权。因此实际默认资产选用下面具有独立 CC0 声明的素材。

## 随应用分发的模型

| 模型库名称 | 分类 | 原始文件 | 作者 / 素材包 |
|---|---|---|---|
| 工业机械臂 | 工厂设备 | `factory/robot-arm-a.glb` | Kenney / Conveyor Kit 2.1 |
| 直线输送带 | 工厂设备 | `factory/conveyor.glb` | Kenney / Conveyor Kit 2.1 |
| 货物扫描门 | 仓储物流 | `factory/scanner-high.glb` | Kenney / Conveyor Kit 2.1 |
| 仓储货箱 | 仓储物流 | `factory/box-large.glb` | Kenney / Conveyor Kit 2.1 |
| 工业厂房 A | 工业园区 | `campus/building-a.glb` | Kenney / City Kit Industrial 1.0 |
| 工业厂房 B | 工业园区 | `campus/building-d.glb` | Kenney / City Kit Industrial 1.0 |
| 工业储罐 | 工业园区 | `campus/detail-tank.glb` | Kenney / City Kit Industrial 1.0 |
| 工业烟囱 | 工业园区 | `campus/chimney-large.glb` | Kenney / City Kit Industrial 1.0 |
| 42U 服务器机柜 | 数据机房 | `datacenter/server-rack-light.glb` | Grab3D / Server Rack，轻量版 |

### Kenney Conveyor Kit 2.1

- 作者官网：[Factory Kit / 原 Conveyor Kit](https://kenney.nl/assets/conveyor-kit)。
- 下载镜像：[sakkaku-dev/godot-prototyping](https://github.com/sakkaku-dev/godot-prototyping/tree/aec877cb1e7b5f0ccc99daa6def82c1eddc573c6/assets/Conveyor%20Kit)，固定提交 `aec877cb1e7b5f0ccc99daa6def82c1eddc573c6`。
- 模型位于 `Models/GLB format/`，依赖同目录下的 `Textures/colormap.png`。
- [原始许可证](../resources/default-models/factory/License.txt)明确 `Created/distributed by Kenney`、`Creative Commons Zero, CC0`、允许个人、教育和商业使用，署名非强制。

### Kenney City Kit Industrial 1.0

- 作者官网：[City Kit Industrial](https://kenney.nl/assets/city-kit-industrial)。
- 下载镜像：[AetherRadar/operation-steel-tide](https://github.com/AetherRadar/operation-steel-tide/tree/d6a33b932e00fb9016dea407eca3f909aeaf2dcb/assets/models/kenney_city_kit_industrial)，固定提交 `d6a33b932e00fb9016dea407eca3f909aeaf2dcb`。
- 模型依赖该包自身的 `Textures/colormap.png`，与 Conveyor Kit 的同名贴图不同，不可互换。
- [原始许可证](../resources/default-models/campus/License.txt)同样明确 Kenney、CC0、允许商业使用和非强制署名。

### Grab3D Server Rack

- [原模型页面](https://grab3d.com/models/electronics/server-rack/)、[实际下载文件](https://grab3d.com/dl/server-rack/server-rack-light.glb)。
- [原始许可证](../resources/default-models/datacenter/LICENSE.txt)为 CC0-1.0；[来源 manifest](../resources/default-models/datacenter/manifest.json)记录作者、约 14,851 个三角形、1K 贴图及约 0.60 × 1.065 × 2.00 米的原始尺寸。
- 贴图内嵌，无文字或商标。原许可披露：通过 Blender 脚本程序化生成，脚本由 AI 辅助编写，非生成式模型直接生成的几何或贴图。保留该披露原文。
- 此站点未提供固定提交，当前纳入版本以 GLB 的 SHA-256 `246602b854778930ea71fd612e91de6b71b809f8d31de9d261c44a94223c2139` 固定。

所有原文件于 2026-11-03 获取，均保持模型字节、节点与比例不变。CC0 的条款见 [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)。缩略图从实际模型、材质与配套贴图渲染生成，不是模型替代品。

## 使用与维护

- 拖动默认模型到视口，在释放位置创建实例；也可双击或使用“放到视口中心”。落点沿用现有表面／地面选择和包围盒底部中心对齐。
- 首次使用时，将模型、依赖贴图和原始许可证登记到 `assets/packages/<UUID>/`；来源、作者、目录版本及许可记录于资源 metadata。再次放置校验并复用已登记版本。
- 模型目录与 SHA-256 固定在 [`src/shared/builtin-models.ts`](../src/shared/builtin-models.ts)。主进程只接受目录 key，不能借此导入任意本机路径或网络 URL。
- 新旧项目均可使用；不在打开项目或读取资源列表时自动写入。只读项目禁止放置。同名用户资产不会覆盖；已入库资源缺失或损坏时需先诊断恢复，不会自动改写已有场景引用。
- 未使用的默认素材不进入项目或 Viewer。使用过的模型是普通项目资源，保存、历史归档、跨项目场景导入及 Viewer 导出使用既有资源依赖机制，配套贴图及许可证随文件包复制。
- 素材保留 glTF 原始比例并按标准米制读取。尤其 Kenney 的建筑和设施是风格化模型，不是实测工程尺寸；可自行调整实例缩放。机械臂、输送带是静态模型，不包含运动脚本、设备控制或实时数据。
- 更新素材时增加目录版本并更新实际摘要，创建新项目资源版本，不覆盖旧版本。源模型目录为 `resources/default-models/`，缩略图目录为 `src/renderer/public/default-model-thumbnails/`；打包配置的 `extraResources` 保证模型随应用分发，Vite 负责复制缩略图。
