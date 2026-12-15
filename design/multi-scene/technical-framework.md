# Twin Studio 技术框架设计

> **状态：设计方案，尚未搭建应用。** 本文在已完成的 [多场景实现设计](implementation-design.md) 和 [双主题 UI 设计](index.html) 基础上，结合 GitHub 示例收敛代码结构与技术边界。项目、场景和资源的完整业务规则仍以实现设计文档为准。
>
> **已确定：**React + TypeScript + Three.js + Electron；一个项目支持多个场景；UI 提供明亮与暗黑两套主题。
>
> **强制复用原则：**凡 Three.js 核心或官方 `three/addons` 已满足需求，必须直接使用官方实现，不自行重写同等的渲染、模型解析、相机控制、拾取、变换控件、数学或天空算法。应用只负责必要的业务编排、配置、状态同步与生命周期；官方未覆盖的项目管理、持久化及外部系统接入需另行实现或选择合规依赖。
>
> Three 官方仓库的 `editor/` 是示例应用源码，不等同于 npm 公开的 `three/addons`；可在核对依赖、授权与本项目契约后复用其适用代码，不得声称它是可直接导入的稳定 addon。

## 1. GitHub 示例带来的结论

以下是本次实际查看的代码或文档；它们为不同问题提供参考，并不意味着应把某个项目整体复制为本项目。

| 示例与固定版本 | 实际看到的内容 | 对本项目的取舍 |
|---|---|---|
| [three.js 官方编辑器](https://github.com/mrdoob/three.js/tree/f2a8adfdcbbb551c6ff029a84c58089559347f0a/editor) · [MIT](https://github.com/mrdoob/three.js/blob/f2a8adfdcbbb551c6ff029a84c58089559347f0a/LICENSE) | [`Editor.js`](https://github.com/mrdoob/three.js/blob/f2a8adfdcbbb551c6ff029a84c58089559347f0a/editor/js/Editor.js) 持有场景、对象登记、信号和历史；[`History.js`](https://github.com/mrdoob/three.js/blob/f2a8adfdcbbb551c6ff029a84c58089559347f0a/editor/js/History.js) 使用命令实现撤销/重做；[`Viewport.js`](https://github.com/mrdoob/three.js/blob/f2a8adfdcbbb551c6ff029a84c58089559347f0a/editor/js/Viewport.js) 连接视口、选择与变换。 | 优先评估复用示例的历史/命令，先核对它对 `Editor`、同步命令和 `Object3D` 的依赖及与场景文档的同步；它不是 React 组件，也不是 npm 公开的 addon，不能直接视为多项目系统。 |
| [electron-vite React + TS 模板](https://github.com/alex8088/quick-start/tree/c41f96894340180f52de185d4b4c1e9bd1f66fb8/packages/create-electron/playground/react-ts) · [MIT](https://github.com/alex8088/quick-start/blob/c41f96894340180f52de185d4b4c1e9bd1f66fb8/LICENSE) | 模板按 `main` / `preload` / `renderer` 分层，构建配置包含 React 插件；示例 [`main/index.ts`](https://github.com/alex8088/quick-start/blob/c41f96894340180f52de185d4b4c1e9bd1f66fb8/packages/create-electron/playground/react-ts/src/main/index.ts) 显式设置 `sandbox: false`，[preload](https://github.com/alex8088/quick-start/blob/c41f96894340180f52de185d4b4c1e9bd1f66fb8/packages/create-electron/playground/react-ts/src/preload/index.ts) 包含非隔离分支和通用 `electronAPI`。 | 参考工程入口和构建分层，但**不照搬**其示例安全配置；本项目启用隔离与沙箱，提供业务白名单接口。 |
| [Pascal Editor](https://github.com/pascalorg/editor/tree/042a42f52c75a56d8d726d25f9a4f1810ac4420c) · [根目录 MIT](https://github.com/pascalorg/editor/blob/042a42f52c75a56d8d726d25f9a4f1810ac4420c/LICENSE) | README 划分 `core`、`viewer`、`editor` 和 `nodes`，采用 React Three Fiber；[场景 store](https://github.com/pascalorg/editor/blob/042a42f52c75a56d8d726d25f9a4f1810ac4420c/packages/core/src/store/use-scene.ts) 包含节点、变更和历史逻辑。 | 借鉴“场景数据 / Viewer / 编辑器工具”分离及对象注册思想；不引入其 Next.js、WebGPU 或建筑领域模型，也不把该 store 当成桌面多项目文件系统。 |
| [MQTT.js](https://github.com/mqttjs/MQTT.js/tree/0ceae419ff0542105fa258b3ae9760798db7b44d) · [MIT](https://github.com/mqttjs/MQTT.js/blob/0ceae419ff0542105fa258b3ae9760798db7b44d/LICENSE.md) | [README](https://github.com/mqttjs/MQTT.js/blob/0ceae419ff0542105fa258b3ae9760798db7b44d/README.md) 区分 Node 与浏览器连接；浏览器使用 WebSocket。 | 桌面端可由主进程管理连接；独立 Web Viewer 使用服务方提供的 `ws://` / `wss://`，不能假定浏览器直接使用 MQTT TCP。 |
| [babylon-3d-plus](https://github.com/wy32428011/babylon-3d-plus/tree/8df21dc9b70e5c131943e29242286699540fcae8) | 用户指定的功能参考；[场景序列化](https://github.com/wy32428011/babylon-3d-plus/blob/8df21dc9b70e5c131943e29242286699540fcae8/src/editor/project/SceneSerializer.ts) 使用版本化 JSON，[项目 IPC](https://github.com/wy32428011/babylon-3d-plus/blob/8df21dc9b70e5c131943e29242286699540fcae8/electron/ipc/projectIpc.ts) 管理项目和场景入口。所看文件未证明项目内多场景管理。 | 作为功能和旧数据兼容的依据；多场景关系、新格式及 Three 适配需自行设计。该固定版本根目录未见独立 `LICENSE` 文件；若要复制代码或资源，先确认授权。 |

许可证结论仅针对列出的仓库根许可证；示例资源、子目录和传递依赖可能另有条款。实际复制、修改或发布第三方代码前，应保留适用的版权及许可证声明并核查具体文件。

## 2. 框架选型

| 层次 | 推荐方案 | 责任与边界 |
|---|---|---|
| 桌面容器 | Electron | 窗口、项目文件、原生对话框、受控子进程、桌面 MQTT。主进程不直接控制 React 或 Three 对象。 |
| 工程构建 | electron-vite + Vite；electron-builder | 分别构建 `main`、`preload` 和桌面渲染端；Viewer 使用独立 Vite 入口。打包工具负责桌面发行，不负责数据模型。 |
| 应用界面 | React + TypeScript + Ant Design | 首页、项目/场景管理、编辑器面板、对话框；以主题 token 实现两套视觉，不复制两套业务组件。 |
| UI 状态 | Zustand | 项目摘要、当前场景 ID、面板、选中 ID、异步状态等；不存放可序列化数据之外的大型 Three.js 对象。 |
| 三维引擎 | Three.js `WebGLRenderer` + 官方 addons | 直接使用官方场景、相机、模型加载、拾取与变换控制；运行核心仅做业务适配和生命周期编排，不重写已有引擎能力。编辑器和 Viewer 复用同一内核；以硬件 WebGL2 为基线，失败明确提示。 |
| 天空盒与环境照明 | Three.js `Scene.background` / `Scene.environment`，配合官方加载器与 `Sky` | 默认 HDR/EXR 全景，亦支持六面立方贴图、普通全景和程序化天空；背景可见性与环境照明独立。 |
| 数据契约 | TypeScript DTO + Zod 运行时校验 | 校验项目、场景、IPC 与导出清单；TypeScript 类型不能替代对外部 JSON 的运行时检查。 |
| 场景持久化 | 项目目录 + 版本化 JSON + 资源清单 | 便于携带与检查；文件写入由主进程负责。不把浏览器本地存储作为项目文件唯一真源。 |
| 消息与联动 | MQTT.js + 场景绑定适配层 | 桌面端连接与模拟隔离；Viewer 使用 WebSocket 接入。消息字段协议由实际设备确定。 |
| 时光回溯 | `HistorySource` + 只读回放协调器；可选 SQLite 本地记录 | 使用真实历史源或显式本地采集；场景版本、事件与状态快照独立管理，复用 Three.js 官方动画/数学能力。 |
| 模型和数据资源 | Three GLB/glTF、环境纹理加载器；DXF 解析适配器 | 模型包、环境、天空盒、CAD、图片等统一经资产服务访问。参考项目使用 `@linkiez/dxf-renew`；其授权和目标兼容性须在选定前核实。 |
| 烘焙与发布 | 用户配置的 Blender 4+；中台适配器 | Blender 仅在烘焙时作为受控外部进程；中台 API 未提供，不能假定支持多场景事务。 |

**关于 React Three Fiber：**它是 Three.js 的 React renderer，并非替代 Three.js。Pascal 使用它是有效方案；本项目沿用之前确定的“独立 Three 引擎 + React 面板”设计，让桌面编辑器与独立 Viewer 共用同一场景运行内核。这个选择是生命周期和职责边界取舍，不是声称某种方案天然性能更好。如果将来改用 R3F，需重新明确 Canvas/引擎所有权并匹配 React 主版本，避免同时维护两套渲染循环。

**版本策略：**目前没有安装或验证任何依赖，不把示例仓库的版本误写成当前项目版本。初始化时选择相互兼容、受支持的稳定版本，锁定 Node、Electron、React、Three、TypeScript 和 addons 的具体版本，生成锁文件；Three addons 与 Three 使用同一版本。Electron/Chromium 的 GPU 和目标 Windows 环境在真正开发时核实。

## 3. 总体架构

独立图文件：[技术架构图](technical-architecture.mmd)。

```mermaid
flowchart TB
  User[用户] --> UI[React 工作台与编辑面板]
  subgraph Renderer[Electron 渲染进程]
    UI --> App[应用控制器 / 场景切换 / 命令]
    App --> State[场景文档与 UI 状态]
    State -->|文档变更| Engine[Three 核心与官方 addons / 场景会话]
    App -->|调用官方控件 / 命令| Engine
    App --> Replay[只读回溯协调器]
    Replay -->|历史模式| Engine
    Replay -->|按场景查询| Preload
    Engine -->|选择 / 拖拽预览| App
    App <--> Preload[Preload 业务白名单]
  end
  subgraph Main[Electron 主进程]
    Project[项目与场景服务]
    Asset[资产与受控资源协议]
    Mqtt[MQTT / 本地模拟]
    History[历史数据源 / 可选本地记录]
    Export[导出 / 中台 / 迁移 / 烘焙]
  end
  Preload <--> Project
  Preload <--> Asset
  Preload <--> Mqtt
  Preload <--> History
  Preload <--> Export
  Project <--> Files[(项目目录：多场景与资源)]
  Asset <--> Files
  Engine -->|受控资源 URL| Asset
  Mqtt <--> Broker[MQTT Broker]
  Mqtt -->|设备数据按授权记录 / 模拟单独启用| History
  History <--> HistoryData[(历史库 / 场景版本)]
  History <--> HistoryAPI[授权历史服务]
  Export --> Package[多场景 Viewer 包]
  Export <--> Platform[数据中台]
  Package --> Viewer[浏览器只读 Viewer]
  Viewer -->|WS / WSS| Broker
  Viewer -->|授权 HTTPS| HistoryAPI
  OfflineHistory[(用户显式导出的离线历史包)] --> Viewer
```

### 3.1 模块依赖方向

```text
React 页面 / 功能模块 ──► 应用控制器 ──► 场景契约与命令
                 │                    │
                 └──► Three 运行核心 ──┘
主进程服务 ──► 场景契约 / IPC DTO
Web Viewer ──► Three 运行核心 + 场景契约
```

- 场景契约不导入 React、Electron、DOM 或 Three；可以同时被主进程、桌面渲染端和 Viewer 使用。
- Three 运行核心依赖场景契约和 Three，不依赖 Electron、preload 或 React；资源地址由外部 `AssetResolver` 注入。
- 编辑器工具和 UI 可以依赖运行核心；Viewer 不依赖编辑器工具、桌面 IPC 或写入服务。
- 主进程负责持久化与外部服务；渲染进程通过 preload 使用业务接口，不直接 import `node:fs`、`electron` 或主进程实现。

## 4. 建议工程目录

下列路径是在 electron-vite 示例分层上提出的**目标结构**，并非项目现有代码；前一份实现设计中的目录示意按相同逻辑模块理解即可。

```text
项目根目录/
  electron.vite.config.ts
  electron-builder.yml
  vite.viewer.config.ts
  package.json
  src/
    main/
      index.ts                # 窗口、协议、服务装配
      ipc/                    # 按业务注册与校验 IPC
      services/
        project/ scene/ asset/ history/ export/ platform/ mqtt/ bake/ migration/
    preload/
      index.ts                # contextBridge 白名单
    renderer/
      index.html
      src/
        app/                  # 路由、布局、主题、服务注入
        features/             # projects、scenes、assets、editor、history、lighting、mqtt、export
        stores/               # UI 状态与当前场景摘要
        editor/               # 命令调度、工具控制器、编辑会话
    shared/
      contracts/              # DTO、错误码、跨进程接口
      schema/                 # Zod 校验与版本迁移
      document/               # 项目/场景纯数据和命令协议
    engine/
      runtime/                # 场景会话、渲染器、相机和对象注册
      loaders/                # 模型、环境及 CAD 适配
      environment/            # 天空背景、环境照明与 PMREM 生命周期
      resources/              # 资源解析、引用计数和释放
      interaction/            # 选择、拾取、变换预览
    viewer/
      index.html
      main.ts                 # 只读 Viewer 入口
```

内部可以提供对象类型、工具、序列化器的注册表，以便按功能拆分；这只是内部扩展点，**不等于**承诺开放第三方插件系统。

## 5. 项目、多场景与资源模型

使用上一份实现设计中的 `ProjectDocument`、`SceneDocument` 和 `AssetManifest` 作为业务真源；核心关系：

```text
一个 Project → 零个或多个 Scene
一个 Project → 一个资源清单 → 多个场景可共同引用的 Asset
一个 Scene   → 自己的对象、视角、灯光、环境实例和 MQTT 配置
```

- `project.json` 负责项目 ID、场景索引、场景显示名、排序、启动场景 ID 和资源清单路径；`scenes/<sceneId>/scene.json` 保存场景内容。名称变更不改变 ID 或文件路径。
- `SceneDocument` 存放可持久化纯数据；Three `Object3D` 是根据文档建立的运行态投影，不作为业务 JSON 的真源。
- 层级文件夹用于组织、显隐和锁定，不自动形成持久父子变换；与 GLB 模型内部的真实父子节点关系分开。
- 共享资源持久引用与 GPU 运行态引用是两回事：前者用于分析哪些场景依赖资源，后者用于判断何时释放纹理、材质和几何体；不因关闭一个场景自动删除资源文件。
- 场景引用用 `assetId`，资源实体与实例参数分离。替换资源前列出受影响场景；重复内容可在物理文件层去重，但不自动合并不同资源 ID。
- 项目可无场景、启动场景可为空；编辑器预览当前场景，项目级 Viewer 默认入口可由用户设置。导出入口必须包含在本次所选场景中。

具体示例 JSON、名称校验、旧数据映射和文件事务见 [实现设计 §§4–5、10](implementation-design.md)。

## 6. 编辑器运行方式

### 6.1 一次对象变换的数据流

```text
官方 TransformControls 的 mouseDown：记录拖拽开始状态
       ↓
官方控件 objectChange：更新 Three 对象预览；不在每帧写入场景文档
       ↓
mouseUp：把一次实际变换提交到场景会话的业务历史
       ↓
业务适配层在命令提交、撤销或重做后同步 SceneDocument 和 UI 摘要
```

- **不能重写官方控件：**相机操作、射线拾取、变换坐标轴和 Three 数学运算使用官方核心或 addons；业务层只绑定事件、处理场景 ID、锁定规则和数据同步。
- **业务历史：**软件自主开发，不以参考项目或官方编辑器示例源码为前提；场景内编辑统一记录文档变更，提交、撤销和重做时保持运行对象与业务文档同步。
- **多选变换：**使用 Three.js `Group`、`Box3`、`Vector3`、`Quaternion` 与官方 `TransformControls` 构建世界坐标代理枢轴，不改变成员父级；遵守文件夹显隐和锁定规则，不提供群组缩放。
- **一致性边界：**每次拖拽作为一条历史记录；加载或应用失败时保留原状态，场景切换后清理旧会话历史和运行对象引用。
- 单次拖拽作为一项撤销；历史属于当前场景会话，关闭会话时清理对旧对象的引用。对象注册表可用 `Map<entityId, Object3D>` 连接业务 ID 与运行对象；React 只订阅必要摘要，不驱动逐帧动画。

### 6.2 切换场景的所有权

1. `SceneSwitchCoordinator` 按顺序处理保存、放弃或取消；准备目标文档与必需资源前不销毁当前会话。
2. 用户选择放弃时，仅在目标切换成功后才丢弃旧的未保存数据。目标格式、路径、资源或内存预算失败时保留旧文档并说明原因。
3. 新会话准备好后提交切换；停止旧场景的 MQTT、模拟、工具和监听，再释放其运行对象和不再使用的资源。异步消息及加载回调使用项目、场景和会话 ID，旧结果不得写入新场景。
4. WebGL 上下文丢失属于更严重的异常：提示用户并尝试按当前文档恢复，不能承诺所有 GPU 对象仍可用。

### 6.3 Three.js 天空盒与环境照明

Three.js 本身提供天空背景的实现，不需要使用 Babylon.js 的天空盒组件：

| 实现方式 | Three.js API | 适用与限制 |
|---|---|---|
| 六面立方贴图 | `CubeTextureLoader` / `HDRCubeTextureLoader` + `Scene.background` | 按 `+X、-X、+Y、-Y、+Z、-Z` 加载六张图片；普通图片用前者，六面 `.hdr` 可用官方后者。需要核验来源与 Three.js 坐标约定。 |
| 360° 等距柱状全景 | `TextureLoader` / `HDRLoader` / `EXRLoader` + `EquirectangularReflectionMapping` | 单张 JPG/PNG 或 HDR/EXR 全景，可同时作为可见背景和物理材质环境贴图；HDR/EXR 更适合需要高动态范围照明的场景。 |
| 程序化天空 | `three/addons/objects/Sky.js` | `Sky` 是可调大气和太阳方向的着色网格，不依赖六张图片；它不会自动创建太阳灯或环境照明。 |

纯色 `Scene.background = new THREE.Color(...)` 可用于无天空资源时的背景，但不是贴图天空盒。`CubeCamera` 常用于实时反射采集，不等同于普通天空盒，而且更新会增加渲染工作量。全景、立方贴图和程序天空已由官方覆盖，不自行重写球/立方体天空网格或天空着色器。

**本项目选择：**默认提供 HDR/EXR 全景天空，亦支持 JPG/PNG 全景、六面立方贴图与程序化 `Sky`。项目统一管理贴图文件，场景各自保存来源和参数；背景与环境照明可选择同一资源、不同资源或关闭照明。程序化天空是可选类型，不默认改变场景太阳光。

每个 `SceneSession` 使用 `SkyboxController` 管理该场景的设置；底层 `RendererEnvironmentService` 按渲染器管理 PMREM 和共享资源。核心流程：

1. 通过 `AssetResolver` 取得受控资源 URL；先异步加载并校验新天空，成功后才替换当前背景。过期请求及失败结果释放自身引用，不影响其他场景。
2. 全景纹理设置 `EquirectangularReflectionMapping`。普通色彩图标记 `SRGBColorSpace`；HDR/EXR 保持加载器的线性色彩空间。EXR 若使用其他原色空间或非线性编码，需显式转换或提示。
3. `scene.background` 控制可见天空，`scene.environment` 独立控制物理材质的环境贴图。背景隐藏时仍可保留环境照明；材质自带 `envMap` 时不被 `scene.environment` 覆盖。背景和环境各自的旋转/强度分别设置，界面角度转为 API 所需弧度。
4. 在本方案的 `WebGLRenderer` 路径下，所查版本会为标准/物理材质使用的原始全景或立方环境纹理进行内部 PMREM 预过滤和缓存。程序天空需要生成环境照明时，使用仅含天空的临时 `Scene` 调用 `PMREMGenerator.fromScene`；不要每帧重复生成，并在无引用后释放手动创建的渲染目标。
5. 源纹理、手动 PMREM 结果和生成器按所有权分别管理；切换场景不得释放仍被其他场景使用的资源。Viewer 包含所需天空源文件和程序参数，运行时重建 GPU 缓存。

以下仅展示 HDR 全景的最小思路；完整实现仍需资源校验、取消、错误和生命周期管理：

```ts
import * as THREE from 'three';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';

const texture = await new HDRLoader().loadAsync(assetUrl);
texture.mapping = THREE.EquirectangularReflectionMapping;
scene.background = texture;
scene.environment = texture;
```

在所查的 Three.js 版本中 `RGBELoader` 已标记为 r180 起弃用，推荐 `HDRLoader`；项目具体版本尚未锁定，实际实现时以锁定版本的 API 为准。更完整的场景配置、可见性、烘焙失效及释放规则见 [实现设计 §4.5、§7.1](implementation-design.md)。现有 UI 静态图主要展示 HDR/EXR，未在本次更新；实现相应页面时需补充天空类型、六面输入和程序天空参数。

官方依据：[Scene](https://threejs.org/docs/pages/Scene.html)、[CubeTextureLoader](https://github.com/mrdoob/three.js/blob/f2a8adfdcbbb551c6ff029a84c58089559347f0a/src/loaders/CubeTextureLoader.js)、[HDRLoader](https://github.com/mrdoob/three.js/blob/f2a8adfdcbbb551c6ff029a84c58089559347f0a/examples/jsm/loaders/HDRLoader.js)、[HDRCubeTextureLoader](https://github.com/mrdoob/three.js/blob/f2a8adfdcbbb551c6ff029a84c58089559347f0a/examples/jsm/loaders/HDRCubeTextureLoader.js)、[EXRLoader](https://github.com/mrdoob/three.js/blob/f2a8adfdcbbb551c6ff029a84c58089559347f0a/examples/jsm/loaders/EXRLoader.js)、[Sky](https://github.com/mrdoob/three.js/blob/f2a8adfdcbbb551c6ff029a84c58089559347f0a/examples/jsm/objects/Sky.js)、[PMREMGenerator](https://threejs.org/docs/pages/PMREMGenerator.html)、[WebGL 环境处理](https://github.com/mrdoob/three.js/blob/f2a8adfdcbbb551c6ff029a84c58089559347f0a/src/renderers/webgl/WebGLEnvironments.js)。

### 6.4 Three.js 官方能力与应用职责对照

以下路径核对自官方提交 [`f2a8adf`](https://github.com/mrdoob/three.js/tree/f2a8adfdcbbb551c6ff029a84c58089559347f0a)，其包版本为 `0.186.0`；这**不是**当前项目已安装的版本。开发时以实际锁定版本为准，`three` 和 `three/addons` 必须来自同一个包实例和版本。

| 需求 | 必须优先复用的 Three.js 能力 | 本项目仅负责 |
|---|---|---|
| 渲染和相机 | `WebGLRenderer`、`Scene`、`PerspectiveCamera` / `OrthographicCamera`、`setAnimationLoop` | 页面挂载、画布尺寸同步、会话和资源生命周期；不自写渲染器、投影或动画循环引擎。 |
| 相机操作 | [`OrbitControls`](https://github.com/mrdoob/three.js/blob/f2a8adfdcbbb551c6ff029a84c58089559347f0a/examples/jsm/controls/OrbitControls.js) | 配置旋转、缩放、平移及与编辑工具的交互；不重写轨道控制。 |
| 拾取与变换 | `Raycaster`、[`TransformControls`](https://github.com/mrdoob/three.js/blob/f2a8adfdcbbb551c6ff029a84c58089559347f0a/examples/jsm/controls/TransformControls.js) | 选择/锁定规则和文档同步；不重写射线求交或变换操纵器。所查版本通过 `getHelper()` 将控件的可视辅助对象加入场景。 |
| 多选与辅助 | `Vector3`、`Quaternion`、`Box3`、`Matrix4`、`MathUtils`、`GridHelper`、`AxesHelper`、`BoxHelper` / `Box3Helper`；评估官方编辑器 [`Selector.js`](https://github.com/mrdoob/three.js/blob/f2a8adfdcbbb551c6ff029a84c58089559347f0a/editor/js/Selector.js) | 编排多选、组中心和业务限制；官方 `Selector` 是依赖 `Editor` 的示例而非 addon，须验证本项目的文件夹和多选语义后复用，不自行重复实现已有数学基础。 |
| GLB/glTF | [`GLTFLoader`](https://github.com/mrdoob/three.js/blob/f2a8adfdcbbb551c6ff029a84c58089559347f0a/examples/jsm/loaders/GLTFLoader.js) | 项目导入、资源引用与单位规则；不自写 glTF 解析器。资源实际采用相应压缩时再使用 `three/addons/loaders/DRACOLoader.js`、`three/addons/loaders/KTX2Loader.js` 或 `three/addons/libs/meshopt_decoder.module.js`。 |
| 同资源实例 | `InstancedMesh` | 仅在共享几何体和材质且业务语义允许时使用官方实例化；应用处理 `instanceId` 与场景实体的对应关系，不自行重写 GPU 实例化。 |
| 天空与 IBL | `TextureLoader`、`CubeTextureLoader`、`HDRLoader`、`HDRCubeTextureLoader`、`EXRLoader`、`Sky`、`PMREMGenerator` | 资源来源、参数持久化、背景/照明切换和释放；不重写天空映射、天空着色或环境预过滤。详见 §6.3。 |
| 灯光与材质 | 官方灯光、`MeshStandardMaterial` / `MeshPhysicalMaterial` | UI 参数、分类与场景规则；不重写已有光照。`RectAreaLight` 使用 WebGL 时按官方要求调用 [`RectAreaLightUniformsLib.init()`](https://github.com/mrdoob/three.js/blob/f2a8adfdcbbb551c6ff029a84c58089559347f0a/examples/jsm/lights/RectAreaLightUniformsLib.js)，且不支持阴影。 |
| POI 标签 | [`CSS2DRenderer` / `CSS2DObject`](https://github.com/mrdoob/three.js/blob/f2a8adfdcbbb551c6ff029a84c58089559347f0a/examples/jsm/renderers/CSS2DRenderer.js)；需要几何遮挡判断时使用 `Raycaster` | 标签 DOM、业务事件、数据绑定与清理；不自写投影。该版本文档注明浏览器和显示缩放 100% 的限制，目标 Windows DPI 兼容性需确认。 |
| glTF / Three JSON | 官方 [`GLTFExporter`](https://github.com/mrdoob/three.js/blob/f2a8adfdcbbb551c6ff029a84c58089559347f0a/examples/jsm/exporters/GLTFExporter.js)、`Object3D.toJSON()` / `ObjectLoader` | 根据实际格式调用官方导入导出，并处理文件落盘及能力提示；glTF 默认只导出可见对象，着色器等并非全部可往返。它们不代替项目清单、多场景引用或 Viewer 打包。 |
| 模型已有动画与历史轨道 | `AnimationMixer`、官方关键帧轨道、`Vector3` / `Quaternion`、`Timer` | 应用负责历史事件/快照与质量语义；官方动画不自动提供业务回溯，也不因此扩大为通用动画时间轴产品功能。 |

例如，相机和对象变换直接接入官方控件（代码仅示意，生命周期和业务事件仍需按场景会话管理）：

```ts
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';

const orbit = new OrbitControls(camera, renderer.domElement);
const transform = new TransformControls(camera, renderer.domElement);
scene.add(transform.getHelper());
```

使用压缩模型时，`KTX2Loader` 须在加载前调用 `detectSupport(renderer)`；Draco、Basis、Meshopt 等所需解码资源应随产品可用，并分别核查其版本及许可。不要复制官方 loader、控件、材质、着色器或解码逻辑另写同等实现。异步加载是否支持主动中止以锁定版本 API 为准；不支持时忽略过期结果并正确释放，不伪称已取消底层请求。

**官方边界：**本次核对的 Three 核心及 [`Addons.js` 清单](https://github.com/mrdoob/three.js/blob/f2a8adfdcbbb551c6ff029a84c58089559347f0a/examples/jsm/Addons.js)中，没有发现可直接完成本项目的项目/多场景索引、业务 JSON 版本、Electron 持久化、MQTT/中台协议、DXF 项目解析、Blender 烘焙任务或 Babylon 迁移的现成组件；这不是对全部生态的穷尽性否定。这些需求需要业务编排或合规依赖，但也不应替代 Three 已提供的基础能力。Three 官方编辑器的示例源码不属于公开 `three/addons`；本项目自主实现业务历史和多选编排，不依赖其源码，也不声称复用了官方编辑器命令。

## 7. IPC、文件与安全

依据 [Electron 安全建议](https://github.com/electron/electron/blob/main/docs/tutorial/security.md)，生产窗口启用 `contextIsolation` 和与所选版本兼容的 `sandbox`，关闭 `nodeIntegration`。preload 只提供经过校验的业务方法，不暴露原始 `ipcRenderer`、通用文件访问或 IPC 事件对象。

```ts
type BridgeResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: string; message: string; retriable: boolean } };

interface DesktopBridge {
  projects: {
    open(): Promise<BridgeResult<ProjectSummary>>;
    listScenes(projectId: string): Promise<BridgeResult<SceneSummary[]>>;
    setDefaultScene(projectId: string, sceneId: string | null): Promise<BridgeResult<void>>;
  };
  scenes: {
    load(projectId: string, sceneId: string): Promise<BridgeResult<SceneDocument>>;
    save(projectId: string, sceneId: string, document: SceneDocument, expectedRevision: number): Promise<BridgeResult<void>>;
  };
  assets: {
    references(projectId: string, assetId: string): Promise<BridgeResult<SceneSummary[]>>;
  };
}
```

接口是**设计草图**；新建、复制、导入、删除、MQTT、发布和进度事件等仍须按同样原则补齐。用户选择的项目目录对应主进程管理的授权上下文；主进程验证调用来源、ID 归属、schema 与路径。避免将调用者提供的任意磁盘路径当作授权，限制导航、新窗口与外部链接，设置 CSP。

项目保存采用同目录临时文件和经过目标平台验证的替换方式；多文件新建/删除使用事务记录和可恢复步骤。大型资产由受控 `app-asset://` 协议根据资源 ID 和清单解析并流式提供，拒绝路径穿越、越界符号链接和不安全的压缩包路径。具体事务顺序及锁规则见 [实现设计 §5.3、§6](implementation-design.md)。

## 8. 功能模块与参考范围

| 功能 | 框架负责 | 应用约束 |
|---|---|---|
| 项目 / 多场景 | 清单、场景 CRUD、启动场景、隔离与事务 | 新功能，不假定参考项目已有。 |
| 场景编辑 | 视口、相机、选取、层级、变换、命令与历史 | 文件夹是组织关系；多选不伪装为已有群组缩放。 |
| 资源 | GLB/glTF、模型参数、项目共享、全景/六面/程序天空、DXF、图片 | 保留引用与单位，图表/图片按项目数据来源约束，不声称完整 CAD 或材质节点编辑。 |
| 数字孪生 | MQTT、模拟、定位/生成器、巡检、图表立标 | 消息字段、设备协议和真实中台数据由实际业务提供。 |
| 时光回溯 | 历史来源适配、场景版本、状态快照、事件查询与只读播放 | 不同项目/场景隔离；缺口和版本不可用须明示，不将历史事件发送到设备。 |
| 灯光与烘焙 | 光源、规则、对象例外、Blender 任务和产物 | Three 的光照/阴影能力与旧 Babylon 不完全相同，旧烘焙产物需验证或重新生成。 |
| Viewer / 交付 | 项目内场景选择、依赖收集、入口校验、只读 Viewer | 多场景导出与切换是本项目新增能力；无目标中台能力时不能伪报成功。 |
| 恢复 / 迁移 | 未保存保护、原文件保留、引用修复、旧格式适配报告 | 不覆盖旧项目，不把未知脚本/材质静默视为已兼容。 |

## 9. 运行、导出与中台适配

- **桌面 MQTT：**主进程中的受控服务可使用 MQTT.js 的 Node 连接能力；每个场景会话持有独立订阅，退出或切换时清理。模拟消息与真实设备数据必须区分。
- **时光回溯：**`HistorySource` 提供历史范围、快照、事件与场景版本；仅在用户启用时可使用 SQLite 本地记录。回放状态与实时和编辑文档分离，进入历史模式时只将历史会话投影到 Three 场景；返回实时先重新确认数据。使用 Three 官方 `AnimationMixer`、关键帧、`Vector3` / `Quaternion` 与 `Timer`，不重写引擎动画或插值；业务事件和历史重建不由 Three 自动提供。详见 [时光回溯方案](../time-rewind/implementation-design.md)。
- **Web Viewer：**构建为独立静态站点，复用 `shared` 契约和 `engine/runtime`，通过 HTTP/HTTPS 加载导出资源；浏览器 MQTT 只使用服务支持的 WS/WSS。历史回溯需授权的历史接口，或用户显式导出的离线历史包；不能读取桌面本地历史库。凭据不写入项目或导出包。
- **多场景导出：**以一致性快照收集所选场景和其依赖；项目资源按内容去重，保留资源 ID 映射。临时指定的导出启动场景必须被选中，且不改变项目默认值。
- **中台：**由 `DataPlatformAdapter` 封装登录、项目/场景、资源上传、发布及能力查询。接口、认证和多场景事务未获证实；不支持多场景时阻止发布并说明，不静默降级或覆盖。
- **旧项目：**通过独立 `LegacyImporter` 只读预检、转换到新项目副本并出报告。旧 `components.transform` 的旋转单位、轴/手性和具体版本支持范围尚需实际源代码与样例确认，不能直接照搬 Babylon 变换给 Three。

## 10. 实施顺序和完成边界

1. **基础骨架：**初始化 electron-vite React/TS 三进程入口，建立受限 preload、主题、共享 schema、独立 Viewer 构建入口；锁定经验证的依赖版本。
2. **项目与场景核心：**项目目录服务、多场景清单、场景 CRUD、启动场景、未保存保护、项目锁和可靠保存；先实现完整数据链路，再让 UI 调用真实服务。
3. **编辑器内核：**Three 场景会话、模型/资源、对象注册、命令、层级、选择与变换、撤销重做；确保每个场景的文档、历史和运行态隔离。
4. **参考功能落地：**环境/天空盒/DXF、参数化模型、POI/图表、灯光和烘焙，逐项对照参考项目功能与可用数据格式。
5. **实时与交付：**场景级 MQTT、模拟、时光回溯、Viewer 切换、多场景导出、中台适配和旧项目迁移；外部协议不可用时保留明确的不可用状态，不以模拟替代真实集成。

完成标准：同一项目能创建并恢复多个场景；共享资源与独立场景配置正确；切换失败和未保存状态不丢失数据；所选场景能导出为可切换的 Viewer；有真实历史源时可按场景只读回放并标识缺口及版本限制；参考项目已确认功能逐项具备对应实现；真实中台和设备功能只有在其接口、授权和协议可用时才标记成功。现阶段未运行示例项目，也未验证其性能或在本机的兼容性。

### 仍需确认的外部资料

- 数据中台的项目/场景模型、认证、资源上传、发布事务及多场景能力。
- MQTT Broker、主题、消息结构、认证及 Viewer 的 WebSocket 接入方式。
- 历史数据源、时间精度、场景版本及绑定历史、数据权限、保留周期和离线回放需求。
- 旧项目真实文件、支持版本、坐标/旋转约定，以及需保留的自定义模型脚本、材质和烘焙效果。
