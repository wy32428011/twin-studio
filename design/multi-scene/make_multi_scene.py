from pathlib import Path
import importlib.util
import json
import shutil

ROOT = Path(__file__).resolve().parent
DESIGN = ROOT.parent
BASE = DESIGN / 'full-flow' / 'make_designs.py'
spec = importlib.util.spec_from_file_location('twin_full_flow', BASE)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
original_editor = m.draw_editor
original_runtime = m.runtime
original_mqtt = m.mqtt
original_lighting = m.lighting
original_viewer_loading = m.viewer_loading

SCENES = [
    ('仓储主场景', '仓储与输送系统', '今天 14:32', 'warehouse'),
    ('装配车间', '机器人与装配线', '昨天 17:20', 'assembly'),
    ('园区全景', '厂房与道路布局', '10月26日', 'campus'),
    ('输送系统联调', '设备参数与消息联调', '10月24日', 'conveyor'),
]


def preview(x, y, w, h, kind):
    if kind == 'warehouse': m.thumbnail(x, y, w, h)
    else: m.miniature(x, y, w, h, kind)


def project_home(theme, empty=False):
    p = m.p
    m.titlebar(theme)
    m.rect(0, 40, 244, 1012, p['nav'])
    m.line(244, 40, 244, 1052)
    m.text(26, 95, '工作空间', 15, p['text'], 650)
    m.rect(12, 124, 220, 46, p['tint'], 6)
    m.rect(0, 124, 3, 46, p['primary'])
    for y, ico, label, selected in [(138, 'home', '项目工作台', True), (196, 'folder', '本地项目', False), (254, 'grid', '中台项目', False)]:
        m.icon(ico, 28, y, p['accent'] if selected else p['muted'], 1.05)
        m.text(61, y + 17, label, 15, p['accent'] if selected else p['muted'], 600 if selected else 450)
    m.line(25, 914, 218, 914)
    m.icon('settings', 28, 964, p['muted'], 1.1)
    m.text(61, 981, '设置', 15, p['muted'])
    m.text(284, 76, '工作空间  /  项目工作台', 13, p['muted'])
    m.text(284, 125, '项目工作台', 30, p['text'], 700)
    m.text(284, 160, '管理项目；每个项目可以包含多个场景。', 15, p['muted'])
    m.btn(1518, 100, 171, '新建项目', 'plus', True, 44)
    m.btn(1704, 100, 176, '打开项目', 'folder', False, 44)
    if empty:
        m.rect(284, 195, 1596, 520, p['panel'], 8, p['line'])
        m.icon('cube', 1044, 320, p['accent'], 3.5)
        m.text(1080, 427, '还没有项目', 22, p['text'], 650, 'text-anchor="middle"')
        m.text(1080, 463, '新建或打开项目后，可以在项目内创建多个场景。', 14, p['muted'], 400, 'text-anchor="middle"')
        m.btn(919, 500, 150, '新建项目', 'plus', True)
        m.btn(1082, 500, 151, '打开项目', 'folder')
    else:
        m.rect(284, 195, 1596, 370, p['panel'], 8, p['line'])
        m.text(308, 228, '最近打开的项目', 16, p['text'], 650)
        preview(308, 245, 984, 298, 'warehouse')
        m.text(1324, 288, '智能分拣中心', 25, p['text'], 700)
        m.pill(1545, 268, 88, '本地项目')
        m.text(1324, 325, '项目包含 4 个场景，使用同一项目资源库。', 14, p['muted'])
        m.line(1324, 345, 1854, 345)
        m.text(1324, 381, '启动场景', 13, p['muted'])
        m.text(1438, 381, '仓储主场景', 14, p['text'])
        m.text(1324, 422, '上次编辑', 13, p['muted'])
        m.text(1438, 422, '装配车间   ·   今天 14:32', 13, p['text'])
        m.btn(1324, 470, 330, '打开项目', 'folder', True, 46)
        m.text(1324, 535, '打开项目后进入场景列表。', 12, p['muted'])
        m.text(284, 618, '最近项目', 20, p['text'], 650)
        m.text(430, 618, '全部', 14, p['accent'], 600)
        m.text(501, 618, '本地', 14, p['muted'])
        m.text(566, 618, '中台', 14, p['muted'])
        m.rect(427, 632, 31, 2, p['primary'])
        m.field(1438, 590, 260, '搜索项目名称')
        m.btn(1712, 590, 168, '最近编辑', 'settings')
        project_names = ['智能分拣中心', '生产运营中心', '园区数字工厂', '物流实验项目']
        project_kinds = ['warehouse', 'assembly', 'campus', 'conveyor']
        for i, name in enumerate(project_names):
            x = 284 + 404 * i
            m.rect(x, 660, 384, 265, p['panel'], 7, p['line'])
            preview(x + 1, 661, 382, 175, project_kinds[i])
            m.text(x + 18, 866, name, 15, p['text'], 600)
            m.pill(x + 198, 847, 55, '中台' if i == 2 else '本地', 'blue' if i == 2 else 'neutral')
            m.text(x + 18, 901, f'{[4, 3, 2, 1][i]} 个场景    ·    {["今天 14:32", "昨天 17:20", "10月26日", "10月24日"][i]}', 12, p['muted'])
            m.text(x + 360, 866, '···', 20, p['muted'], 650, 'text-anchor="middle"')
        m.rect(284, 950, 1596, 69, p['panel'], 6, p['line'])
        m.icon('folder', 307, 972, p['accent'], 1)
        m.text(340, 979, '已有项目？', 14, p['text'], 650)
        m.text(340, 1002, '打开项目目录，查看其中的所有场景。', 12, p['muted'])
        m.btn(1700, 964, 160, '选择项目')
    m.status('项目工作台')


def project_detail(theme):
    p = m.p
    m.titlebar(theme)
    m.rect(0, 40, 244, 1012, p['nav'])
    m.line(244, 40, 244, 1052)
    m.icon('home', 25, 66, p['muted'], .95)
    m.text(56, 82, '返回项目工作台', 14, p['muted'])
    m.line(25, 104, 219, 104)
    m.text(25, 140, '智能分拣中心', 15, p['text'], 650)
    m.text(25, 165, '本地项目', 12, p['muted'])
    m.rect(12, 190, 220, 46, p['tint'], 6)
    m.rect(0, 190, 3, 46, p['primary'])
    for yy, ico, label, active in [(204, 'grid', '场景', True), (261, 'cube', '项目资源', False), (318, 'settings', '项目设置', False)]:
        m.icon(ico, 28, yy, p['accent'] if active else p['muted'], 1.05)
        m.text(61, yy + 17, label, 15, p['accent'] if active else p['muted'], 600 if active else 450)
    m.text(284, 76, '工作空间  /  智能分拣中心  /  场景', 13, p['muted'])
    m.text(284, 125, '智能分拣中心', 29, p['text'], 700)
    m.pill(506, 102, 88, '本地项目')
    m.text(284, 160, '项目包含 4 个场景，共享同一个项目资源库。', 15, p['muted'])
    m.btn(1517, 100, 171, '新建场景', 'plus', True, 44)
    m.btn(1704, 100, 176, '导入场景', 'upload', False, 44)
    m.rect(284, 197, 1596, 79, p['panel'], 6, p['line'])
    m.text(307, 231, '启动场景', 12, p['muted'])
    m.text(388, 231, '仓储主场景', 14, p['text'], 650)
    m.text(307, 254, '项目级预览和发布默认选择启动场景；打开项目先进入场景列表。', 12, p['muted'])
    m.btn(1706, 216, 150, '设置启动场景')
    m.text(284, 319, '项目场景', 20, p['text'], 650)
    m.pill(385, 301, 56, '4')
    m.field(1405, 291, 282, '搜索场景名称')
    m.btn(1702, 291, 178, '最近编辑', 'settings')
    for i, (name, desc, edited, kind) in enumerate(SCENES):
        x = 284 + (i % 2) * 808
        y = 345 + (i // 2) * 254
        m.rect(x, y, 788, 231, p['panel'], 7, p['line'])
        preview(x + 1, y + 1, 340, 229, kind)
        m.text(x + 363, y + 42, name, 17, p['text'], 650)
        if i == 0: m.pill(x + 550, y + 22, 88, '启动场景', 'blue')
        m.text(x + 363, y + 72, desc, 13, p['muted'])
        m.line(x + 363, y + 92, x + 759, y + 92)
        m.text(x + 363, y + 123, '上次编辑', 12, p['muted'])
        m.text(x + 445, y + 123, edited, 13, p['text'])
        m.text(x + 748, y + 42, '···', 20, p['muted'], 650, 'text-anchor="middle"')
        m.btn(x + 363, y + 160, 160, '进入场景', 'play', i == 0)
    m.rect(284, 875, 1596, 105, p['panel'], 6, p['line'])
    m.icon('cube', 310, 902, p['accent'], 1.15)
    m.text(346, 913, '项目资源共享', 15, p['text'], 650)
    m.text(346, 940, '模型、环境和图片可被多个场景引用；对象摆放、灯光和 MQTT 配置分别保存在各自场景。', 13, p['muted'])
    m.btn(1692, 907, 160, '查看项目资源')
    m.status('项目：智能分拣中心  /  场景管理')


def multi_editor(theme, selection='single', inspector='object', asset_tab='模型'):
    original_editor(theme, selection, inspector, asset_tab)
    p = m.p
    m.rect(0, 40, 280, 56, p['panel'])
    m.line(280, 40, 280, 96)
    m.icon('home', 18, 58, p['muted'], .9)
    m.text(47, 65, '智能分拣中心', 14, p['text'], 650)
    m.text(47, 83, '项目 / 场景', 11, p['muted'])
    m.icon('down', 246, 59, p['muted'], .8)
    m.rect(66, 194, 148, 23, p['soft'])
    m.text(69, 212, '仓储主场景', 13, p['text'], 650)
    m.rect(793, 51, 338, 34, p['input'], 5, p['line'])
    m.text(806, 73, '当前场景', 12, p['muted'])
    m.text(873, 73, '仓储主场景', 13, p['text'], 600)
    m.pill(992, 54, 80, '启动场景', 'blue')
    m.icon('down', 1103, 59, p['muted'], .8)
    if inspector == 'scene':
        m.field(1626, 285, 274, '仓储主场景')

m.draw_home = project_home
m.draw_editor = multi_editor


def new_project(theme):
    project_home(theme)
    p = m.p
    x, y, w, h = 468, 174, 984, 720
    m.modal(x, y, w, h, '新建项目', '创建项目后，在项目内添加一个或多个场景。')
    m.section(x + 30, y + 123, 570, '项目信息')
    m.field(x + 30, y + 171, 570, '智能分拣中心', '项目名称')
    m.field(x + 30, y + 257, 433, 'D:/TwinProjects', '项目位置')
    m.btn(x + 474, y + 257, 126, '选择目录')
    m.field(x + 30, y + 343, 570, '本地项目', '项目类型', select=True)
    m.notice(x + 30, y + 417, 570, '创建后进入场景列表', '空项目可暂时没有场景，后续再新建或导入。', 'blue')
    m.rect(x + 635, y + 125, 315, 392, p['soft'], 6, p['line'])
    m.icon('folder', x + 750, y + 170, p['accent'], 3)
    m.text(x + 657, y + 263, '项目', 15, p['text'], 650)
    m.text(x + 657, y + 298, '包含多个独立场景', 13, p['muted'])
    m.text(x + 657, y + 329, '管理共享资源与项目设置', 13, p['muted'])
    m.text(x + 657, y + 360, '配置启动场景', 13, p['muted'])
    m.modal_footer(x, y, w, h, '创建项目')


def platform(theme):
    project_home(theme)
    p = m.p
    x, y, w, h = 350, 142, 1220, 800
    m.modal(x, y, w, h, '中台项目', '连接中台并打开项目，再选择项目中的场景。')
    m.rect(x + 1, y + 79, 345, h - 150, p['soft'])
    m.line(x + 346, y + 79, x + 346, y + h - 70)
    m.text(x + 25, y + 121, '连接配置', 16, p['text'], 650)
    m.field(x + 25, y + 165, 296, 'https://example.local', '服务地址示例')
    m.field(x + 25, y + 251, 296, 'D:/TwinWorkspace', '本地工作区')
    m.btn(x + 25, y + 309, 140, '选择目录', 'folder')
    m.btn(x + 177, y + 309, 144, '连接并刷新', None, True)
    m.notice(x + 25, y + 390, 296, '工作区说明', '更换工作区不迁移旧数据。', 'blue')
    m.text(x + 377, y + 121, '项目列表', 16, p['text'], 650)
    m.field(x + 770, y + 94, 300, '搜索项目')
    m.pill(x + 1083, y + 100, 100, '示例数据')
    for i, (name, count) in enumerate([('智能分拣中心', '4 个场景'), ('生产运营中心', '3 个场景'), ('园区数字工厂', '2 个场景')]):
        yy = y + 158 + i * 105
        m.rect(x + 377, yy, 810, 90, p['tint'] if i == 0 else p['panel'], 6, p['primary'] if i == 0 else p['line'])
        m.icon('folder', x + 400, yy + 31, p['accent'], 1.3)
        m.text(x + 442, yy + 37, name, 15, p['text'], 650)
        m.text(x + 442, yy + 65, count + '  ·  中台项目', 12, p['muted'])
        m.text(x + 1155, yy + 50, '已选择' if i == 0 else '选择', 12, p['accent'] if i == 0 else p['muted'], 500, 'text-anchor="end"')
    m.text(x + 377, y + 550, '打开项目后进入项目场景列表，不自动切换到其他场景。', 13, p['muted'])
    m.modal_footer(x, y, w, h, '打开项目')


def scene_create(theme):
    project_detail(theme)
    p = m.p
    x, y, w, h = 465, 180, 990, 720
    m.modal(x, y, w, h, '新建场景', '在“智能分拣中心”项目中添加一个独立场景。')
    m.section(x + 30, y + 123, 560, '场景信息')
    m.field(x + 30, y + 172, 560, '新场景', '场景名称')
    m.field(x + 30, y + 255, 560, '智能分拣中心', '所属项目', disabled=True)
    m.field(x + 30, y + 338, 560, '空白场景', '创建方式', select=True)
    m.check(x + 30, y + 405, '创建后设为启动场景', False)
    m.notice(x + 30, y + 460, 560, '场景相互独立', '对象、灯光、视角和 MQTT 配置分别保存在各自场景。', 'blue')
    m.rect(x + 625, y + 125, 333, 398, p['soft'], 6, p['line'])
    m.icon('cube', x + 749, y + 170, p['accent'], 3)
    m.text(x + 647, y + 266, '资源按项目共享', 15, p['text'], 650)
    m.text(x + 647, y + 301, '可引用项目已有模型和图片。', 13, p['muted'])
    m.text(x + 647, y + 332, '每个场景的实例配置独立。', 13, p['muted'])
    m.text(x + 647, y + 384, '场景名称在当前项目内不可重复。', 12, p['muted'])
    m.modal_footer(x, y, w, h, '创建场景')


def scene_import(theme):
    project_detail(theme)
    p = m.p
    x, y, w, h = 390, 145, 1140, 790
    m.modal(x, y, w, h, '导入场景', '将已有场景文件加入当前项目；先检查资源引用。')
    m.field(x + 30, y + 145, 640, 'D:/旧工程/warehouse-scene.json', '场景文件')
    m.btn(x + 685, y + 145, 150, '选择文件', 'folder')
    m.field(x + 30, y + 228, 640, '仓储导入场景', '新场景名称')
    m.field(x + 30, y + 311, 640, '复用项目已有资源，缺失资源需定位', '资源处理', select=True)
    m.section(x + 30, y + 402, 1078, '依赖检查', '示例状态')
    m.notice(x + 30, y + 430, 1078, '发现 1 项缺失资源', '定位缺失文件后再导入；不会覆盖其他场景或原始文件。', 'warn')
    m.text(x + 50, y + 543, 'factory_environment.glb', 14, p['text'], 600)
    m.text(x + 50, y + 571, '环境资源  ·  当前项目中未找到', 12, p['muted'])
    m.btn(x + 913, y + 526, 145, '重新定位')
    m.text(x + 30, y + 652, '导入会创建新的场景标识；项目共享资源不会重复覆盖。', 12, p['muted'])
    m.line(x, y + h - 70, x + w, y + h - 70)
    m.btn(x + w - 267, y + h - 55, 108, '取消')
    m.btn(x + w - 145, y + h - 55, 118, '导入场景', disabled=True)


def scene_duplicate(theme):
    project_detail(theme)
    p = m.p
    x, y, w, h = 490, 220, 940, 640
    m.modal(x, y, w, h, '复制场景', '基于现有场景创建一份独立副本。')
    m.field(x + 30, y + 145, 600, '装配车间', '源场景', disabled=True)
    m.field(x + 30, y + 228, 600, '装配车间 - 副本', '新场景名称')
    m.field(x + 30, y + 311, 600, '智能分拣中心', '所属项目', disabled=True)
    m.notice(x + 30, y + 385, 880, '资源共享，配置独立', '场景对象和参数复制为新实例；模型等项目资源继续共用。', 'blue')
    m.check(x + 30, y + 481, '将副本设为启动场景', False)
    m.modal_footer(x, y, w, h, '创建副本')


def scene_switcher(theme):
    m.draw_editor(theme)
    p = m.p
    x, y, w, h = 792, 89, 340, 404
    m.rect(x + 3, y + 5, w, h, '#07131f', 7, extra='opacity=".16"')
    m.rect(x, y, w, h, p['panel'], 7, p['line'])
    m.text(x + 17, y + 31, '切换场景', 15, p['text'], 650)
    m.text(x + 324, y + 31, '4 个', 12, p['muted'], 450, 'text-anchor="end"')
    m.field(x + 16, y + 48, 308, '搜索场景', h=34)
    for i, (name, desc, _, _) in enumerate(SCENES):
        yy = y + 95 + i * 56
        if i == 0: m.rect(x + 10, yy, 320, 49, p['tint'], 5)
        m.icon('cube', x + 20, yy + 15, p['accent'] if i == 0 else p['muted'], .9)
        m.text(x + 48, yy + 22, name, 13, p['accent'] if i == 0 else p['text'], 600 if i == 0 else 450)
        m.text(x + 48, yy + 39, '当前场景 / 启动场景' if i == 0 else desc, 11, p['muted'])
        if i == 0: m.icon('check', x + 296, yy + 17, p['accent'], .8)
    m.line(x + 16, y + 328, x + 324, y + 328)
    m.icon('plus', x + 20, y + 345, p['accent'], .8)
    m.text(x + 48, y + 359, '新建场景', 13, p['accent'], 550)
    m.text(x + 48, y + 385, '管理项目场景', 12, p['muted'])


def switch_unsaved(theme):
    m.draw_editor(theme)
    p = m.p
    x, y, w, h = 555, 276, 810, 455
    m.modal(x, y, w, h, '切换场景前保存更改', '当前场景有未保存的更改。')
    m.icon('warning', x + 35, y + 130, p['warn'], 1.5)
    m.text(x + 80, y + 152, '仓储主场景  →  装配车间', 17, p['text'], 650)
    m.text(x + 80, y + 188, '请选择保存、放弃本次更改或取消切换。', 13, p['muted'])
    m.notice(x + 80, y + 232, 655, '切换保护', '目标场景加载失败时保留当前场景，并显示原因。', 'blue')
    m.line(x, y + h - 76, x + w, y + h - 76)
    m.btn(x + 246, y + h - 59, 114, '取消')
    m.btn(x + 373, y + h - 59, 150, '放弃并切换')
    m.btn(x + 536, y + h - 59, 229, '保存并切换', None, True)


def resource_refs(theme):
    project_detail(theme)
    p = m.p
    x, y, w, h = 365, 135, 1190, 810
    m.modal(x, y, w, h, '项目资源与场景引用', '项目资源可被多个场景引用；实例配置保存在各自场景。')
    m.tabs(x + 30, y + 113, ['项目资源', '引用关系'], 1, 145)
    m.section(x + 30, y + 167, 1100, '资源：conveyor_straight.glb', '共 3 个场景引用')
    for i, (name, where) in enumerate([('仓储主场景', '输送机_01、输送机_02、输送机_03'), ('装配车间', '装配输送线_01'), ('输送系统联调', '输送机_测试组')]):
        yy = y + 201 + i * 105
        m.rect(x + 30, yy, 1100, 90, p['panel'], 6, p['line'])
        m.icon('cube', x + 50, yy + 31, p['accent'], 1.1)
        m.text(x + 88, yy + 37, name, 15, p['text'], 650)
        m.text(x + 88, yy + 65, where, 12, p['muted'])
        m.btn(x + 935, yy + 25, 150, '定位场景')
    m.notice(x + 30, y + 563, 1100, '删除或替换共享资源前检查引用', '删除场景不会删除项目资源；修改共享资源可能影响所有引用它的场景。', 'warn')
    m.modal_footer(x, y, w, h, '完成')


def startup_scene(theme):
    project_detail(theme)
    p = m.p
    x, y, w, h = 470, 177, 980, 720
    m.modal(x, y, w, h, '设置启动场景', '项目级预览、Viewer 和导出默认使用启动场景；编辑器预览当前场景。')
    m.text(x + 30, y + 122, '项目：智能分拣中心', 14, p['text'], 650)
    for i, (name, desc, _, _) in enumerate(SCENES):
        yy = y + 149 + i * 76
        m.rect(x + 30, yy, 920, 63, p['tint'] if i == 0 else p['panel'], 5, p['primary'] if i == 0 else p['line'])
        m.add(f'<circle cx="{x + 54}" cy="{yy + 31}" r="8" fill="none" stroke="{p["primary"] if i == 0 else p["muted"]}" stroke-width="1.5"/>')
        if i == 0: m.dot(x + 54, yy + 31, 4, p['primary'])
        m.text(x + 76, yy + 28, name, 14, p['text'], 600)
        m.text(x + 76, yy + 48, desc, 11, p['muted'])
    m.check(x + 30, y + 475, '清除启动场景（预览或导出时再选择）', False)
    m.notice(x + 30, y + 515, 920, '项目入口', '打开项目先显示场景列表；启动场景不强制打开编辑器。', 'blue')
    m.modal_footer(x, y, w, h, '保存设置')


def scene_menu(theme):
    project_detail(theme)
    p = m.p
    x, y, w, h = 1007, 394, 236, 250
    m.rect(x + 3, y + 4, w, h, '#07131f', 6, extra='opacity=".16"')
    m.rect(x, y, w, h, p['panel'], 6, p['line'])
    for i, label in enumerate(['进入场景', '重命名', '复制场景', '设为启动场景', '删除场景']):
        yy = y + 33 + i * 44
        if i == 4: m.line(x + 14, yy - 25, x + w - 14, yy - 25)
        m.text(x + 20, yy, label, 13, p['danger'] if i == 4 else p['text'])
    m.rect(766, 347, 240, 53, p['tint'], 5, p['primary'])
    m.text(783, 380, '仓储主场景', 14, p['accent'], 650)


def scene_delete(theme):
    project_detail(theme)
    p = m.p
    x, y, w, h = 535, 260, 850, 485
    m.modal(x, y, w, h, '删除场景', '删除当前项目中的一个场景。')
    m.icon('warning', x + 35, y + 128, p['warn'], 1.5)
    m.text(x + 80, y + 149, '确定删除“装配车间”？', 17, p['text'], 650)
    m.text(x + 80, y + 185, '该操作删除场景配置，不能撤销；不会删除项目和其他场景。', 13, p['muted'])
    m.notice(x + 80, y + 224, 690, '共享资源保留', '项目资源不会随场景删除；其他场景的引用保持不变。', 'blue')
    m.text(x + 80, y + 324, '删除启动场景前，需先更改或清除启动场景。', 12, p['muted'])
    m.line(x, y + h - 76, x + w, y + h - 76)
    m.btn(x + 480, y + h - 59, 120, '取消')
    m.rect(x + 614, y + h - 59, 190, 40, '#b84c55', 5)
    m.text(x + 709, y + h - 34, '删除场景', 14, '#ffffff', 650, 'text-anchor="middle"')


def mqtt_scene(theme):
    original_mqtt(theme)
    p = m.p
    m.field(370, 549, 263, '仓储主场景', disabled=True)
    m.notice(370, 631, 550, '场景级配置', '仅影响仓储主场景；切换场景后使用各自的 MQTT 配置。', 'blue')


def scene_settings_scope(theme):
    m.draw_editor(theme, inspector='scene')
    p = m.p
    x, y, w, h = 387, 140, 1146, 800
    m.modal(x, y, w, h, '场景配置与项目资源', '区分当前场景配置和项目共享资源的作用范围。')
    m.section(x + 30, y + 126, 510, '当前场景：仓储主场景')
    for i, (name, value) in enumerate([('对象层级与变换', '本场景独立'), ('相机与初始视角', '本场景独立'), ('灯光与环境配置', '本场景独立'), ('MQTT 与生成器', '本场景独立')]):
        yy = y + 163 + i * 75
        m.rect(x + 30, yy, 510, 61, p['soft'], 5, p['line'])
        m.text(x + 48, yy + 37, name, 14, p['text'])
        m.pill(x + 410, yy + 17, 108, value, 'blue')
    m.line(x + 572, y + 103, x + 572, y + 682)
    m.section(x + 607, y + 126, 500, '共享范围：智能分拣中心')
    for i, (name, value) in enumerate([('模型与项目资源', '项目共享'), ('环境与天空盒资源', '项目共享'), ('图片与图表资源', '按项目关联'), ('资源引用关系', '按场景记录')]):
        yy = y + 163 + i * 75
        m.rect(x + 607, yy, 500, 61, p['soft'], 5, p['line'])
        m.text(x + 625, yy + 37, name, 14, p['text'])
        m.pill(x + 1000, yy + 17, 88, value)
    m.notice(x + 30, y + 526, 1077, '切换场景时', '停止当前场景的预览与消息订阅，再加载目标场景的独立配置。', 'blue')
    m.modal_footer(x, y, w, h, '完成')


def runtime_multi(theme):
    original_runtime(theme)
    p = m.p
    m.rect(16, 45, 424, 46, p['panel'])
    m.icon('cube', 24, 58, p['accent'], 1)
    m.text(54, 65, '智能分拣中心', 14, p['text'], 650)
    m.text(54, 83, '项目 / 运行预览', 11, p['muted'])
    m.rect(485, 50, 345, 35, p['input'], 5, p['line'])
    m.text(499, 73, '场景', 12, p['muted'])
    m.text(543, 73, '仓储主场景', 13, p['text'], 650)
    m.pill(672, 54, 82, '启动场景', 'blue')
    m.icon('down', 800, 59, p['muted'], .8)


def viewer_switch(theme):
    runtime_multi(theme)
    p = m.p
    x, y, w, h = 485, 88, 345, 337
    m.rect(x + 3, y + 5, w, h, '#07131f', 7, extra='opacity=".16"')
    m.rect(x, y, w, h, p['panel'], 7, p['line'])
    m.text(x + 16, y + 31, '选择预览场景', 15, p['text'], 650)
    for i, (name, desc, _, _) in enumerate(SCENES):
        yy = y + 48 + i * 58
        if i == 0: m.rect(x + 10, yy, 325, 52, p['tint'], 5)
        m.icon('cube', x + 21, yy + 17, p['accent'] if i == 0 else p['muted'], .9)
        m.text(x + 49, yy + 22, name, 13, p['accent'] if i == 0 else p['text'], 600 if i == 0 else 450)
        m.text(x + 49, yy + 41, '当前 / 启动场景' if i == 0 else desc, 11, p['muted'])
    m.line(x + 16, y + 290, x + w - 16, y + 290)
    m.text(x + 17, y + 317, '切换时重新加载目标场景与数据配置。', 11, p['muted'])


def export_project(theme):
    m.draw_editor(theme)
    p = m.p
    x, y, w, h = 360, 125, 1200, 830
    m.modal(x, y, w, h, '导出项目 / Web Viewer', '选择要发布的场景与启动场景，生成只读 Viewer。')
    m.section(x + 30, y + 122, 650, '导出场景', '已选择 3 个场景')
    m.field(x + 30, y + 166, 650, '指定场景', '导出范围', select=True)
    for i, (name, _, _, _) in enumerate(SCENES):
        yy = y + 230 + i * 60
        m.rect(x + 30, yy, 650, 52, p['soft'], 5, p['line'])
        m.check(x + 45, yy + 18, name, i < 3)
        if i == 0: m.pill(x + 554, yy + 12, 99, '项目启动', 'blue')
    m.notice(x + 30, y + 500, 650, '项目资源去重', '所选场景引用的相同项目资源只打包一次。', 'blue')
    m.line(x + 711, y + 100, x + 711, y + 710)
    m.section(x + 742, y + 122, 427, '导出设置')
    m.field(x + 742, y + 169, 427, '仓储主场景', '导出启动场景', select=True)
    m.field(x + 742, y + 251, 427, 'ZIP 压缩包', '导出形式', select=True)
    m.field(x + 742, y + 333, 427, 'D:/TwinExports/project-viewer.zip', '输出位置')
    m.btn(x + 742, y + 389, 150, '选择位置')
    m.text(x + 742, y + 470, '导出前检查', 14, p['text'], 650)
    m.text(x + 742, y + 508, '场景与资源依赖', 13, p['muted'])
    m.pill(x + 1076, y + 490, 88, '待检查')
    m.text(x + 742, y + 556, 'Viewer 模板兼容性', 13, p['muted'])
    m.pill(x + 1076, y + 538, 88, '待检查')
    m.text(x + 742, y + 617, '启动场景必须包含在导出范围内。', 12, p['muted'])
    m.modal_footer(x, y, w, h, '检查并导出')


def export_validation(theme):
    export_project(theme)
    p = m.p
    x, y, w, h = 360, 125, 1200, 830
    m.field(x + 742, y + 169, 427, '输送系统联调', '导出启动场景', select=True)
    m.notice(x + 742, y + 452, 427, '导出启动场景未包含在范围内', '选择已勾选的场景，或将该场景加入导出。', 'warn', 76)
    m.line(x, y + h - 70, x + w, y + h - 70)
    m.btn(x + w - 267, y + h - 55, 108, '取消')
    m.btn(x + w - 145, y + h - 55, 118, '检查并导出', disabled=True)


def publish_project(theme):
    m.draw_editor(theme)
    p = m.p
    x, y, w, h = 360, 125, 1200, 830
    m.modal(x, y, w, h, '发布项目至数据中台', '选择多个场景，检查目标能力与项目依赖。')
    m.section(x + 30, y + 122, 650, '发布目标')
    m.field(x + 30, y + 168, 650, 'https://example.local', '服务地址示例')
    m.field(x + 30, y + 250, 650, '智能分拣中心', '目标中台项目', select=True)
    m.field(x + 30, y + 332, 650, '仓储主场景', '发布启动场景', select=True)
    m.text(x + 30, y + 419, '发布范围', 13, p['muted'])
    m.check(x + 30, y + 442, '仓储主场景（启动场景）')
    m.check(x + 30, y + 477, '装配车间')
    m.check(x + 30, y + 512, '园区全景')
    m.check(x + 30, y + 547, '输送系统联调', False)
    m.line(x + 710, y + 105, x + 710, y + 702)
    m.section(x + 744, y + 122, 426, '发布前检查')
    for i, label in enumerate(['中台多场景能力', '启动场景是否已选', '场景文件与引用资源', 'Viewer 模板兼容性', '光照与天空盒产物']):
        yy = y + 180 + i * 58
        m.text(x + 744, yy, label, 13, p['text'])
        m.pill(x + 1082, yy - 19, 86, '待检查')
        m.line(x + 744, yy + 17, x + 1170, yy + 17)
    m.notice(x + 744, y + 535, 426, '兼容性保护', '目标不支持多场景时，不静默降级。', 'warn')
    m.modal_footer(x, y, w, h, '检查并发布')


def scene_open_error(theme):
    m.draw_editor(theme)
    p = m.p
    x, y, w, h = 500, 240, 920, 550
    m.modal(x, y, w, h, '无法打开目标场景', '切换未完成，当前场景保持不变。')
    m.icon('warning', x + 35, y + 127, p['danger'], 1.5)
    m.text(x + 80, y + 149, '装配车间：缺少场景文件或资源', 17, p['text'], 650)
    m.text(x + 80, y + 185, '仓储主场景仍处于当前编辑状态。', 13, p['muted'])
    m.notice(x + 80, y + 226, 760, '可能的处理方式', '检查文件位置和资源引用，然后重试或返回场景列表。', 'warn')
    m.text(x + 80, y + 338, '当前项目和其他场景未被替换。', 12, p['muted'])
    m.line(x, y + h - 76, x + w, y + h - 76)
    m.btn(x + 414, y + h - 59, 135, '关闭')
    m.btn(x + 562, y + h - 59, 145, '查看详情')
    m.btn(x + 720, y + h - 59, 154, '重试打开', None, True)


def legacy_migration(theme):
    project_home(theme)
    p = m.p
    x, y, w, h = 415, 145, 1090, 790
    m.modal(x, y, w, h, '导入旧项目', '将单场景项目转换为多场景项目副本，保留原始文件。')
    m.field(x + 30, y + 153, 700, 'D:/旧工程/scene-project', '旧项目位置')
    m.btn(x + 744, y + 153, 150, '选择目录', 'folder')
    m.field(x + 30, y + 240, 700, 'D:/TwinProjects/scene-project-copy', '新项目位置')
    m.field(x + 30, y + 326, 700, '旧场景', '导入后的场景名称')
    m.check(x + 30, y + 394, '将导入场景设为新项目的启动场景')
    m.section(x + 30, y + 461, 1028, '兼容性预检')
    m.notice(x + 30, y + 489, 1028, '先预检，再创建副本', '模型格式、坐标、材质和脚本能力需逐项检查，未支持项明确报告。', 'warn')
    m.text(x + 30, y + 604, '原项目不会被覆盖；预检失败时不创建不完整结果。', 12, p['muted'])
    m.modal_footer(x, y, w, h, '开始预检')


def lighting_scene(theme):
    original_lighting(theme)
    p = m.p
    m.rect(1361, 223, 184, 23, p['panel'])
    m.text(1544, 240, '场景：仓储主场景', 12, p['muted'], 450, 'text-anchor="end"')


def save_current_scene(theme):
    m.save_scene(theme)
    m.field(495, 337, 640, '仓储主场景')


def leave_unsaved(theme):
    m.unsaved(theme)
    p = m.p
    m.rect(654, 419, 608, 36, p['panel'])
    m.text(654, 442, '“仓储主场景”有未保存的更改', 17, p['text'], 650)


def viewer_loading(theme):
    original_viewer_loading(theme)
    p = m.p
    m.rect(720, 0, 480, 39, p['title'])
    m.text(960, 25, '智能分拣中心 / 仓储主场景', 12, p['muted'], 450, 'text-anchor="middle"')


def empty_project(theme):
    project_detail(theme)
    p = m.p
    m.rect(244, 40, 1676, 1012, p['app'])
    m.text(284, 76, '工作空间  /  智能分拣中心  /  场景', 13, p['muted'])
    m.text(284, 125, '智能分拣中心', 29, p['text'], 700)
    m.pill(506, 102, 88, '本地项目')
    m.text(284, 160, '项目目前没有场景，可以新建或导入。', 15, p['muted'])
    m.btn(1517, 100, 171, '新建场景', 'plus', True, 44)
    m.btn(1704, 100, 176, '导入场景', 'upload', False, 44)
    m.rect(284, 198, 1596, 79, p['panel'], 6, p['line'])
    m.text(307, 232, '启动场景', 12, p['muted'])
    m.text(388, 232, '未设置', 14, p['text'], 650)
    m.text(307, 254, '添加场景后可设置启动场景，再进行预览或导出。', 12, p['muted'])
    m.rect(284, 306, 1596, 574, p['panel'], 7, p['line'])
    m.icon('cube', 1044, 428, p['accent'], 3.5)
    m.text(1080, 536, '该项目还没有场景', 22, p['text'], 650, 'text-anchor="middle"')
    m.text(1080, 574, '创建空白场景，或从已有场景文件导入。', 14, p['muted'], 450, 'text-anchor="middle"')
    m.btn(919, 611, 150, '新建场景', 'plus', True)
    m.btn(1082, 611, 151, '导入场景', 'upload')
    m.status('项目：智能分拣中心  /  无场景')


def publish_progress(theme):
    publish_project(theme)
    p = m.p
    x, y, w, h = 530, 245, 860, 570
    m.modal(x, y, w, h, '正在发布项目', '示例状态：正在处理选中的多个场景。')
    m.text(x + 30, y + 125, '项目：智能分拣中心', 15, p['text'], 650)
    m.text(x + 30, y + 158, '已选择 3 个场景  ·  启动场景：仓储主场景', 13, p['muted'])
    m.rect(x + 30, y + 189, 800, 8, p['line'], 4)
    m.rect(x + 30, y + 189, 480, 8, p['primary'], 4)
    for i, (label, value) in enumerate([('准备场景文件', '已完成'), ('检查共享资源引用', '已完成'), ('上传场景和资源', '处理中'), ('生成 Viewer 与发布结果', '等待中')]):
        yy = y + 245 + i * 45
        m.text(x + 30, yy, label, 13, p['text'])
        m.pill(x + 720, yy - 18, 110, value, 'blue' if i == 2 else 'neutral')
    m.notice(x + 30, y + 440, 800, '发布期间保护', '操作完成或取消前，不切换项目或关闭当前发布任务。', 'blue')
    m.line(x, y + h - 70, x + w, y + h - 70)
    m.btn(x + w - 157, y + h - 55, 128, '取消发布')


def build_registry():
    entries = {slug: (slug, label, desc, draw) for slug, label, desc, draw in m.SCREENS}
    entries['01-home'] = ('01-home', '项目工作台', '按项目管理；每个项目可包含多个场景。', project_home)
    entries.pop('02-new-scene')
    entries['02-new-project'] = ('02-new-project', '新建项目', '创建可包含多个场景的空项目。', new_project)
    entries['03-platform'] = ('03-platform', '中台项目入口', '打开中台项目后进入该项目的场景列表。', platform)
    entries['11-lighting'] = ('11-lighting', '光照与烘焙总览', '配置当前场景的灯光、预设和烘焙预算。', lighting_scene)
    entries['15-mqtt'] = ('15-mqtt', '当前场景 MQTT 与本地模拟', '当前场景的连接配置、模拟消息和运行隔离。', mqtt_scene)
    entries['16-runtime'] = ('16-runtime', '运行预览', '查看当前场景，并从项目场景列表切换。', runtime_multi)
    entries['17-export'] = ('17-export', '多场景 Web 导出', '选择多个场景、启动场景及共享资源导出。', export_project)
    entries['18-publish'] = ('18-publish', '多场景发布至中台', '验证目标能力并发布所选场景及启动场景。', publish_project)
    entries['20-unsaved'] = ('20-unsaved', '未保存与退出保护', '离开当前场景时保存、更改放弃或取消。', leave_unsaved)
    entries['22-empty-home'] = ('22-empty-home', '首次使用与空项目列表', '还没有项目时，提供新建和打开项目入口。', lambda theme: project_home(theme, True))
    entries['29-save'] = ('29-save', '保存当前场景', '保存当前场景文件并保留项目资源引用。', save_current_scene)
    entries['30-viewer-loading'] = ('30-viewer-loading', 'Viewer 场景加载', '展示项目中当前场景的资源加载与首帧验证。', viewer_loading)
    extra = [
        ('31-project-scenes', '项目场景列表', '在一个项目内浏览和进入多个场景。', project_detail),
        ('32-scene-create', '项目内新建场景', '为当前项目添加独立场景，可选择设为启动场景。', scene_create),
        ('33-scene-import', '导入已有场景', '导入前检查资源引用与缺失文件。', scene_import),
        ('34-scene-switch', '编辑器内切换场景', '在当前项目的场景间切换或返回管理。', scene_switcher),
        ('35-switch-unsaved', '切换前保存保护', '处理未保存更改，目标加载失败保留当前场景。', switch_unsaved),
        ('36-resource-refs', '项目共享资源引用', '查看共享资源被哪些场景引用。', resource_refs),
        ('37-start-scene', '启动场景设置', '选择或清除项目启动场景，定义默认预览入口。', startup_scene),
        ('38-scene-menu', '场景管理操作', '进入、重命名、复制、设置启动场景或删除。', scene_menu),
        ('39-scene-delete', '删除场景确认', '确认删除场景，保留其他场景与项目共享资源。', scene_delete),
        ('40-scene-scope', '场景配置与项目资源范围', '区分场景独立配置与项目共享资源。', scene_settings_scope),
        ('41-viewer-switch', 'Viewer 场景切换', '只读预览中选择项目内其他场景。', viewer_switch),
        ('42-export-validation', '导出场景范围校验', '启动场景不在范围内时，提示修正并禁止导出。', export_validation),
        ('43-scene-open-error', '场景切换失败恢复', '目标场景失败时保留当前场景并给出处理入口。', scene_open_error),
        ('44-scene-duplicate', '复制场景', '创建独立场景副本并继续共用项目资源。', scene_duplicate),
        ('45-legacy-migration', '旧单场景项目导入', '预检兼容性并创建多场景项目副本，不覆盖原始文件。', legacy_migration),
        ('46-empty-project', '项目内无场景', '空项目的新建、导入和启动场景空状态。', empty_project),
        ('47-publish-progress', '多场景发布进度', '展示场景与共享资源的发布阶段及操作保护。', publish_progress),
    ]
    entries.update({item[0]: item for item in extra})
    order = [
        '01-home', '02-new-project', '03-platform', '45-legacy-migration', '31-project-scenes', '46-empty-project',
        '32-scene-create', '33-scene-import', '44-scene-duplicate', '38-scene-menu', '37-start-scene', '39-scene-delete',
        '04-import', '23-resource-library', '36-resource-refs', '05-editor', '34-scene-switch', '35-switch-unsaved',
        '43-scene-open-error', '06-array', '07-hierarchy', '24-model-appearance', '08-environment',
        '25-environment-transform', '26-cad', '09-poi', '27-chart-link', '10-scene-info', '11-lighting',
        '12-light-rules', '13-light-objects', '28-light-details', '14-bake-tasks', '15-mqtt', '40-scene-scope',
        '16-runtime', '41-viewer-switch', '30-viewer-loading', '29-save', '17-export', '42-export-validation',
        '18-publish', '47-publish-progress', '19-recovery', '20-unsaved', '21-appearance', '22-empty-home',
    ]
    if len(order) != len(entries) or set(order) != set(entries):
        raise ValueError(f'设计目录不完整：{set(entries) - set(order)}，重复或未知：{set(order) - set(entries)}')
    return [entries[slug] for slug in order]


def main():
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument('--only', help='只生成指定 slug，多个以逗号分隔')
    args = parser.parse_args()
    selected = set(args.only.split(',')) if args.only else None
    entries = build_registry()
    generated = 0
    for slug, label, desc, draw in entries:
        if selected is not None and slug not in selected:
            continue
        for theme in ('light', 'dark'):
            m.begin(label, theme)
            draw(theme)
            svg = m.finish()
            target = ROOT / theme / f'{slug}.svg'
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(svg, encoding='utf-8')
            generated += 1
    html = m.gallery(entries)
    html = html.replace('数字孪生编辑器 · 全链路 UI', '多场景项目 · 全流程 UI')
    html = html.replace('建议先查看主流程：项目入口 → 资源与场景 → 照明烘焙 → MQTT 与预览 → 保存发布 → 异常恢复；后续页面补充资源、参数和加载细节。',
                        '推荐顺序：项目 → 场景列表 → 创建与切换 → 场景编辑 → 预览 → 多场景导出与发布。项目资源共享，场景配置独立。')
    html = html.replace('设计对齐功能范围，目标技术栈保持 Three.js + Electron + React + TypeScript。',
                        '原功能以参考项目为依据；一个项目多个场景及相关操作是本设计新增的目标能力，目标技术栈为 Three.js + Electron + React + TypeScript。')
    (ROOT / 'index.html').write_text(html, encoding='utf-8')
    manifest = [{'slug': slug, 'title': title, 'description': desc} for slug, title, desc, _ in entries]
    (ROOT / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding='utf-8')
    shutil.copy2(DESIGN / 'full-flow' / 'render_pngs.cjs', ROOT / 'render_pngs.cjs')
    print(json.dumps({'screens': len(entries), 'svg_generated': generated, 'index': str(ROOT / 'index.html')}, ensure_ascii=False))

if __name__ == '__main__':
    main()
