from pathlib import Path
import importlib.util
import json
import shutil

ROOT = Path(__file__).resolve().parent
DESIGN = ROOT.parent
spec = importlib.util.spec_from_file_location('multi_scene_design', DESIGN / 'multi-scene' / 'make_multi_scene.py')
ms = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ms)
m = ms.m

BLUE = {'light': '#2a78d6', 'dark': '#3987e5'}
ALERT = '#df5b5b'
LEFT, RIGHT = 80, 1465
START, END = 8 * 60, 12 * 60

def x_time(hour, minute):
    return LEFT + (hour * 60 + minute - START) * (RIGHT - LEFT) / (END - START)

def defs(theme):
    p = m.p
    m.add(f'<defs><pattern id="history-gap" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="8" height="8" fill="{p["soft"]}"/><line x1="0" y1="0" x2="0" y2="8" stroke="{p["muted"]}" stroke-width="2" opacity=".55"/></pattern></defs>')

def section_text(x, y, label, value, value_color=None):
    p = m.p
    m.text(x, y, label, 12, p['muted'])
    m.text(x + 104, y, value, 13, value_color or p['text'], 550)

def event_marker(x, y, kind, theme):
    p = m.p
    if kind == 'alert':
        m.poly([(x, y - 8), (x + 8, y + 6), (x - 8, y + 6)], ALERT, p['panel'], 2)
        m.text(x, y + 3, '!', 9, '#07131f', 700, 'text-anchor="middle"')
    else:
        m.add(f'<circle cx="{x}" cy="{y}" r="6" fill="{BLUE[theme]}" stroke="{p["panel"]}" stroke-width="2"/>')

def stage():
    m.add('<svg x="0" y="96" width="1536" height="644" viewBox="280 96 1326 716" preserveAspectRatio="xMidYMid slice" overflow="hidden">')
    m.rect(280, 96, 1326, 716, 'url(#viewport)')
    m.add(m.SCENE_CLEAN)
    m.add('</svg>')

def toolbar(theme, mode='history'):
    p = m.p
    m.titlebar(theme, '时光回溯' if mode == 'history' else '运行预览')
    m.rect(205, 0, 365, 39, p['title'])
    m.rect(0, 40, 1920, 56, p['panel'])
    m.line(0, 96, 1920, 96)
    m.icon('cube', 21, 58, p['accent'], .95)
    m.text(49, 64, '智能分拣中心', 14, p['text'], 650)
    m.text(49, 82, '项目 / 场景预览', 11, p['muted'])
    m.field(238, 51, 238, '仓储主场景', select=True, h=34)
    m.pill(497, 54, 146, '历史回放 · 只读' if mode == 'history' else '实时预览', 'warn' if mode == 'history' else 'blue')
    m.pill(656, 54, 112, '示例数据')
    m.btn(1285, 49, 130, '选择时间', None, False, 38)
    m.btn(1428, 49, 122, '历史来源', None, False, 38)
    m.btn(1734, 49, 158, '返回实时' if mode == 'history' else '退出预览', None, True, 38)

def event_panel(theme, state='normal'):
    p = m.p
    m.rect(1536, 96, 384, 956, p['panel'])
    m.line(1536, 96, 1536, 1052)
    m.text(1558, 127, '回放信息', 16, p['text'], 700)
    m.pill(1811, 108, 88, '示例数据')
    m.line(1536, 146, 1920, 146)
    section_text(1558, 180, '项目', '智能分拣中心')
    section_text(1558, 211, '场景', '仓储主场景')
    section_text(1558, 242, '场景版本', '—' if state == 'empty' else ('历史版本 v12（示例）' if state != 'version' else '历史版本不可用'))
    section_text(1558, 273, '历史来源', '未配置' if state == 'empty' else '项目历史源（示例）')
    m.line(1558, 294, 1898, 294)
    m.text(1558, 326, '当前历史时间', 13, p['muted'])
    current = '尚未选择' if state == 'empty' else '2026-10-29  ' + ('10:10:00' if state == 'gap' else '10:42:00')
    m.text(1558, 356, current, 19, p['text'], 700)
    m.text(1558, 380, 'UTC+08:00（示例时区）', 12, p['muted'])
    m.line(1558, 402, 1898, 402)
    m.text(1558, 436, '设备历史状态', 15, p['text'], 650)
    m.text(1558, 469, '堆垛机_01', 16, p['text'], 650)
    if state in ('gap', 'empty', 'version'):
        m.pill(1800, 450, 98, '未知', 'warn')
        m.text(1558, 505, '状态', 12, p['muted'])
        m.text(1662, 505, '—', 14, p['text'])
        m.text(1558, 537, '位置', 12, p['muted'])
        m.text(1662, 537, '—', 14, p['text'])
        m.notice(1558, 555, 340, '不能推断历史状态', '数据缺失或场景版本不可用。', 'warn')
    else:
        m.pill(1800, 450, 98, '已记录', 'blue')
        section_text(1558, 505, '状态', '运行（示例）')
        section_text(1558, 537, '位置', 'X 4.20   Y 0.00   Z 2.40')
        section_text(1558, 569, '数据质量', '已记录（示例）')
    m.line(1558, 650, 1898, 650)
    m.text(1558, 683, '事件与缺口', 15, p['text'], 650)
    m.text(1896, 683, '所选时段', 12, p['muted'], 450, 'text-anchor="end"')
    if state == 'empty':
        m.text(1558, 732, '暂无历史事件', 13, p['muted'])
        m.text(1558, 760, '配置数据源后可查询已记录的数据。', 12, p['muted'])
        return
    rows = [('11:15', '告警事件', '告警（示例）', 'alert'), ('10:42', '状态变更', '堆垛机_01：运行', 'event'), ('10:05–10:20', '数据缺口', '未采集，状态未知', 'gap'), ('09:10', '状态变更', '设备状态（示例）', 'event')]
    for i, (when, label, detail, kind) in enumerate(rows):
        yy = 704 + i * 72
        m.rect(1558, yy, 340, 62, p['soft'], 5)
        if kind == 'gap':
            m.rect(1570, yy + 15, 14, 14, 'url(#history-gap)', 2, p['muted'])
        else:
            event_marker(1577, yy + 22, kind, theme)
        m.text(1595, yy + 24, label, 13, p['text'], 600)
        m.text(1883, yy + 24, when, 11, p['muted'], 450, 'text-anchor="end"')
        m.text(1595, yy + 46, detail, 11, p['muted'])
    m.text(1558, 1023, '事件列表可键盘访问，不依赖悬浮提示。', 11, p['muted'])

def timeline(theme, state='normal', tooltip=False):
    p = m.p
    m.rect(0, 740, 1536, 312, p['panel'])
    m.line(0, 740, 1536, 740)
    m.text(25, 775, '时光回溯', 16, p['text'], 700)
    m.pill(122, 756, 88, '只读', 'warn')
    m.text(232, 775, '尚未查询历史数据' if state == 'empty' else '范围：2026-10-29 08:00–12:00   UTC+08:00（结束不含，示例）', 12, p['muted'])
    m.btn(1288, 750, 120, '选择时间')
    m.btn(1420, 750, 92, '事件列表')
    m.rect(25, 795, 44, 42, p['line'] if state == 'empty' else p['primary'], 6)
    if state == 'playing':
        m.rect(39, 807, 4, 18, '#ffffff', 1)
        m.rect(49, 807, 4, 18, '#ffffff', 1)
    else:
        m.icon('play', 38, 807, '#ffffff', .95)
    m.btn(81, 796, 82, '1×', None, False, 40, state == 'empty')
    m.text(183, 821, '当前时点', 12, p['muted'])
    m.field(251, 796, 152, '—' if state == 'empty' else ('10:10:00' if state == 'gap' else '10:42:00'), disabled=state == 'empty', h=40)
    m.text(421, 821, '尚无数据' if state == 'empty' else ('数据缺口' if state == 'gap' else '已暂停'), 12, p['warn'] if state == 'gap' else p['muted'])
    m.btn(530, 796, 110, '上一事件', disabled=state == 'empty')
    m.btn(650, 796, 110, '下一事件', disabled=state == 'empty')
    m.btn(770, 796, 92, '倒放', disabled=state == 'empty')
    m.text(1510, 820, '历史时间轴', 12, p['muted'], 450, 'text-anchor="end"')
    axis_y = 912
    if state == 'empty':
        m.line(LEFT, axis_y, RIGHT, axis_y, p['line'], 5)
    else:
        a, b = x_time(10, 5), x_time(10, 20)
        m.line(LEFT, axis_y, a, axis_y, BLUE[theme], 5)
        m.line(b, axis_y, RIGHT, axis_y, BLUE[theme], 5)
        m.rect(a, axis_y - 9, b - a, 18, 'url(#history-gap)', 3, p['muted'])
        event_marker(x_time(9, 10), axis_y, 'event', theme)
        event_marker(x_time(10, 42), axis_y, 'event', theme)
        event_marker(x_time(11, 15), axis_y, 'alert', theme)
        cursor = x_time(10, 10) if state == 'gap' else x_time(10, 42)
        m.line(cursor, 871, cursor, 939, p['text'], 1.5)
        m.rect(cursor - 42, 855, 84, 26, p['tint'], 4)
        m.text(cursor, 873, '10:10' if state == 'gap' else '10:42', 12, p['accent'], 650, 'text-anchor="middle"')
        if tooltip:
            m.rect(cursor + 15, 833, 255, 65, p['panel'], 5, p['line'])
            m.text(cursor + 27, 855, '10:42  状态变更', 12, p['text'], 650)
            m.text(cursor + 27, 878, '堆垛机_01：运行（示例）', 11, p['muted'])
    if state == 'empty':
        m.text(LEFT, axis_y + 41, '暂无可显示的时间范围', 12, p['muted'])
    else:
        for i, hour in enumerate([8, 9, 10, 11, 12]):
            xx = LEFT + i * (RIGHT - LEFT) / 4
            m.line(xx, axis_y + 12, xx, axis_y + 20, p['muted'], 1)
            m.text(xx, axis_y + 41, f'{hour:02d}:00', 12, p['muted'], 450, 'text-anchor="middle"')
    m.line(29, 1000, 55, 1000, BLUE[theme], 4)
    m.text(64, 1005, '已记录', 12, p['muted'])
    m.rect(158, 992, 17, 16, 'url(#history-gap)', 2, p['muted'])
    m.text(184, 1005, '数据缺口', 12, p['muted'])
    event_marker(304, 1000, 'event', theme)
    m.text(319, 1005, '状态事件', 12, p['muted'])
    event_marker(436, 1000, 'alert', theme)
    m.text(451, 1005, '告警事件', 12, p['muted'])
    m.text(1511, 1005, '示例时间线', 11, p['muted'], 450, 'text-anchor="end"')

def history_view(theme, state='normal', tooltip=False):
    p = m.p
    defs(theme)
    toolbar(theme)
    stage()
    if state in ('gap', 'empty', 'version'):
        m.rect(0, 96, 1536, 644, '#0c1a25', extra='opacity=".32"')
        m.rect(500, 350, 536, 92, '#233a4c', 6, '#57768d')
        m.text(768, 387, '历史场景或数据不可用', 17, '#eef5fa', 650, 'text-anchor="middle"')
        m.text(768, 416, '当前画面仅为示意，不代表该时刻的设备状态。', 12, '#c1d1dc', 450, 'text-anchor="middle"')
    else:
        m.rect(932, 380, 203, 58, '#243d50', 5, '#6b899f')
        m.text(948, 404, '堆垛机_01', 13, '#e7f0f6', 650)
        m.text(948, 425, '运行（历史示例）', 11, '#c8d7e1')
    event_panel(theme, state)
    timeline(theme, state, tooltip)
    m.status('历史回放 · 只读', 'UI 设计稿 · 时间和设备数据均为示例')

SCREENS = []
def screen(slug, title, description):
    def register(fn):
        SCREENS.append((slug, title, description, fn))
        return fn
    return register

@screen('01-live-entry', '实时预览入口', '在项目当前场景的运行预览中进入时光回溯。')
def live_entry(theme):
    ms.runtime_multi(theme)
    m.btn(1515, 49, 168, '时光回溯', 'rotate', False, 38)
    m.rect(1492, 98, 198, 29, m.p['panel'], 5, m.p['line'])
    m.text(1504, 118, '查看已记录的场景历史', 11, m.p['muted'])

@screen('02-playback', '历史回放主界面', '只读历史模式、时间轴、设备历史状态和事件列表。')
def playback(theme):
    history_view(theme)

@screen('03-range', '选择历史范围', '选择当前场景、数据源、起止时间、时区和设备范围。')
def choose_range(theme):
    history_view(theme)
    p = m.p
    x, y, w, h = 400, 150, 1120, 780
    m.modal(x, y, w, h, '选择历史范围', '查询当前项目和场景中已记录的历史数据。')
    m.section(x + 30, y + 120, 680, '查询条件')
    m.field(x + 30, y + 170, 328, '智能分拣中心', '项目', disabled=True)
    m.field(x + 381, y + 170, 329, '仓储主场景', '场景', disabled=True)
    m.field(x + 30, y + 255, 328, '2026-10-29 08:00:00', '开始时间（示例）')
    m.field(x + 381, y + 255, 329, '2026-10-29 12:00:00', '结束时间（不含，示例）')
    m.field(x + 30, y + 340, 328, 'UTC+08:00', '显示时区', select=True)
    m.field(x + 381, y + 340, 329, '全部设备', '设备范围', select=True)
    m.field(x + 30, y + 425, 680, '按时间匹配已归档版本', '场景版本', select=True)
    m.notice(x + 30, y + 501, 680, '历史回放为只读', '只重现有记录的状态，数据缺口不会自动视为正常。', 'blue')
    m.rect(x + 743, y + 120, 345, 446, p['soft'], 6, p['line'])
    m.text(x + 765, y + 156, '数据来源', 15, p['text'], 650)
    m.field(x + 765, y + 202, 301, '项目历史源（示例）', '历史数据源', select=True)
    m.text(x + 765, y + 280, '查询将限定当前项目和场景。', 13, p['muted'])
    m.text(x + 765, y + 310, '未配置来源时显示空状态。', 13, p['muted'])
    m.text(x + 765, y + 340, '按事件时间顺序定位记录。', 13, p['muted'])
    m.modal_footer(x, y, w, h, '查询历史')

@screen('04-events', '事件详情与键盘访问', '事件悬浮或聚焦后显示详情，并保留右侧事件列表。')
def event_detail(theme):
    history_view(theme, tooltip=True)
    p = m.p
    m.rect(760, 684, 438, 34, '#263d50', 5, '#567389')
    m.text(779, 706, '事件详情可通过焦点或右侧列表读取', 12, '#d9e6ef')

@screen('05-gap', '历史数据缺口', '缺失时间段标记为未知，不把旧状态当作真实值。')
def data_gap(theme):
    history_view(theme, state='gap')

@screen('06-version', '历史场景版本不可用', '阻止声称完整还原；用户可明确选择仅回放设备数据。')
def version_missing(theme):
    history_view(theme, state='version')
    p = m.p
    x, y, w, h = 447, 205, 1026, 650
    m.modal(x, y, w, h, '历史场景版本不可用', '设备历史记录存在，但该时间对应的场景快照无法取得。')
    m.icon('warning', x + 34, y + 126, p['warn'], 1.6)
    m.text(x + 82, y + 147, '无法完整还原该时刻的场景', 17, p['text'], 650)
    m.text(x + 82, y + 185, '设备布局、模型资源或绑定可能已发生变化。', 13, p['muted'])
    m.notice(x + 82, y + 225, 864, '可选：仅回放设备数据', '使用当前场景，仅显示仍可匹配的历史数据；全程标注“当前场景 + 历史数据”。', 'warn', 78)
    m.text(x + 82, y + 350, '无法匹配的设备保持未知，不会伪造位置或状态。', 13, p['muted'])
    m.text(x + 82, y + 383, '如果需要准确的历史场景，请先恢复对应的场景版本。', 13, p['muted'])
    m.line(x, y + h - 76, x + w, y + h - 76)
    m.btn(x + 529, y + h - 59, 155, '返回实时')
    m.btn(x + 697, y + h - 59, 286, '仅回放设备数据', None, True)

@screen('07-source', '历史来源与本地记录', '配置历史数据来源或显式启用本地记录，不虚构既有历史。')
def history_source(theme):
    ms.runtime_multi(theme)
    p = m.p
    x, y, w, h = 365, 135, 1190, 810
    m.modal(x, y, w, h, '历史数据来源', '历史回放需要可查询的记录；本地记录默认关闭。')
    m.section(x + 30, y + 126, 525, '本地记录')
    m.toggle(x + 30, y + 151, '启用本地记录', False)
    m.pill(x + 437, y + 146, 108, '未启用')
    m.field(x + 30, y + 232, 525, '项目数据目录', '保存位置', disabled=True)
    m.field(x + 30, y + 316, 525, '按项目策略设置', '保留周期', disabled=True)
    m.check(x + 30, y + 386, '记录设备状态与位置', True)
    m.check(x + 30, y + 421, '关联对应场景版本', True)
    m.check(x + 30, y + 456, '包含模拟数据（单独标注）', False)
    m.notice(x + 30, y + 491, 525, '从启用后开始记录', '不会自动补齐启用前未采集的历史。', 'blue')
    m.text(x + 30, y + 572, '服务停止、设备断线或电脑休眠期间会产生缺口。', 12, p['muted'])
    m.line(x + 588, y + 103, x + 588, y + 687)
    m.section(x + 625, y + 126, 530, '外部历史数据')
    m.field(x + 625, y + 185, 530, '未配置', '历史服务', select=True)
    m.field(x + 625, y + 268, 530, '由实际中台或历史库提供', '接口地址', disabled=True)
    m.pill(x + 625, y + 330, 110, '未连接')
    m.text(x + 625, y + 391, '历史接口、权限和保留范围需由服务方提供。', 12, p['muted'])
    m.text(x + 625, y + 423, 'MQTT 只负责消息传输，不自动具备历史查询。', 12, p['muted'])
    m.text(x + 625, y + 455, '凭据不写入场景文件或导出包。', 12, p['muted'])
    m.modal_footer(x, y, w, h, '保存设置')

@screen('08-empty', '未配置或无历史数据', '无可用数据时禁用回放并提供配置入口。')
def history_empty(theme):
    history_view(theme, state='empty')
    m.btn(688, 465, 175, '设置历史来源', None, True, 42)

@screen('09-return-live', '返回实时模式', '退出只读回放后重新获取实时状态，无法刷新时显示未知。')
def return_live(theme):
    history_view(theme)
    p = m.p
    x, y, w, h = 515, 270, 890, 465
    m.modal(x, y, w, h, '返回实时模式', '结束当前历史回放并恢复当前场景的实时状态。')
    m.text(x + 35, y + 134, '确定结束当前历史回放？', 17, p['text'], 650)
    m.text(x + 35, y + 171, '返回后会重新同步设备状态，不会将历史状态写入设备。', 13, p['muted'])
    m.notice(x + 35, y + 218, 820, '实时状态需重新确认', '若无法获取当前状态，将显示“未连接”或“待刷新”，不假称最新。', 'blue', 70)
    m.line(x, y + h - 76, x + w, y + h - 76)
    m.btn(x + 542, y + h - 59, 122, '取消')
    m.btn(x + 680, y + h - 59, 176, '返回实时', None, True)

@screen('10-switch-scene', '回放中切换场景', '在同一项目内切换场景并重新加载对应历史范围。')
def history_scene_switch(theme):
    history_view(theme)
    p = m.p
    x, y, w, h = 505, 245, 910, 520
    m.modal(x, y, w, h, '切换场景', '时光回溯数据按项目和场景隔离。')
    m.field(x + 35, y + 151, 840, '仓储主场景', '当前场景', disabled=True)
    m.field(x + 35, y + 238, 840, '装配车间', '目标场景', select=True)
    m.notice(x + 35, y + 317, 840, '目标场景需要重新查询', '准备完成后停止当前回放；若目标加载失败，保留当前场景和回放。', 'blue', 72)
    m.modal_footer(x, y, w, h, '切换场景')

@screen('11-load-error', '历史查询失败', '请求失败时保留当前画面，提供重试和数据源检查。')
def history_error(theme):
    history_view(theme)
    p = m.p
    x, y, w, h = 505, 245, 910, 520
    m.modal(x, y, w, h, '历史数据加载失败', '本次查询未完成，当前场景和先前结果保持不变。')
    m.icon('warning', x + 35, y + 131, p['danger'], 1.5)
    m.text(x + 80, y + 150, '无法读取所选时间范围的数据', 17, p['text'], 650)
    m.text(x + 80, y + 186, '请检查历史服务地址、授权及网络状态后重试。', 13, p['muted'])
    m.notice(x + 80, y + 232, 750, '不会伪造历史数据', '缺失的事件、状态与场景版本不会自动补全。', 'warn', 70)
    m.line(x, y + h - 76, x + w, y + h - 76)
    m.btn(x + 379, y + h - 59, 120, '关闭')
    m.btn(x + 513, y + h - 59, 155, '检查数据源')
    m.btn(x + 682, y + h - 59, 182, '重试查询', None, True)


@screen('12-speed', '倍速与倒放', '选择播放速度，按事件时间向前或向后重建状态。')
def playback_speed(theme):
    history_view(theme, state='playing')
    p = m.p
    m.rect(770, 796, 92, 40, p['tint'], 5, p['primary'])
    m.text(816, 821, '倒放', 14, p['accent'], 650, 'text-anchor="middle"')
    m.rect(421, 797, 85, 38, p['panel'])
    m.text(421, 821, '倒放中', 12, p['accent'], 600)
    m.rect(81, 572, 144, 216, p['panel'], 6, p['line'])
    for i, speed in enumerate(['0.25×', '0.5×', '1×', '2×', '4×']):
        yy = 579 + i * 40
        if i == 2: m.rect(88, yy, 130, 36, p['tint'], 4)
        m.text(102, yy + 24, speed, 13, p['accent'] if i == 2 else p['text'], 600 if i == 2 else 450)
        if i == 2: m.icon('check', 193, yy + 10, p['accent'], .8)

@screen('13-viewer-source', 'Viewer 历史来源缺失', '独立 Viewer 不直接访问桌面历史库，需明确配置历史来源。')
def viewer_missing(theme):
    history_view(theme, state='empty')
    p = m.p
    m.rect(0, 0, 205, 39, p['title'])
    m.rect(17, 9, 23, 23, p['primary'], 6)
    m.icon('cube', 21, 11, '#ffffff', .83)
    m.text(50, 26, 'Twin Viewer', 16, p['text'], 700)
    x, y, w, h = 470, 210, 980, 620
    m.modal(x, y, w, h, 'Viewer 尚无历史来源', '独立 Viewer 无法直接读取桌面项目中的本地历史库。')
    m.icon('warning', x + 35, y + 130, p['warn'], 1.5)
    m.text(x + 80, y + 152, '当前不能查询或回放历史数据', 17, p['text'], 650)
    m.text(x + 80, y + 189, '请配置有权限的历史服务，或选择明确导出的离线历史包。', 13, p['muted'])
    m.notice(x + 80, y + 235, 820, '历史数据默认不随 Viewer 导出', '离线历史包需由用户显式选择范围和授权后生成。', 'blue', 75)
    m.text(x + 80, y + 356, '无数据时仍可返回普通场景预览，不显示虚构历史。', 12, p['muted'])
    m.line(x, y + h - 76, x + w, y + h - 76)
    m.btn(x + 604, y + h - 59, 145, '返回预览')
    m.btn(x + 762, y + h - 59, 175, '选择历史包', None, True)


@screen('14-archive', '项目历史归档', '场景删除后可按保留策略查看独立保留的历史记录。')
def history_archive(theme):
    ms.project_detail(theme)
    p = m.p
    m.rect(0, 190, 244, 46, p['nav'])
    m.icon('grid', 28, 204, p['muted'], 1.05)
    m.text(61, 221, '场景', 15, p['muted'])
    m.rect(12, 354, 220, 46, p['tint'], 6)
    m.rect(0, 354, 3, 46, p['primary'])
    m.icon('rotate', 28, 367, p['accent'], 1.05)
    m.text(61, 384, '历史归档', 15, p['accent'], 600)
    m.rect(244, 40, 1676, 1012, p['app'])
    m.text(284, 76, '工作空间  /  智能分拣中心  /  历史归档', 13, p['muted'])
    m.text(284, 125, '场景历史归档', 29, p['text'], 700)
    m.text(284, 160, '按项目和场景查看已记录历史；以下内容均为示例。', 15, p['muted'])
    m.btn(1518, 100, 171, '导出历史包', 'upload')
    m.btn(1704, 100, 176, '清理历史')
    m.notice(284, 195, 1596, '场景与历史分开管理', '删除场景不会自动删除历史；清理历史需单独确认并检查仍被引用的共享资源。', 'blue')
    m.text(284, 317, '历史场景', 20, p['text'], 650)
    m.pill(389, 299, 90, '示例数据')
    m.field(1405, 291, 282, '搜索场景名称')
    m.btn(1702, 291, 178, '全部状态', 'settings')
    m.rect(284, 349, 1596, 50, p['soft'], 5, p['line'])
    for x, label in [(306, '场景'), (690, '当前状态'), (890, '可查询范围'), (1370, '场景版本'), (1665, '操作')]:
        m.text(x, 381, label, 13, p['muted'], 600)
    rows = [('仓储主场景', '项目中', '2026-10-29 08:00–12:00', 'v12', '查看历史'), ('旧分拣线', '已删除', '2026-10-21 08:00–18:00', 'v8', '查看历史')]
    for i, (name, status, period, version, action) in enumerate(rows):
        y = 399 + i * 100
        m.rect(284, y, 1596, 100, p['panel'], 0, p['line'])
        m.icon('cube', 307, y + 30, p['accent'], 1.15)
        m.text(340, y + 40, name, 15, p['text'], 650)
        m.text(340, y + 68, '历史版本与设备记录（示例）', 12, p['muted'])
        m.pill(690, y + 28, 100, status, 'warn' if status == '已删除' else 'neutral')
        m.text(890, y + 52, period, 13, p['text'])
        m.text(1370, y + 52, version, 13, p['text'])
        m.btn(1650, y + 30, 155, action)
    m.text(307, 680, '历史范围和版本可用性以数据源返回结果为准。', 12, p['muted'])
    m.status('项目：智能分拣中心 / 历史归档')

@screen('15-cleanup', '清理历史确认', '单独确认历史记录的删除范围，保留其他场景与共享资源。')
def history_cleanup(theme):
    history_archive(theme)
    p = m.p
    x, y, w, h = 495, 225, 930, 585
    m.modal(x, y, w, h, '清理历史记录', '删除历史数据与删除当前场景是不同操作。')
    m.icon('warning', x + 35, y + 128, p['danger'], 1.5)
    m.text(x + 80, y + 149, '确认清理指定范围的历史记录？', 17, p['text'], 650)
    m.field(x + 80, y + 207, 750, '旧分拣线（已删除，示例）', '场景', disabled=True)
    m.field(x + 80, y + 290, 750, '2026-10-21 08:00–18:00', '清理范围（结束不含）', disabled=True)
    m.notice(x + 80, y + 358, 750, '此操作不可撤销', '不删除其他场景数据；仍被其他历史引用的资源和版本必须保留。', 'warn', 74)
    m.line(x, y + h - 76, x + w, y + h - 76)
    m.btn(x + 552, y + h - 59, 122, '取消')
    m.rect(x + 688, y + h - 59, 198, 40, '#b84c55', 5)
    m.text(x + 787, y + h - 34, '确认清理', 14, '#ffffff', 650, 'text-anchor="middle"')


@screen('16-export-history', '导出离线历史包', '显式选择场景、时间和必要版本后生成离线历史包。')
def export_history(theme):
    history_archive(theme)
    p = m.p
    x, y, w, h = 400, 150, 1120, 780
    m.modal(x, y, w, h, '导出离线历史包', '为独立 Viewer 显式导出已授权的历史数据范围。')
    m.section(x + 30, y + 123, 680, '导出范围')
    m.field(x + 30, y + 171, 680, '仓储主场景', '项目场景', select=True)
    m.field(x + 30, y + 255, 328, '2026-10-29 08:00:00', '开始时间（示例）')
    m.field(x + 381, y + 255, 329, '2026-10-29 12:00:00', '结束时间（不含，示例）')
    m.field(x + 30, y + 339, 535, 'D:/TwinExports/history-example.zip', '导出位置')
    m.btn(x + 577, y + 339, 133, '选择位置')
    m.check(x + 30, y + 411, '包含所选范围需要的场景版本与资源')
    m.check(x + 30, y + 448, '包含授权范围内的设备状态和事件')
    m.notice(x + 30, y + 500, 680, '不会导出凭据', '缺失必需场景版本或资源时提示并阻止完整历史包导出。', 'blue')
    m.rect(x + 743, y + 121, 345, 443, p['soft'], 6, p['line'])
    m.text(x + 765, y + 157, '导出前检查', 15, p['text'], 650)
    for i, label in enumerate(['历史数据权限', '时间范围及覆盖', '场景版本与绑定', '引用资源版本']):
        yy = y + 208 + i * 62
        m.text(x + 765, yy, label, 13, p['text'])
        m.pill(x + 976, yy - 19, 90, '待检查')
        m.line(x + 765, yy + 17, x + 1066, yy + 17)
    m.text(x + 765, y + 498, '普通 Viewer 导出默认不包含历史。', 12, p['muted'])
    m.modal_footer(x, y, w, h, '检查并导出')


def gallery():
    cards = []
    for i, (slug, title, desc, _) in enumerate(SCREENS, 1):
        tiles = []
        for theme, label in [('light', '明亮'), ('dark', '暗黑')]:
            tiles.append(f'<figure data-theme="{theme}"><a href="{theme}/{slug}.png" target="_blank"><img loading="lazy" src="{theme}/{slug}.png" alt="{title} · {label}主题"></a><figcaption><span>{label}主题</span><span><a href="{theme}/{slug}.png" download>PNG</a><a href="{theme}/{slug}.svg" download>SVG</a></span></figcaption></figure>')
        cards.append(f'<article><div class="heading"><span class="number">{i:02d}</span><h2>{title}</h2><p>{desc}</p></div><div class="pair">{"".join(tiles)}</div></article>')
    body = ''.join(cards)
    return f'''<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Twin Studio · 时光回溯 UI</title><style>
:root{{color-scheme:light;--ink:#263e55;--muted:#70869a;--line:#d7e3ed;--accent:#286abb;--bg:#eff4f8}}*{{box-sizing:border-box}}body{{margin:0;background:var(--bg);font:15px/1.6 "Microsoft YaHei UI","Microsoft YaHei",system-ui,sans-serif;color:var(--ink)}}header{{background:#e5eef6;border-bottom:1px solid var(--line)}}.wrap{{max-width:1540px;margin:auto;padding:32px 32px 22px}}.brand{{font-weight:700;color:#315d88}}h1{{font-size:29px;line-height:1.3;margin:12px 0 8px}}header p{{color:var(--muted);margin:0;max-width:1000px}}.controls{{display:flex;gap:8px;margin:20px 0 0;flex-wrap:wrap}}button{{background:white;border:1px solid var(--line);padding:8px 17px;border-radius:5px;color:var(--ink);font:inherit;cursor:pointer}}button[aria-pressed="true"]{{background:var(--accent);color:white;border-color:var(--accent)}}button:focus-visible,a:focus-visible{{outline:3px solid #75aef0;outline-offset:3px}}main{{max-width:1540px;margin:auto;padding:8px 32px 60px}}.note{{color:var(--muted);font-size:13px;margin:16px 0 24px}}article{{border-top:1px solid var(--line);padding:26px 0 30px}}.heading{{display:flex;align-items:baseline;gap:14px;flex-wrap:wrap}}.number{{color:#6388a8;font-variant-numeric:tabular-nums;font-weight:700}}h2{{font-size:19px;margin:0}}.heading p{{margin:0;color:var(--muted);font-size:13px}}.pair{{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;margin-top:14px}}figure{{margin:0;background:white;border:1px solid var(--line);border-radius:7px;overflow:hidden}}figure>a{{display:block;background:#dce5ec}}figure img{{display:block;width:100%;height:auto}}figcaption{{display:flex;justify-content:space-between;padding:9px 13px;color:#536f88;font-size:13px}}figcaption span:last-child{{display:flex;gap:13px}}a{{color:var(--accent);text-decoration:none}}a:hover{{text-decoration:underline}}.hidden{{display:none}}body.single .pair{{grid-template-columns:minmax(0,1fr)}}footer{{max-width:1540px;margin:auto;padding:0 32px 38px;color:var(--muted);font-size:12px}}@media(max-width:760px){{.wrap,main,footer{{padding-left:16px;padding-right:16px}}.pair{{grid-template-columns:1fr}}h1{{font-size:24px}}}}
</style></head><body><header><div class="wrap"><div class="brand">Twin Studio / 设计交付</div><h1>时光回溯 · 双主题 UI</h1><p>{len(SCREENS)} 个关键界面，各含明亮和暗黑版本。按历史时间回放当前场景的已记录设备状态与位置；时间、设备和事件均为设计示例，不代表功能已经实现。</p><div class="controls" role="group" aria-label="选择主题"><button type="button" data-filter="both" aria-pressed="true">双主题</button><button type="button" data-filter="light" aria-pressed="false">只看明亮</button><button type="button" data-filter="dark" aria-pressed="false">只看暗黑</button></div></div></header><main><p class="note">建议按顺序查看：实时入口 → 选择范围 → 历史回放 → 数据缺口与场景版本 → 数据源 → 返回实时。点击图片打开 1920 × 1080 原图。</p>{body}</main><footer>这是静态设计稿；历史服务、设备协议和实际数据仍需接入。第 01 页是对先前运行预览界面入口的更新。</footer><script>for(const b of document.querySelectorAll('[data-filter]'))b.addEventListener('click',()=>{{const f=b.dataset.filter;for(const t of document.querySelectorAll('[data-filter]'))t.setAttribute('aria-pressed',t===b?'true':'false');document.body.classList.toggle('single',f!=='both');for(const v of document.querySelectorAll('figure[data-theme]'))v.classList.toggle('hidden',f!=='both'&&v.dataset.theme!==f)}});</script></body></html>'''


def main():
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument('--only', help='只生成指定 slug，多个以逗号分隔')
    args = parser.parse_args()
    selected = set(args.only.split(',')) if args.only else None
    generated = 0
    for slug, title, desc, draw in SCREENS:
        if selected is not None and slug not in selected:
            continue
        for theme in ('light', 'dark'):
            m.begin(title, theme)
            draw(theme)
            target = ROOT / theme / f'{slug}.svg'
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(m.finish(), encoding='utf-8')
            generated += 1
    (ROOT / 'index.html').write_text(gallery(), encoding='utf-8')
    manifest = [{'slug': slug, 'title': title, 'description': desc} for slug, title, desc, _ in SCREENS]
    (ROOT / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding='utf-8')
    shutil.copy2(DESIGN / 'full-flow' / 'render_pngs.cjs', ROOT / 'render_pngs.cjs')
    print(json.dumps({'screens': len(SCREENS), 'svg_generated': generated, 'index': str(ROOT / 'index.html')}, ensure_ascii=False))

if __name__ == '__main__':
    main()
