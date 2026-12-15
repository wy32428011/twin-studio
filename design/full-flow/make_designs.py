from pathlib import Path
from html import escape
import argparse
import ast
import json
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parent
DESIGN = ROOT.parent
W, H = 1920, 1080
ET.register_namespace('', 'http://www.w3.org/2000/svg')
NS = {'s': 'http://www.w3.org/2000/svg'}
source = ET.parse(DESIGN / 'twin-studio-ui.svg').getroot()
DEFS = ET.tostring(source.find('s:defs', NS), encoding='unicode')
scene = source.find(".//s:g[@clip-path='url(#sceneClip)']", NS)
if scene is None:
    raise RuntimeError('缺少编辑器设计稿中的场景示意素材')
SCENE = ET.tostring(scene, encoding='unicode')
clean_scene = ET.fromstring(SCENE)
for child in list(clean_scene):
    if child.get('stroke', '').lower() == '#f1ba66':
        start = list(clean_scene).index(child)
        for item in list(clean_scene)[start:]:
            clean_scene.remove(item)
        break
SCENE_CLEAN = ET.tostring(clean_scene, encoding='unicode')

PALETTES = {
    'light': dict(app='#f3f6fa', title='#e9eff5', nav='#edf3f8', panel='#ffffff', soft='#f6f9fc', input='#f8fafc',
                  line='#d9e3ec', text='#283f55', muted='#71879b', subtle='#91a3b2', primary='#286abb',
                  tint='#e7f0fb', accent='#245e9c', on_primary='#ffffff', warn='#996815', warn_bg='#fff5df',
                  danger='#ac4c53', danger_bg='#fff0ef', good='#277d69', good_bg='#e7f5f0', overlay='#071726'),
    'dark': dict(app='#14222f', title='#172838', nav='#1b2e3e', panel='#203344', soft='#263b4d', input='#1a2c3c',
                 line='#3a5061', text='#e5edf4', muted='#a3b7c7', subtle='#7f96a7', primary='#3c82d2',
                 tint='#294864', accent='#8cc1ff', on_primary='#ffffff', warn='#e7bf76', warn_bg='#504333',
                 danger='#ee999d', danger_bg='#4d343b', good='#84d2bc', good_bg='#28483f', overlay='#020b12'),
}

ICONS = {
    'cube': 'M9 1 17 5.5 17 14.5 9 19 1 14.5 1 5.5 Z M1 5.5 9 10 17 5.5 M9 10 V19 M5 3.3 13 7.8',
    'folder': 'M1 5 V16 Q1 18 3 18 H16 Q18 18 18 16 V7 Q18 5 16 5 H9 L7 2 H3 Q1 2 1 4 Z',
    'search': 'M14 8 A6 6 0 1 1 2 8 A6 6 0 1 1 14 8 M12.5 12.5 18 18',
    'eye': 'M1 10 Q9 -1 17 10 Q9 21 1 10 Z M12 10 A3 3 0 1 1 6 10 A3 3 0 1 1 12 10',
    'lock': 'M5 8 V5 A4 4 0 0 1 13 5 V8 M3 8 H15 V18 H3 Z M9 12 V14',
    'unlock': 'M13 5 A4 4 0 0 0 5 5 V8 M3 8 H15 V18 H3 Z M9 12 V14',
    'plus': 'M9 2 V16 M2 9 H16',
    'chevron': 'M6 5 11 10 6 15', 'down': 'M4 7 9 12 14 7',
    'undo': 'M6 3 1 8 6 13 M1 8 H10 Q17 8 17 15',
    'redo': 'M12 3 17 8 12 13 M17 8 H8 Q1 8 1 15',
    'move': 'M9 1 V19 M1 10 H17 M6 4 9 1 12 4 M6 16 9 19 12 16 M4 7 1 10 4 13 M14 7 17 10 14 13',
    'rotate': 'M16 7 A7 7 0 1 0 16 13 M16 1 V7 H10',
    'scale': 'M2 12 V18 H8 M2 18 17 2 M11 2 H17 V8',
    'pointer': 'M3 1 16 12 10 13 7 19 Z',
    'array': 'M1 1 H7 V7 H1 Z M11 1 H17 V7 H11 Z M1 11 H7 V17 H1 Z M11 11 H17 V17 H11 Z',
    'save': 'M2 1 H14 L18 5 V18 H2 Z M6 1 V7 H13 V1 M6 18 V11 H14 V18',
    'play': 'M5 2 17 10 5 18 Z',
    'upload': 'M9 13 V1 M4 6 9 1 14 6 M1 12 V18 H17 V12',
    'sun': 'M13 10 A4 4 0 1 1 5 10 A4 4 0 1 1 13 10 M9 0 V2 M9 18 V20 M0 10 H2 M16 10 H18 M2 3 4 5 M14 15 16 17 M2 17 4 15 M14 5 16 3',
    'plug': 'M5 1 V6 M13 1 V6 M3 6 H15 V9 Q15 14 9 14 Q3 14 3 9 Z M9 14 V19',
    'grid': 'M2 2 H17 V17 H2 Z M7 2 V17 M12 2 V17 M2 7 H17 M2 12 H17',
    'home': 'M1 9 9 2 17 9 M3 8 V18 H15 V8 M7 18 V12 H11 V18',
    'settings': 'M2 5 H17 M2 10 H17 M2 15 H17 M6 2 V8 M12 7 V13 M7 12 V18',
    'close': 'M3 3 15 15 M15 3 3 15',
    'check': 'M2 9 7 14 16 4',
    'warning': 'M9 1 18 17 H0 Z M9 6 V11 M9 14 V14.2',
    'file': 'M3 1 H12 L17 6 V19 H3 Z M12 1 V6 H17 M6 10 H14 M6 14 H14',
    'camera': 'M1 5 H5 L7 2 H12 L14 5 H18 V17 H1 Z M13 11 A3 3 0 1 1 7 11 A3 3 0 1 1 13 11',
    'globe': 'M17 9 A8 8 0 1 1 1 9 A8 8 0 1 1 17 9 M1 9 H17 M9 1 C4 5 4 13 9 17 M9 1 C14 5 14 13 9 17',
}

parts = []
p = {}

def add(s): parts.append(s)
def rect(x, y, w, h, fill, r=0, stroke=None, sw=1, extra=''):
    add(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{r}" fill="{fill}"' + (f' stroke="{stroke}" stroke-width="{sw}"' if stroke else '') + f' {extra}/>')
def line(x1, y1, x2, y2, color=None, width=1, extra=''):
    add(f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="{color or p["line"]}" stroke-width="{width}" stroke-linecap="round" {extra}/>')
def text(x, y, value, size=14, color=None, weight=400, extra=''):
    add(f'<text x="{x}" y="{y}" font-size="{size}" fill="{color or p["text"]}" font-weight="{weight}" {extra}>{escape(str(value))}</text>')
def path(d, color=None, width=1.6, fill='none'):
    add(f'<path d="{d}" fill="{fill}" stroke="{color or p["muted"]}" stroke-width="{width}" stroke-linecap="round" stroke-linejoin="round"/>')
def icon(name, x, y, color=None, scale=1):
    add(f'<g transform="translate({x} {y}) scale({scale})">')
    path(ICONS[name], color or p['muted'])
    add('</g>')
def dot(x, y, r, color): add(f'<circle cx="{x}" cy="{y}" r="{r}" fill="{color}"/>')

def pill(x, y, w, label, kind='neutral'):
    colors = {'neutral': (p['soft'], p['muted']), 'blue': (p['tint'], p['accent']),
              'warn': (p['warn_bg'], p['warn']), 'danger': (p['danger_bg'], p['danger']), 'good': (p['good_bg'], p['good'])}
    bg, fg = colors[kind]
    rect(x, y, w, 27, bg, 5)
    text(x + w / 2, y + 18, label, 12, fg, 550, 'text-anchor="middle"')

def btn(x, y, w, label, ico=None, primary=False, h=40, disabled=False):
    fill = p['primary'] if primary else p['panel']
    if disabled: fill = p['soft']
    rect(x, y, w, h, fill, 5, None if primary else p['line'])
    fg = p['on_primary'] if primary else (p['subtle'] if disabled else p['text'])
    if ico: icon(ico, x + 13, y + (h - 18) / 2, fg if primary else p['muted'], .95)
    text(x + (41 if ico else w / 2), y + h / 2 + 5, label, 14, fg, 600 if primary else 500,
         '' if ico else 'text-anchor="middle"')

def field(x, y, w, value, label=None, hint=None, select=False, disabled=False, h=38, prefix=None):
    if label: text(x, y - 11, label, 13, p['muted'], 500)
    rect(x, y, w, h, p['soft'] if disabled else p['input'], 5, p['line'])
    if prefix:
        text(x + 12, y + h / 2 + 5, prefix, 12, p['accent'], 650)
    text(x + (33 if prefix else 12), y + h / 2 + 5, value, 13, p['subtle'] if disabled else p['text'])
    if select: icon('down', x + w - 25, y + (h - 18) / 2, p['muted'], .75)
    if hint: text(x, y + h + 19, hint, 12, p['muted'])

def check(x, y, label, on=True, disabled=False):
    rect(x, y, 16, 16, p['primary'] if on else p['input'], 3, None if on else p['line'])
    if on: icon('check', x + 3, y + 3, p['on_primary'], .58)
    text(x + 25, y + 13, label, 13, p['subtle'] if disabled else p['text'])

def toggle(x, y, label, on=True):
    text(x, y + 14, label, 13, p['text'])
    rect(x + 210, y, 36, 20, p['primary'] if on else p['line'], 10)
    dot(x + (236 if on else 220), y + 10, 7, '#ffffff')

def tabs(x, y, labels, active=0, gap=116):
    for i, label in enumerate(labels):
        x1 = x + i * gap
        text(x1, y, label, 14, p['accent'] if i == active else p['muted'], 650 if i == active else 450)
        if i == active: rect(x1, y + 11, max(35, min(94, len(label) * 14)), 3, p['primary'], 1)

def notice(x, y, w, title, body, kind='blue', h=64):
    bg, fg = {'blue': (p['tint'], p['accent']), 'warn': (p['warn_bg'], p['warn']),
              'danger': (p['danger_bg'], p['danger']), 'good': (p['good_bg'], p['good'])}[kind]
    rect(x, y, w, h, bg, 5)
    icon('warning' if kind in ('warn', 'danger') else 'check', x + 13, y + 14, fg, .85)
    text(x + 40, y + 23, title, 13, fg, 650)
    if body: text(x + 40, y + 45, body, 12, p['text'])

def section(x, y, w, label, right=None):
    text(x, y, label, 15, p['text'], 650)
    if right: text(x + w, y, right, 12, p['muted'], 450, 'text-anchor="end"')
    line(x, y + 14, x + w, y + 14)

def begin(title, theme):
    global parts, p
    parts = []
    p = PALETTES[theme]
    add(f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">')
    add(f'<title>{escape(title)} — Twin Studio</title>')
    add('<desc>数字孪生编辑器全流程 UI 静态设计稿，项目、地址、数值与状态均为示意。</desc>')
    add(DEFS)
    add('<g font-family="\'Microsoft YaHei UI\',\'Microsoft YaHei\',\'Segoe UI\',sans-serif">')
    rect(0, 0, W, H, p['app'])

def finish():
    add('</g></svg>')
    return ''.join(parts)

def titlebar(theme, section_name='数字孪生场景编辑器'):
    rect(0, 0, 1920, 40, p['title'])
    line(0, 39.5, 1920, 39.5)
    rect(17, 9, 23, 23, p['primary'], 6)
    icon('cube', 21, 11, '#ffffff', .83)
    text(51, 26, 'Twin Studio', 16, p['text'], 700)
    for x, label in [(218, '文件'), (278, '编辑'), (338, '创建'), (398, '视图'), (458, '工具'), (518, '帮助')]:
        text(x, 25, label, 13, p['muted'])
    text(995, 25, section_name, 12, p['muted'], 450, 'text-anchor="middle"')
    rect(1680, 8, 79, 24, p['tint'], 5)
    icon('sun', 1688, 11, p['accent'], .7)
    text(1710, 25, '明亮' if theme == 'light' else '暗黑', 11, p['accent'], 600)
    line(1790, 20, 1802, 20, p['muted'], 1.2)
    rect(1840, 14, 11, 11, 'none', 0, p['muted'])
    icon('close', 1883, 11, p['muted'], 1.0)

def status(label='编辑模式', detail='UI 设计稿 · 示例项目 · 非运行截图'):
    rect(0, 1052, 1920, 28, p['title'])
    line(0, 1052, 1920, 1052)
    dot(19, 1066, 3, p['primary'])
    text(30, 1070, label, 11, p['muted'])
    text(1895, 1070, detail, 11, p['muted'], 400, 'text-anchor="end"')

def stage(x=280, y=96, w=1326, h=716):
    add(f'<svg x="{x}" y="{y}" width="{w}" height="{h}" viewBox="280 96 1326 716" preserveAspectRatio="xMidYMid meet" overflow="hidden">')
    rect(280, 96, 1326, 716, 'url(#viewport)')
    add(SCENE)
    add('</svg>')

def thumbnail(x, y, w, h):
    add(f'<svg x="{x}" y="{y}" width="{w}" height="{h}" viewBox="430 145 1135 650" preserveAspectRatio="xMidYMid slice" overflow="hidden">')
    rect(280, 96, 1326, 716, 'url(#viewport)')
    add(SCENE)
    add('</svg>')

def poly(points, fill, stroke=None, width=1, extra=''):
    coordinates = ' '.join(f'{a:.2f},{b:.2f}' for a, b in points)
    add(f'<polygon points="{coordinates}" fill="{fill}"' + (f' stroke="{stroke}" stroke-width="{width}"' if stroke else '') + f' {extra}/>')

def shade(color, factor):
    return '#' + ''.join(f'{min(255, int(int(color[i:i+2], 16) * factor)):02x}' for i in (1, 3, 5))

# 复用首页已有的工业场景缩略图绘制函数，不执行其脚本主体。
home_ast = ast.parse((DESIGN / 'make_home_design.py').read_text(encoding='utf-8'))
miniature_ast = next(node for node in home_ast.body if isinstance(node, ast.FunctionDef) and node.name == 'miniature')
exec(compile(ast.Module(body=[miniature_ast], type_ignores=[]), '<existing-miniature>', 'exec'), globals())

def mini_box(x, y, w, h, depth, color):
    poly([(x, y), (x + w, y + w * .4), (x + w - depth, y + w * .4 + depth * .4), (x - depth, y + depth * .4)], shade(color, 1.10))
    poly([(x - depth, y + depth * .4), (x + w - depth, y + w * .4 + depth * .4), (x + w - depth, y + w * .4 + depth * .4 + h), (x - depth, y + depth * .4 + h)], shade(color, .84))
    poly([(x + w, y + w * .4), (x + w - depth, y + w * .4 + depth * .4), (x + w - depth, y + w * .4 + depth * .4 + h), (x + w, y + w * .4 + h)], shade(color, .68))

def asset_preview(i, x, y):
    rect(x, y, 200, 90, p['soft'], 3)
    ax, ay = x + 65, y + 23
    if i in (0, 1):
        for dx, dy in [(4, 10), (65, 34)]:
            mini_box(ax + dx, ay + dy, 5, 27, 5, '#8195a3')
        mini_box(ax, ay, 82, 7, 29, '#a7b9c6')
        for k in range(9):
            line(ax + k * 9 - 2, ay + k * 3.6 + 2, ax + k * 9 - 25, ay + k * 3.6 + 11, '#667d90', 1.2)
        if i == 1: mini_box(ax + 70, ay + 30, 21, 7, 38, '#a7b9c6')
    elif i == 2:
        mini_box(ax + 7, ay + 47, 65, 7, 33, '#caa14f')
        mini_box(ax + 21, ay - 5, 9, 60, 10, '#d7ae58')
        mini_box(ax + 48, ay + 5, 9, 60, 10, '#d7ae58')
        mini_box(ax + 19, ay - 8, 41, 7, 13, '#ddba72')
        mini_box(ax + 17, ay + 24, 35, 4, 28, '#9babb7')
    elif i == 3:
        for dx in (0, 35, 70): mini_box(ax + dx, ay - 8 + dx * .4, 4, 59, 4, '#527f9f')
        for height in (0, 23, 46):
            mini_box(ax - 2, ay - 6 + height, 76, 3, 25, '#b9a06c')
            if height < 40:
                mini_box(ax + 4, ay + height - 4, 20, 17, 18, '#b5a187')
                mini_box(ax + 34, ay + height + 8, 20, 17, 18, '#b5a187')
    elif i == 4:
        mini_box(ax + 8, ay + 26, 64, 6, 40, '#9b896e')
        mini_box(ax + 13, ay - 4, 52, 34, 32, '#bca98e')
        line(ax + 34, ay + 5, ax + 34, ay + 38, '#8f816f', 3)
    else:
        mini_box(ax + 16, ay - 6, 47, 57, 30, '#a7bac7')
        poly([(ax - 11, ay + 11), (ax + 30, ay + 27), (ax + 30, ay + 64), (ax - 11, ay + 48)], '#7f9aaf')
        rect(ax + 1, ay + 25, 12, 9, '#345267', 1)

def draw_home(theme, empty=False):
    titlebar(theme)
    rect(0, 40, 244, 1012, p['nav'])
    line(244, 40, 244, 1052)
    text(26, 95, '工作空间', 15, p['text'], 650)
    rect(12, 124, 220, 46, p['tint'], 6)
    rect(0, 124, 3, 46, p['primary'])
    for y, ico, label, selected in [(138, 'home', '项目工作台', True), (196, 'folder', '本地项目', False), (254, 'grid', '中台项目', False)]:
        icon(ico, 28, y, p['accent'] if selected else p['muted'], 1.05)
        text(61, y + 17, label, 15, p['accent'] if selected else p['muted'], 600 if selected else 450)
    line(25, 914, 218, 914)
    icon('settings', 28, 964, p['muted'], 1.1)
    text(61, 981, '设置', 15, p['muted'])
    text(284, 76, '工作空间  /  项目工作台', 13, p['muted'])
    text(284, 125, '项目工作台', 30, p['text'], 700)
    text(284, 160, '从最近场景继续，或开始新的场景。', 15, p['muted'])
    btn(1518, 100, 171, '新建场景', 'plus', True, 44)
    btn(1704, 100, 176, '打开场景', 'folder', False, 44)
    if empty:
        rect(284, 195, 1596, 520, p['panel'], 8, p['line'])
        icon('cube', 1044, 320, p['accent'], 3.5)
        text(1080, 427, '还没有最近场景', 22, p['text'], 650, 'text-anchor="middle"')
        text(1080, 463, '新建场景或打开已有场景后，可在此继续编辑。', 14, p['muted'], 400, 'text-anchor="middle"')
        btn(919, 500, 150, '新建场景', 'plus', True)
        btn(1082, 500, 151, '打开场景', 'folder')
    else:
        rect(284, 195, 1596, 370, p['panel'], 8, p['line'])
        text(308, 228, '继续编辑', 16, p['text'], 650)
        thumbnail(308, 245, 984, 298)
        text(1324, 288, '智能分拣中心', 25, p['text'], 700)
        pill(1545, 268, 88, '本地项目')
        text(1324, 325, '仓储设备与输送系统场景', 15, p['muted'])
        line(1324, 345, 1854, 345)
        text(1324, 381, '上次编辑', 13, p['muted'])
        text(1438, 381, '今天 14:32', 14, p['text'])
        text(1324, 422, '项目路径', 13, p['muted'])
        text(1438, 422, 'D:/TwinProjects/智能分拣中心', 13, p['text'])
        btn(1324, 470, 330, '继续编辑', 'play', True, 46)
        text(1324, 535, '打开场景后继续模型编排与属性编辑', 12, p['muted'])
        text(284, 618, '最近场景', 20, p['text'], 650)
        text(430, 618, '全部', 14, p['accent'], 600)
        text(501, 618, '本地', 14, p['muted'])
        text(566, 618, '中台', 14, p['muted'])
        rect(427, 632, 31, 2, p['primary'])
        field(1438, 590, 260, '搜索场景名称')
        btn(1712, 590, 168, '最近编辑', 'settings')
        for i, label in enumerate(['智能分拣中心', '装配产线演示', '园区建筑场景', '输送系统联调']):
            x = 284 + 404 * i
            rect(x, 660, 384, 265, p['panel'], 7, p['line'])
            if i == 0:
                thumbnail(x + 1, 661, 382, 175)
            else:
                miniature(x + 1, 661, 382, 175, ['warehouse', 'assembly', 'campus', 'conveyor'][i])
            text(x + 18, 866, label, 15, p['text'], 600)
            pill(x + 174, 847, 55, '中台' if i == 2 else '本地', 'blue' if i == 2 else 'neutral')
            text(x + 18, 901, ['今天 14:32', '昨天 17:20', '10月26日', '10月24日'][i], 12, p['muted'])
            text(x + 360, 866, '···', 20, p['muted'], 650, 'text-anchor="middle"')
        rect(284, 950, 1596, 69, p['panel'], 6, p['line'])
        icon('folder', 307, 972, p['accent'], 1)
        text(340, 979, '已有场景文件？', 14, p['text'], 650)
        text(340, 1002, '选择 JSON 场景文件，继续编辑。', 12, p['muted'])
        btn(1700, 964, 160, '选择文件')
    status('本地工作空间')

def draw_editor(theme, selection='single', inspector='object', asset_tab='模型'):
    titlebar(theme)
    rect(0, 40, 1920, 56, p['panel'])
    line(0, 96, 1920, 96)
    icon('home', 18, 58, p['muted'], .9)
    text(47, 65, '智能分拣中心', 14, p['text'], 650)
    text(47, 83, '本地项目 / scene-01', 11, p['muted'])
    icon('down', 246, 59, p['muted'], .8)
    line(280, 40, 280, 96)
    for x, ico in [(303, 'undo'), (344, 'redo'), (399, 'pointer'), (449, 'move'), (499, 'rotate'), (549, 'scale')]:
        if ico == 'move': rect(x - 9, 50, 37, 37, p['tint'], 5)
        icon(ico, x, 59, p['accent'] if ico == 'move' else p['muted'])
    line(584, 55, 584, 80)
    text(605, 73, '世界坐标', 12, p['muted'])
    icon('down', 670, 59, p['muted'], .75)
    btn(703, 51, 78, '阵列', 'array', False, 34)
    btn(1193, 51, 146, '光照与烘焙', 'sun', False, 34)
    btn(1350, 51, 126, 'MQTT 配置', 'plug', False, 34)
    btn(1487, 51, 90, '导出', 'upload', False, 34)
    btn(1618, 51, 105, '保存', 'save', False, 34)
    btn(1735, 51, 157, '运行预览', 'play', True, 34)
    rect(0, 96, 280, 956, p['soft'])
    line(279.5, 96, 279.5, 1052)
    text(19, 125, '场景层级', 15, p['text'], 650)
    icon('plus', 215, 107, p['muted'], .9)
    text(251, 124, '···', 20, p['muted'], 650, 'text-anchor="middle"')
    field(16, 145, 248, '搜索场景对象', h=34)
    icon('down', 17, 199, p['muted'], .8)
    icon('cube', 42, 197, p['accent'], .8)
    text(69, 212, '智能分拣中心', 13, p['text'], 650)
    rows = [(251, '建筑与地面', 'folder', 0), (290, '货架区', 'folder', 0), (329, '输送系统', 'folder', 0),
            (368, '输送机_01', 'cube', 1), (407, '输送机_02', 'cube', 1), (446, '输送机_03', 'cube', 1),
            (485, '转弯输送机_01', 'cube', 1), (524, '堆垛机_01', 'cube', 0), (563, '模型生成器_01', 'cube', 0),
            (602, '图表立标_01', 'cube', 0), (641, '灯光', 'folder', 0)]
    line(42, 345, 42, 476)
    for yy, label, ico, indent in rows:
        selected = label in (['输送机_02', '输送机_03'] if selection == 'multi' else [selection if selection not in ('single', 'none') else '输送机_03']) if selection != 'none' else False
        if selected:
            rect(0, yy - 26, 280, 37, p['tint'])
            rect(0, yy - 26, 3, 37, p['primary'])
        if ico == 'folder': icon('down' if label == '输送系统' else 'chevron', 17, yy - 14, p['muted'], .7)
        ix = 58 if indent else 42
        icon(ico, ix, yy - 17, p['accent'] if selected else p['muted'], .8)
        text(ix + 27, yy - 2, label, 12.5, p['accent'] if selected else p['text'], 600 if selected else 400)
        icon('eye', 220, yy - 15, p['muted'], .7)
        icon('lock' if label == '建筑与地面' else 'unlock', 248, yy - 15, p['subtle'], .65)
    line(16, 969, 264, 969)
    icon('settings', 20, 988, p['muted'], .9)
    text(49, 1003, '场景设置', 13, p['text'], 550)
    icon('chevron', 244, 989, p['muted'], .8)
    stage()
    rect(300, 114, 97, 32, '#1e3040', 5, '#466073')
    icon('cube', 310, 121, '#adc1d0', .75)
    text(335, 135, '透视', 12, '#d7e5ed')
    icon('down', 373, 121, '#adc1d0', .7)
    rect(405, 114, 100, 32, '#1e3040', 5, '#466073')
    text(422, 135, '实体着色', 12, '#d7e5ed')
    text(304, 787, '右键旋转视角     滚轮缩放     Shift 拖轴阵列', 11, '#a5b9ca')
    rect(280, 812, 1326, 240, p['soft'])
    line(280, 812, 1606, 812)
    text(304, 842, '资源', 14, p['accent'], 650)
    text(374, 842, '控制台', 14, p['muted'])
    rect(301, 853, 31, 3, p['primary'])
    field(1198, 821, 235, '搜索项目资源', h=31)
    btn(1450, 820, 136, '导入模型', 'plus', False, 34)
    line(280, 859, 1606, 859)
    for i, label in enumerate(['模型', '环境', '天空盒', 'CAD', '图片', '图表', 'POI', '特效']):
        x = 301 + i * 73
        if label == asset_tab: rect(x - 5, 869, 58, 26, p['tint'], 4)
        text(x + 23, 887, label, 12, p['accent'] if label == asset_tab else p['muted'], 600 if label == asset_tab else 450, 'text-anchor="middle"')
    items = {
        '模型': ['直线输送机', '转弯输送机', '堆垛机', '立体货架', '托盘货物', '工业控制柜'],
        '环境': ['厂区环境', '仓库地面', '厂房建筑', '库区环境', '室外道路', '设备基础'],
        'POI': ['模型生成器', '自动巡检', '图表立标', '定位线框', '信息标记', '场景标记'],
    }.get(asset_tab, ['项目资源'] * 6)
    for i, name in enumerate(items):
        x = 300 + i * 215
        rect(x, 908, 202, 124, p['panel'], 5, p['primary'] if i == 0 else p['line'])
        if asset_tab == '模型':
            asset_preview(i, x + 1, 909)
        elif asset_tab == '环境':
            miniature(x + 1, 909, 200, 90, 'campus' if i % 2 == 0 else 'conveyor')
        else:
            rect(x + 1, 909, 200, 90, p['soft'], 3)
            icon(['cube', 'rotate', 'grid', 'array', 'eye', 'settings'][i], x + 90, 944, p['accent'], 1.3)
        text(x + 11, 1021, name, 12, p['text'], 500)
        text(x + 188, 1021, asset_tab, 10, p['muted'], 400, 'text-anchor="end"')
    draw_inspector(inspector, selection)
    status('编辑模式')

def draw_inspector(kind, selection):
    x = 1606
    rect(x, 96, 314, 956, p['panel'])
    line(x, 96, x, 1052)
    text(1626, 125, '属性检查器', 15, p['text'], 650)
    icon('settings', 1877, 108, p['muted'], .85)
    line(1606, 144, 1920, 144)
    rect(1626, 160, 36, 36, p['tint'], 6)
    icon('cube', 1635, 168, p['accent'], 1)
    if selection == 'multi':
        heading = '已选中 2 个对象'
    elif kind == 'scene':
        heading = '场景设置'
    elif kind == 'generator':
        heading = '模型生成器_01'
    elif selection not in ('single', 'none'):
        heading = selection
    else:
        heading = '输送机_03'
    text(1673, 177, heading, 16, p['text'], 650)
    subtitle = '世界坐标 / 群组操作' if selection == 'multi' else ('场景属性' if kind == 'scene' else ('POI / 场景联动' if heading in ('模型生成器_01', '图表立标_01') else '输送系统 / 参数化模型'))
    text(1673, 198, subtitle, 11, p['muted'])
    text(1631, 229, '属性', 13, p['accent'], 650)
    text(1726, 229, '模型参数', 13, p['muted'])
    line(1606, 241, 1920, 241)
    rect(1627, 238, 34, 3, p['primary'])
    if kind == 'scene':
        text(1626, 274, '场景名称', 12, p['muted'])
        field(1626, 285, 274, '智能分拣中心')
        section(1626, 355, 274, '视角与相机')
        text(1626, 399, '当前投影', 12, p['muted'])
        field(1738, 380, 162, '透视', select=True)
        btn(1626, 430, 274, '保存当前视角', 'camera')
        text(1626, 495, '加载场景或 Viewer 时恢复', 12, p['muted'])
        section(1626, 545, 274, '场景统计')
        text(1626, 590, '模型三角面', 13, p['muted'])
        text(1900, 590, '资源加载完成后统计', 12, p['text'], 500, 'text-anchor="end"')
        text(1626, 631, '资源状态', 13, p['muted'])
        pill(1811, 613, 89, '示例状态')
        btn(1626, 680, 274, '查看资源明细')
        return
    if heading in ('模型生成器_01', '图表立标_01'):
        text(1626, 270, '名称', 12, p['muted'])
        field(1626, 283, 274, heading, h=34)
        section(1626, 356, 274, '场景联动')
        if heading == '模型生成器_01':
            values = [('目标资产', 'stacker-01'), ('有效期 TTL', '60 秒'), ('消息来源', '场景 MQTT')]
        else:
            values = [('图表槽位', '设备运行卡片'), ('关联对象', '堆垛机_01'), ('图表来源', '当前中台工程')]
        for i, (label, value) in enumerate(values):
            yy = 393 + i * 72
            text(1626, yy, label, 12, p['muted'])
            field(1626, yy + 11, 274, value, h=34)
        notice(1626, 644, 274, '运行态隔离', '场景设置不会被预览修改。', 'blue')
        btn(1626, 744, 274, '打开联动设置')
        return
    text(1626, 270, '名称', 12, p['muted'])
    field(1626, 283, 274, heading, disabled=selection == 'multi', h=34)
    text(1626, 349, '显示', 12, p['muted'])
    rect(1672, 335, 31, 17, p['primary'], 9)
    dot(1695, 343.5, 6.5, '#ffffff')
    text(1773, 349, '锁定', 12, p['muted'])
    rect(1818, 335, 31, 17, p['line'], 9)
    dot(1827, 343.5, 6.5, '#ffffff')
    section(1626, 403, 274, '变换')
    for yy, label, vals in [(429, '位置（m）', ['4.20', '0.00', '2.40']), (497, '旋转（°）', ['0.00', '90.00', '0.00']), (565, '缩放', ['1.00', '1.00', '1.00'])]:
        text(1626, yy, label, 12, p['muted'])
        for i, axis in enumerate('XYZ'):
            field(1626 + i * 94, yy + 12, 86, vals[i], prefix=axis, disabled=selection == 'multi' and label == '缩放', h=33)
    if selection == 'multi':
        notice(1626, 632, 274, '群组缩放不可编辑', '可整体移动或旋转。', 'blue', 65)
        text(1626, 732, '选择对象', 13, p['text'], 650)
        text(1626, 766, '输送机_02', 13, p['muted'])
        text(1626, 798, '输送机_03', 13, p['muted'])
    else:
        section(1626, 660, 274, '模型参数')
        for yy, label, value in [(681, '长度', '6.00 m'), (730, '宽度', '0.80 m'), (779, '高度', '0.90 m'), (828, '方向', '正向')]:
            text(1626, yy + 24, label, 12, p['muted'])
            field(1735, yy, 165, value, h=34)
        section(1626, 913, 274, '光照与烘焙')
        text(1626, 946, '跟随场景光照规则', 12, p['muted'])
        btn(1626, 964, 274, '打开光照与烘焙管理器')

def modal(x, y, w, h, title, subtitle='', overlay=True):
    if overlay: rect(0, 40, 1920, 1012, p['overlay'], extra='opacity=".56"')
    rect(x + 2, y + 7, w, h, '#07131f', 9, extra='opacity=".17"')
    rect(x, y, w, h, p['panel'], 9, p['line'])
    text(x + 28, y + 37, title, 20, p['text'], 700)
    if subtitle: text(x + 28, y + 60, subtitle, 12, p['muted'])
    icon('close', x + w - 42, y + 22, p['muted'], 1.05)
    line(x, y + 78, x + w, y + 78)

def modal_footer(x, y, w, h, primary='确定', secondary='取消'):
    line(x, y + h - 70, x + w, y + h - 70)
    btn(x + w - 267, y + h - 55, 108, secondary)
    btn(x + w - 145, y + h - 55, 118, primary, None, True)

def manager_nav(x, y, active):
    labels = ['总览与烘焙', '分类规则', '对象与部件', '任务与资源']
    for i, label in enumerate(labels):
        yy = y + i * 50
        if i == active: rect(x, yy, 196, 40, p['tint'], 5)
        text(x + 15, yy + 26, label, 14, p['accent'] if i == active else p['muted'], 600 if i == active else 450)

SCREENS = []
def screen(slug, label, description):
    def wrap(fn):
        SCREENS.append((slug, label, description, fn))
        return fn
    return wrap

@screen('01-home', '项目工作台', '最近场景、本地与中台入口、新建或打开场景。')
def home(theme):
    draw_home(theme)

@screen('02-new-scene', '新建场景', '新建空白场景、命名与保存位置，展示默认设置。')
def new_scene(theme):
    draw_home(theme)
    x, y, w, h = 468, 177, 984, 713
    modal(x, y, w, h, '新建场景', '创建一个空白场景，然后导入资源开始编排。')
    tabs(x + 30, y + 113, ['新建空白场景', '打开已有场景'], 0, 150)
    text(x + 30, y + 166, '场景信息', 15, p['text'], 650)
    field(x + 30, y + 205, 550, '智能分拣中心', '场景名称')
    field(x + 30, y + 289, 422, 'D:/TwinProjects', '项目位置')
    btn(x + 461, y + 289, 119, '选择位置')
    field(x + 30, y + 373, 260, '米（m）', '场景单位', select=True, disabled=True)
    field(x + 305, y + 373, 275, '空白场景', '初始内容', select=True)
    notice(x + 30, y + 460, 550, '默认环境照明', '创建后可在场景设置中调整环境与灯光。', 'blue')
    rect(x + 615, y + 146, 335, 388, p['soft'], 6, p['line'])
    rect(x + 638, y + 169, 289, 208, '#263b4b', 5)
    for i in range(8):
        line(x + 660, y + 221 + i * 13, x + 903, y + 221 + i * 13, '#405667', .8)
    for i in range(11):
        line(x + 660 + i * 24, y + 215, x + 660 + i * 24, y + 315, '#405667', .8)
    icon('cube', x + 748, y + 233, '#8fb5d1', 4.2)
    text(x + 638, y + 410, '空白场景', 15, p['text'], 650)
    text(x + 638, y + 438, '默认单位：米', 13, p['muted'])
    text(x + 638, y + 466, '进入后可导入模型与环境', 13, p['muted'])
    modal_footer(x, y, w, h, '创建场景')

@screen('03-platform', '中台项目', '配置服务地址与工作区，浏览并打开中台项目。')
def platform(theme):
    draw_home(theme)
    x, y, w, h = 340, 140, 1240, 802
    modal(x, y, w, h, '中台项目', '连接数据中台并选择工作区中的项目。')
    rect(x + 1, y + 79, 351, h - 150, p['soft'])
    line(x + 351, y + 79, x + 351, y + h - 70)
    text(x + 25, y + 120, '连接配置', 16, p['text'], 650)
    field(x + 25, y + 161, 300, 'https://example.local', '服务地址')
    field(x + 25, y + 250, 300, 'D:/TwinWorkspace', '本地工作区')
    btn(x + 25, y + 309, 145, '选择目录', 'folder')
    btn(x + 180, y + 309, 145, '连接并刷新', None, True)
    notice(x + 25, y + 388, 300, '工作区说明', '更换工作区不会迁移旧数据。', 'blue', 68)
    text(x + 25, y + 496, '图片、图表和天空盒按工程同步。', 12, p['muted'])
    text(x + 25, y + 520, '同步失败会保留可用的历史结果。', 12, p['muted'])
    text(x + 386, y + 120, '项目列表', 16, p['text'], 650)
    field(x + 793, y + 93, 330, '搜索项目名称')
    pill(x + 1135, y + 99, 78, '示例数据')
    line(x + 380, y + 145, x + w - 25, y + 145)
    for i, (name, detail, stamp) in enumerate([('智能分拣中心', '园区仓储场景', '10月29日'), ('生产线配置', '装配车间场景', '10月26日'), ('园区建筑场景', '建筑与公共区域', '10月23日')]):
        yy = y + 162 + i * 106
        rect(x + 380, yy, 830, 91, p['tint'] if i == 0 else p['panel'], 6, p['primary'] if i == 0 else p['line'])
        rect(x + 397, yy + 16, 57, 57, p['soft'], 5)
        icon('cube', x + 415, yy + 34, p['accent'], 1.15)
        text(x + 473, yy + 35, name, 15, p['text'], 650)
        text(x + 473, yy + 62, detail, 12, p['muted'])
        text(x + 1168, yy + 36, stamp, 12, p['muted'], 400, 'text-anchor="end"')
    text(x + 386, y + 539, '选择项目后，优先打开项目入口场景。', 13, p['muted'])
    text(x + 386, y + 564, '若无入口场景，则进入新建空白场景。', 13, p['muted'])
    modal_footer(x, y, w, h, '打开项目')

@screen('04-import', '导入模型与资源', '选择模型文件、确认单位与依赖，进入项目资源库。')
def import_asset(theme):
    draw_editor(theme, asset_tab='模型')
    x, y, w, h = 430, 145, 1060, 800
    modal(x, y, w, h, '导入模型资源', '将 GLB / glTF 模型及其依赖添加到当前项目。')
    tabs(x + 30, y + 112, ['模型', '环境', '天空盒', 'CAD'], 0, 118)
    rect(x + 30, y + 143, 608, 180, p['soft'], 6, p['line'], 1, 'stroke-dasharray="6 5"')
    icon('upload', x + 306, y + 171, p['accent'], 1.6)
    text(x + 334, y + 236, '拖入模型文件，或选择文件', 15, p['text'], 600, 'text-anchor="middle"')
    text(x + 334, y + 263, '支持 .glb / .gltf，请保留引用的配套文件', 12, p['muted'], 400, 'text-anchor="middle"')
    btn(x + 245, y + 273, 180, '选择文件', 'folder')
    section(x + 30, y + 356, 608, '已选择的资源')
    rect(x + 30, y + 387, 608, 88, p['panel'], 5, p['line'])
    icon('cube', x + 49, y + 415, p['accent'], 1.3)
    text(x + 83, y + 423, 'conveyor_straight.glb', 14, p['text'], 600)
    text(x + 83, y + 449, '示例资源  ·  模型包', 12, p['muted'])
    pill(x + 534, y + 416, 82, '待导入')
    field(x + 30, y + 530, 300, '跟随资源声明；未声明按米', '源文件单位', select=True)
    field(x + 346, y + 530, 292, 'conveyor_straight', '资源名称')
    text(x + 30, y + 606, '重新导入时保留仍有效的同名参数值。', 12, p['muted'])
    rect(x + 670, y + 143, 359, 470, p['soft'], 6, p['line'])
    text(x + 690, y + 176, '资源预览', 14, p['text'], 650)
    rect(x + 690, y + 194, 319, 210, p['input'], 5)
    add(f'<svg x="{x + 690}" y="{y + 215}" width="319" height="165" viewBox="0 0 200 90" preserveAspectRatio="xMidYMid meet">')
    asset_preview(0, 0, 0)
    add('</svg>')
    text(x + 690, y + 442, '导入后可在资源库中拖放模型。', 13, p['muted'])
    text(x + 690, y + 469, '依赖文件请随项目一起保留。', 13, p['muted'])
    text(x + 690, y + 496, '动画与完整材质编辑不在当前范围。', 12, p['muted'])
    modal_footer(x, y, w, h, '导入资源')

@screen('05-editor', '场景编辑器', '场景层级、三维视口、资源库和所选对象属性。')
def editor(theme):
    draw_editor(theme)

@screen('06-array', '参数化模型与阵列', '查看模型实例参数，按方向、数量及净间距生成阵列。')
def array(theme):
    draw_editor(theme)
    x, y, w, h = 451, 178, 1018, 710
    modal(x, y, w, h, '模型阵列', '以当前选中对象为基准，按世界方向排列副本。')
    pill(x + 28, y + 101, 120, '输送机_03', 'blue')
    section(x + 28, y + 166, 515, '阵列设置')
    field(x + 28, y + 214, 244, 'X 轴', '排列方向', select=True)
    field(x + 295, y + 214, 248, '4', '数量')
    field(x + 28, y + 300, 244, '0.00 m', '净间距')
    field(x + 295, y + 300, 248, '6.00 m', '模型长度', disabled=True)
    notice(x + 28, y + 373, 515, '间距可为正值、零或负值', '负间距可用于重叠拼接；零步长表示重合。', 'blue')
    check(x + 28, y + 471, '保留原对象并生成阵列副本')
    rect(x + 575, y + 126, 410, 386, p['soft'], 6, p['line'])
    text(x + 595, y + 160, '阵列示意', 14, p['text'], 650)
    rect(x + 595, y + 178, 370, 226, p['input'], 5)
    for i in range(4):
        ax = x + 603 + i * 89
        add(f'<svg x="{ax}" y="{y + 231}" width="84" height="57" viewBox="0 0 200 90" preserveAspectRatio="xMidYMid meet">')
        asset_preview(0, 0, 0)
        add('</svg>')
        text(ax + 42, y + 310, '基准' if i == 0 else f'副本 {i}', 11, p['muted'], 450, 'text-anchor="middle"')
    line(x + 620, y + 337, x + 944, y + 337, p['accent'], 1.5)
    path(f'M{x + 936} {y + 332} L{x + 944} {y + 337} L{x + 936} {y + 342}', p['accent'])
    text(x + 595, y + 437, '基准对象：输送机_03', 13, p['muted'])
    text(x + 595, y + 465, '方向：X   ·   间距：0.00 m', 13, p['muted'])
    modal_footer(x, y, w, h, '创建阵列')

@screen('07-hierarchy', '层级与多选', '文件夹组织、显隐锁定、多选的移动与旋转。')
def hierarchy(theme):
    draw_editor(theme, selection='multi')
    rect(247, 315, 253, 264, p['panel'], 6, p['line'])
    for yy, ico, label in [(342, 'folder', '新建文件夹'), (383, 'move', '移动到文件夹'), (424, 'eye', '显示 / 隐藏'), (465, 'lock', '锁定 / 解锁'), (506, 'array', '模型阵列')]:
        icon(ico, 264, yy - 13, p['muted'], .8)
        text(291, yy, label, 13, p['text'])
    line(260, 529, 486, 529)
    text(265, 557, '已选中 2 个对象', 12, p['muted'])
    rect(610, 754, 613, 38, '#263d50', 5, '#52738d')
    text(630, 779, '群组围绕世界包围盒中心旋转，成员缩放保持不变。', 12, '#dce7ef')

@screen('08-environment', '环境、天空盒与 CAD', '配置环境变体与姿态、天空盒和 CAD 参考资源。')
def environment(theme):
    draw_editor(theme, inspector='scene', asset_tab='环境')
    x, y, w, h = 338, 138, 1244, 810
    modal(x, y, w, h, '场景设置', '管理环境、天空背景和场景参考资源。')
    rect(x + 1, y + 79, 215, h - 150, p['soft'])
    line(x + 216, y + 79, x + 216, y + h - 70)
    for i, name in enumerate(['基础信息', '环境与天空盒', 'CAD 参考图', '相机与统计']):
        yy = y + 100 + i * 50
        if i == 1: rect(x + 12, yy, 191, 40, p['tint'], 5)
        text(x + 26, yy + 26, name, 14, p['accent'] if i == 1 else p['muted'], 600 if i == 1 else 450)
    section(x + 245, y + 126, 500, '环境资源', 'GLB')
    field(x + 245, y + 173, 500, 'factory_environment.glb', '当前环境', select=True)
    field(x + 245, y + 253, 238, '默认变体', '环境变体', select=True)
    field(x + 507, y + 253, 238, '厘米（cm）', '源文件单位', select=True)
    field(x + 245, y + 333, 238, '1.00', '统一缩放')
    field(x + 507, y + 333, 238, '100%', '透明度')
    toggle(x + 245, y + 400, '显示环境', True)
    btn(x + 245, y + 447, 238, '重新导入', 'upload')
    btn(x + 507, y + 447, 238, '重置位姿')
    notice(x + 245, y + 525, 500, '安全替换', '新环境加载成功后才替换当前环境。', 'blue')
    line(x + 775, y + 100, x + 775, y + h - 100)
    section(x + 805, y + 126, 405, '天空盒', 'HDR / EXR')
    field(x + 805, y + 173, 405, 'industrial_sky.hdr', '天空资源', select=True)
    field(x + 805, y + 253, 188, '1.00', '环境强度')
    field(x + 1015, y + 253, 195, '0°', '天空旋转')
    field(x + 805, y + 333, 405, '1024', '天空分辨率', select=True)
    toggle(x + 805, y + 400, '显示天空背景', True)
    text(x + 805, y + 456, '隐藏背景不会关闭环境照明。', 12, p['muted'])
    section(x + 805, y + 506, 405, 'CAD 参考图')
    text(x + 805, y + 547, '二维线稿 / 图层与单位可在详情中调整', 12, p['muted'])
    btn(x + 805, y + 573, 198, '查看 CAD 资源')
    modal_footer(x, y, w, h, '完成')

@screen('09-poi', 'POI 与模型生成器', '配置模型生成器、图表立标、巡检入口及数据绑定。')
def poi(theme):
    draw_editor(theme, selection='模型生成器_01', asset_tab='POI')
    x, y, w, h = 390, 130, 1140, 830
    modal(x, y, w, h, 'POI 与场景联动', '配置场景内的生成器与可视化标记。')
    tabs(x + 30, y + 113, ['模型生成器', '图表立标', '自动巡检'], 0, 150)
    section(x + 30, y + 163, 680, '模型生成器')
    field(x + 30, y + 209, 325, '模型生成器_01', '名称')
    field(x + 382, y + 209, 328, 'stacker-01', '默认目标资产编号')
    field(x + 30, y + 292, 325, '60 秒', '有效期 TTL')
    field(x + 382, y + 292, 328, '跟随场景 MQTT 配置', '消息来源', select=True)
    field(x + 30, y + 375, 680, 'warehouse/asset/+', '订阅主题示例')
    check(x + 30, y + 445, '启用可选仓储设备流转绑定', False)
    notice(x + 30, y + 497, 680, '运行态隔离', '运行时生成的对象不写入场景文件。', 'blue')
    rect(x + 743, y + 142, 365, 445, p['soft'], 6, p['line'])
    text(x + 765, y + 180, '图表立标', 15, p['text'], 650)
    text(x + 765, y + 214, '将项目图表卡片拖入立标槽位。', 13, p['muted'])
    rect(x + 765, y + 238, 320, 125, p['input'], 5, p['line'], 1, 'stroke-dasharray="5 5"')
    icon('grid', x + 784, y + 260, p['accent'], 1.3)
    text(x + 818, y + 276, '图表卡片槽位', 14, p['text'], 600)
    text(x + 785, y + 319, '示例状态：尚未选择图表', 12, p['muted'])
    text(x + 765, y + 410, '图表资源与当前中台工程关联。', 12, p['muted'])
    text(x + 765, y + 438, '本地未绑定工程时显示空库。', 12, p['muted'])
    modal_footer(x, y, w, h, '保存配置')

@screen('10-scene-info', '场景信息与视角', '保存相机视角，查看资源加载与三角面统计。')
def scene_info(theme):
    draw_editor(theme, selection='none', inspector='scene')
    x, y, w, h = 443, 199, 1000, 640
    modal(x, y, w, h, '场景信息', '查看相机、资源和模型统计。')
    tabs(x + 30, y + 112, ['基础信息', '相机视角', '资源与统计'], 2, 150)
    notice(x + 30, y + 140, 940, '统计说明', '资源尚未加载完成或加载失败时，不将部分计数当作完整结果。', 'blue')
    section(x + 30, y + 254, 940, '资源明细', '示例数据')
    for xx, label in [(x + 45, '资源'), (x + 405, '类型'), (x + 600, '加载状态'), (x + 790, '三角面')]:
        text(xx, y + 297, label, 12, p['muted'], 600)
    for i, (name, typ, state, count) in enumerate([('conveyor_straight.glb', '模型', '已加载', '18,240'), ('rack_system.glb', '模型', '已加载', '42,980'), ('factory_environment.glb', '环境', '加载中', '—')]):
        yy = y + 318 + i * 53
        rect(x + 30, yy, 940, 50, p['soft'] if i % 2 == 0 else p['panel'])
        text(x + 45, yy + 31, name, 13, p['text'])
        text(x + 405, yy + 31, typ, 13, p['muted'])
        text(x + 600, yy + 31, state, 13, p['accent'] if state == '加载中' else p['muted'])
        text(x + 790, yy + 31, count, 13, p['text'])
    text(x + 30, y + 531, '合计：等待全部资源完成加载', 13, p['muted'])
    modal_footer(x, y, w, h, '完成')

def lighting_frame(theme, active):
    draw_editor(theme)
    x, y, w, h = 320, 120, 1280, 830
    modal(x, y, w, h, '光照与烘焙管理器', '配置场景照明、分类规则与静态间接光。')
    rect(x + 1, y + 79, 222, h - 150, p['soft'])
    line(x + 222, y + 79, x + 222, y + h - 70)
    manager_nav(x + 13, y + 102, active)
    notice(x + 13, y + 510, 196, '草稿未应用', '应用后可撤销。', 'blue', 64)
    return x, y, w, h

@screen('11-lighting', '光照与烘焙总览', '预设草稿、灯光、Blender 设置和烘焙预算预检。')
def lighting(theme):
    x, y, w, h = lighting_frame(theme, 0)
    section(x + 254, y + 120, 970, '总览与烘焙', '场景：智能分拣中心')
    field(x + 254, y + 171, 465, 'GLB 标准预览', '光照预设草稿', select=True)
    field(x + 755, y + 171, 469, '主光 + 场景灯光', '照明来源', select=True)
    text(x + 254, y + 253, '主光与补光', 14, p['text'], 650)
    toggle(x + 254, y + 272, '启用场景灯光', True)
    toggle(x + 527, y + 272, '启用实时阴影', True)
    field(x + 254, y + 351, 465, '自动', '计算设备', select=True)
    field(x + 755, y + 351, 469, 'Blender 4.x 安装路径', '烘焙程序')
    btn(x + 1110, y + 403, 114, '检测路径')
    text(x + 254, y + 444, '静态间接光由烘焙生成；直接照明与动态阴影仍实时计算。', 12, p['muted'])
    section(x + 254, y + 490, 970, '预算预检')
    field(x + 254, y + 535, 289, '2048', '贴图分辨率', select=True)
    field(x + 570, y + 535, 285, '中', '采样质量', select=True)
    field(x + 883, y + 535, 341, '未预检', '预算状态', disabled=True)
    notice(x + 254, y + 607, 970, '预设以草稿方式编辑', '先应用草稿，再进行预检或开始烘焙。', 'blue')
    line(x, y + h - 70, x + w, y + h - 70)
    btn(x + w - 422, y + h - 55, 126, '预检预算')
    btn(x + w - 281, y + h - 55, 128, '应用草稿')
    btn(x + w - 138, y + h - 55, 112, '开始烘焙', None, True)

@screen('12-light-rules', '光照分类规则', '按优先级设置分类规则，保留对象与部件例外。')
def light_rules(theme):
    x, y, w, h = lighting_frame(theme, 1)
    section(x + 254, y + 120, 970, '分类规则', '自上而下按字段优先')
    notice(x + 254, y + 143, 970, '规则草稿', '更靠上的规则优先；对象与部件已有例外不会被覆盖。', 'blue')
    btn(x + 1071, y + 231, 153, '添加规则', 'plus')
    rect(x + 254, y + 288, 970, 40, p['soft'], 4)
    for dx, label in [(15, '顺序'), (110, '规则名称'), (350, '匹配字段'), (585, '有效分类'), (770, '状态')]:
        text(x + 254 + dx, y + 314, label, 12, p['muted'], 650)
    rows = [('1', '静态建筑', '名称包含：建筑', '静态对象', '启用'), ('2', '仓储设备', '名称包含：堆垛', '动态设备', '启用'), ('3', '未匹配对象', '默认规则', '默认分类', '启用')]
    for i, row in enumerate(rows):
        yy = y + 328 + i * 65
        rect(x + 254, yy, 970, 65, p['panel'], 0, p['line'])
        for dx, val in [(15, row[0]), (110, row[1]), (350, row[2]), (585, row[3]), (770, row[4])]:
            text(x + 254 + dx, yy + 40, val, 13, p['text'] if dx != 770 else p['good'])
        text(x + 1197, yy + 40, '···', 18, p['muted'])
    text(x + 254, y + 588, '分类会影响预览与烘焙；对象详情显示其最终分类来源。', 13, p['muted'])
    modal_footer(x, y, w, h, '应用草稿')

@screen('13-light-objects', '光照对象与部件', '查看对象的有效分类来源，并设置对象或部件例外。')
def light_objects(theme):
    x, y, w, h = lighting_frame(theme, 2)
    section(x + 254, y + 120, 970, '对象与部件', '查看有效分类及来源')
    field(x + 254, y + 147, 385, '搜索对象名称')
    field(x + 654, y + 147, 210, '全部分类', select=True)
    field(x + 879, y + 147, 188, '全部来源', select=True)
    rect(x + 254, y + 216, 970, 39, p['soft'], 4)
    for dx, label in [(16, '场景对象'), (300, '部件'), (490, '有效分类'), (705, '分类来源')]:
        text(x + 254 + dx, y + 241, label, 12, p['muted'], 650)
    for i, row in enumerate([('输送机_03', '整体', '动态设备', '规则：仓储设备'), ('堆垛机_01', '整体', '动态设备', '对象例外'), ('货架区', '框架', '静态对象', '规则：静态建筑')]):
        yy = y + 255 + i * 68
        rect(x + 254, yy, 970, 68, p['tint'] if i == 1 else p['panel'], 0, p['line'])
        for dx, val in [(16, row[0]), (300, row[1]), (490, row[2]), (705, row[3])]:
            text(x + 254 + dx, yy + 41, val, 13, p['text'])
    section(x + 254, y + 526, 970, '选中对象：堆垛机_01')
    field(x + 254, y + 568, 400, '动态设备', '对象例外分类', select=True)
    text(x + 684, y + 590, '规则应用后保留此对象例外。', 13, p['muted'])
    modal_footer(x, y, w, h, '应用草稿')

@screen('14-bake-tasks', '烘焙任务与诊断', '查看预算、运行日志、失败原因和资源清理入口。')
def bake_tasks(theme):
    x, y, w, h = lighting_frame(theme, 3)
    section(x + 254, y + 120, 970, '任务与资源', '示例任务')
    notice(x + 254, y + 144, 970, '预算不足，任务已停止', '调整质量或设备配置后重新预检。现有场景与结果保持不变。', 'warn')
    rect(x + 254, y + 234, 970, 76, p['soft'], 5, p['line'])
    for dx, label, value in [(18, '任务阶段', '预算预检'), (255, '计算设备', '自动'), (493, '任务状态', '已停止'), (728, '光照结果', '未覆盖')]:
        text(x + 254 + dx, y + 260, label, 12, p['muted'])
        text(x + 254 + dx, y + 286, value, 14, p['text'], 600)
    section(x + 254, y + 353, 970, '任务日志')
    rect(x + 254, y + 383, 970, 207, p['input'], 5, p['line'])
    for i, msg in enumerate(['14:31:02  读取场景资源与分类规则', '14:31:03  检查本机 Blender 路径', '14:31:05  计算预算预检结果', '14:31:05  预算不足，任务停止；未覆盖现有结果']):
        text(x + 274, y + 415 + i * 37, msg, 13, p['warn'] if i == 3 else p['muted'])
    btn(x + 254, y + 617, 145, '调整烘焙设置')
    btn(x + 411, y + 617, 124, '重新预检')
    btn(x + 547, y + 617, 145, '查看临时资源')
    modal_footer(x, y, w, h, '关闭')

@screen('15-mqtt', 'MQTT 与本地模拟', '配置场景消息连接与本地模拟，展示未连接状态。')
def mqtt(theme):
    draw_editor(theme)
    x, y, w, h = 340, 116, 1240, 845
    modal(x, y, w, h, 'MQTT 配置与本地模拟', '场景级连接配置与模拟消息；示例地址和内容不代表实际服务。')
    tabs(x + 30, y + 113, ['连接配置', '本地模拟'], 0, 140)
    section(x + 30, y + 165, 550, '场景连接')
    toggle(x + 30, y + 186, '启用 MQTT', False)
    pill(x + 437, y + 182, 143, '未连接')
    field(x + 30, y + 267, 550, 'ws://127.0.0.1:9001', '服务地址示例')
    field(x + 30, y + 350, 550, 'warehouse/asset/+', '订阅主题')
    field(x + 30, y + 433, 263, '智能分拣中心', '作用范围', disabled=True)
    field(x + 317, y + 433, 263, '运行预览', '生效时机', disabled=True)
    notice(x + 30, y + 515, 550, '编辑态与运行态隔离', '连接与模拟不会把运行态对象写入场景。', 'blue')
    line(x + 615, y + 140, x + 615, y + 720)
    section(x + 649, y + 165, 560, '本地模拟')
    field(x + 649, y + 221, 266, 'stacker-01', '资产编号')
    field(x + 939, y + 221, 270, '1000 ms', '发送间隔')
    field(x + 649, y + 304, 560, 'warehouse/asset/stacker-01', '模拟主题')
    text(x + 649, y + 390, '示例消息', 13, p['muted'], 500)
    rect(x + 649, y + 406, 560, 150, p['input'], 5, p['line'])
    for i, s in enumerate(['{', '  "assetId": "stacker-01",', '  "state": "idle"', '}']):
        text(x + 667, y + 434 + i * 30, s, 13, p['text'])
    btn(x + 649, y + 583, 180, '启动本地模拟')
    text(x + 649, y + 655, '模拟未运行；请先检查场景绑定配置。', 12, p['muted'])
    modal_footer(x, y, w, h, '保存配置')

@screen('16-runtime', '运行预览与只读 Viewer', '运行态场景、模拟状态、资源加载与退出预览。')
def runtime(theme):
    titlebar(theme, '运行预览')
    rect(0, 40, 1920, 56, p['panel'])
    icon('cube', 24, 58, p['accent'], 1)
    text(54, 73, '智能分拣中心', 15, p['text'], 650)
    pill(214, 55, 112, '运行预览', 'blue')
    text(365, 73, '视角漫游  /  只读场景', 13, p['muted'])
    btn(1731, 49, 160, '退出预览', None, True, 38)
    add('<svg x="0" y="96" width="1920" height="956" viewBox="280 96 1326 716" preserveAspectRatio="xMidYMid slice" overflow="hidden">')
    rect(280, 96, 1326, 716, 'url(#viewport)')
    add(SCENE_CLEAN)
    add('</svg>')
    rect(28, 120, 270, 205, p['panel'], 6, p['line'])
    text(48, 153, '运行预览', 15, p['text'], 650)
    pill(48, 173, 102, '本地模拟', 'blue')
    pill(162, 173, 105, '未连接')
    line(48, 215, 278, 215)
    text(48, 245, '消息主题', 12, p['muted'])
    text(48, 269, 'warehouse/asset/+', 12, p['text'])
    text(48, 300, '编辑态场景不会被运行态修改。', 11, p['muted'])
    rect(1516, 120, 376, 230, p['panel'], 6, p['line'])
    text(1538, 155, '场景对象', 15, p['text'], 650)
    text(1538, 190, '堆垛机_01', 18, p['text'], 650)
    text(1538, 222, '资产编号', 12, p['muted'])
    text(1644, 222, 'stacker-01', 13, p['text'])
    text(1538, 253, '消息状态', 12, p['muted'])
    text(1644, 253, '等待模拟消息', 13, p['text'])
    notice(1538, 276, 332, '示例信息', '不代表真实设备在线状态。', 'blue', 57)
    rect(735, 988, 454, 42, '#203546', 5, '#4a687d')
    text(961, 1014, '鼠标右键旋转视角    ·    滚轮缩放', 12, '#d9e6ef', 450, 'text-anchor="middle"')
    status('运行预览')

@screen('17-export', '保存与 Web 导出', '保存场景 JSON，检查依赖并导出独立只读 Viewer。')
def export_web(theme):
    draw_editor(theme)
    x, y, w, h = 390, 145, 1140, 790
    modal(x, y, w, h, '保存与导出', '保存场景，或导出可部署的只读 Viewer。')
    tabs(x + 30, y + 112, ['保存场景', 'Web 导出', '发布至中台'], 1, 150)
    section(x + 30, y + 166, 640, 'Web 导出')
    field(x + 30, y + 216, 640, 'ZIP 压缩包', '导出形式', select=True)
    field(x + 30, y + 300, 492, 'D:/TwinExports/warehouse-viewer.zip', '输出位置')
    btn(x + 534, y + 300, 136, '选择位置')
    check(x + 30, y + 379, '包含场景引用的模型、环境、天空盒和 CAD')
    check(x + 30, y + 416, '包含脚本、贴图和已生成的光照产物')
    check(x + 30, y + 453, '包含独立只读 Viewer 与外置配置')
    notice(x + 30, y + 513, 640, '部署说明', '通过 HTTP / HTTPS 访问 Viewer，并启用硬件加速 WebGL。', 'blue')
    rect(x + 700, y + 142, 410, 462, p['soft'], 6, p['line'])
    text(x + 723, y + 179, '导出前检查', 15, p['text'], 650)
    for i, (label, value) in enumerate([('场景文件', '待检查'), ('模型与环境依赖', '待检查'), ('天空盒兼容缓存', '待检查'), ('Viewer 模板兼容性', '待检查'), ('光照产物', '待检查')]):
        yy = y + 215 + i * 53
        text(x + 723, yy, label, 13, p['text'])
        pill(x + 1005, yy - 20, 80, value)
        line(x + 723, yy + 17, x + 1085, yy + 17)
    text(x + 723, y + 525, '检查失败时保留原因并允许修复。', 12, p['muted'])
    modal_footer(x, y, w, h, '检查并导出')

@screen('18-publish', '发布至数据中台', '选择中台工程、核验资源依赖与发布状态。')
def publish(theme):
    draw_editor(theme)
    x, y, w, h = 390, 145, 1140, 790
    modal(x, y, w, h, '保存与导出', '将当前场景发布到指定的中台项目。')
    tabs(x + 30, y + 112, ['保存场景', 'Web 导出', '发布至中台'], 2, 150)
    section(x + 30, y + 166, 640, '发布目标')
    field(x + 30, y + 216, 640, 'https://example.local', '服务地址示例')
    field(x + 30, y + 300, 640, '智能分拣中心', '目标项目', select=True)
    field(x + 30, y + 384, 640, 'warehouse-scene', '场景名称')
    check(x + 30, y + 462, '同时上传当前场景依赖的项目资源')
    notice(x + 30, y + 523, 640, '发布期间保护', '发布进行中不切换项目或返回首页。', 'blue')
    rect(x + 700, y + 142, 410, 462, p['soft'], 6, p['line'])
    text(x + 723, y + 179, '发布前检查', 15, p['text'], 650)
    for i, label in enumerate(['当前场景与资源引用', '天空盒与兼容缓存', '光照产物和 Viewer 模板', '目标项目与工作区']):
        yy = y + 230 + i * 60
        icon('check', x + 723, yy - 13, p['subtle'], .8)
        text(x + 751, yy, label, 13, p['text'])
        text(x + 1086, yy, '待检查', 12, p['muted'], 400, 'text-anchor="end"')
    text(x + 723, y + 525, '失败时显示具体问题与重试入口。', 12, p['muted'])
    modal_footer(x, y, w, h, '检查并发布')

@screen('19-recovery', '资源与发布失败恢复', '资源缺失、同步失败和导出失败的恢复路径。')
def recovery(theme):
    draw_editor(theme)
    x, y, w, h = 368, 135, 1184, 810
    modal(x, y, w, h, '诊断与恢复', '以下为示例异常状态；问题解决后可重试当前操作。')
    pill(x + 30, y + 98, 110, '资源问题', 'danger')
    pill(x + 150, y + 98, 110, '同步问题', 'warn')
    pill(x + 270, y + 98, 110, '导出检查')
    issues = [
        ('模型资源缺失', '引用文件 conveyor_straight.glb 无法找到。', '重新导入或定位文件；当前场景未被替换。', '重新定位', 'danger'),
        ('中台天空盒同步失败', '网络或服务暂不可用；已保留上次成功的缓存。', '检查中台连接后重试，场景仍可使用可用缓存。', '重新同步', 'warn'),
        ('Viewer 模板不兼容', '当前模板缺少场景需要的天空盒能力。', '选择兼容模板后重新执行导出检查。', '查看详情', 'warn'),
    ]
    for i, (title, body, detail, action, kind) in enumerate(issues):
        yy = y + 149 + i * 160
        rect(x + 30, yy, 1124, 140, p['soft'], 6, p['line'])
        icon('warning', x + 49, yy + 22, p['danger'] if kind == 'danger' else p['warn'], 1.15)
        text(x + 82, yy + 36, title, 15, p['text'], 650)
        text(x + 82, yy + 67, body, 13, p['muted'])
        text(x + 82, yy + 94, detail, 12, p['muted'])
        btn(x + 955, yy + 48, 145, action)
    text(x + 30, y + 664, '控制台与任务日志可提供更多诊断信息。', 12, p['muted'])
    modal_footer(x, y, w, h, '关闭')

@screen('20-unsaved', '未保存与退出保护', '离开场景时保存、更改放弃或取消操作。')
def unsaved(theme):
    draw_editor(theme)
    x, y, w, h = 575, 295, 770, 420
    modal(x, y, w, h, '场景尚未保存', '返回首页或关闭前，请处理未保存的修改。')
    icon('warning', x + 35, y + 125, p['warn'], 1.5)
    text(x + 79, y + 147, '“智能分拣中心”有未保存的更改', 17, p['text'], 650)
    text(x + 79, y + 182, '保存后可继续本次操作；放弃更改会丢失本次修改。', 13, p['muted'])
    notice(x + 79, y + 220, 620, '运行预览将停止', '返回首页后会清理当前场景并停止预览。', 'blue')
    line(x, y + h - 76, x + w, y + h - 76)
    btn(x + 282, y + h - 59, 120, '取消')
    btn(x + 415, y + h - 59, 130, '放弃更改')
    btn(x + 558, y + h - 59, 172, '保存后继续', None, True)

@screen('21-appearance', '设置与主题切换', '在明亮与暗黑风格之间切换，保持一致的操作布局。')
def appearance(theme):
    draw_home(theme)
    x, y, w, h = 380, 151, 1160, 780
    modal(x, y, w, h, '设置', '调整桌面工作环境与外观。')
    rect(x + 1, y + 79, 225, h - 150, p['soft'])
    line(x + 226, y + 79, x + 226, y + h - 70)
    for i, label in enumerate(['外观', '本地工作区', '数据中台', '关于']):
        yy = y + 105 + i * 54
        if i == 0: rect(x + 14, yy, 196, 41, p['tint'], 5)
        text(x + 29, yy + 27, label, 14, p['accent'] if i == 0 else p['muted'], 600 if i == 0 else 450)
    section(x + 260, y + 126, 864, '界面主题')
    text(x + 260, y + 173, '选择适合当前环境的工作界面。', 13, p['muted'])
    for i, (name, t) in enumerate([('明亮风格', 'light'), ('暗黑风格', 'dark')]):
        px = x + 260 + i * 434
        selected = theme == t
        rect(px, y + 205, 405, 290, p['panel'], 7, p['primary'] if selected else p['line'], 2 if selected else 1)
        pp = PALETTES[t]
        rect(px + 15, y + 220, 375, 216, pp['app'], 5)
        rect(px + 15, y + 220, 375, 25, pp['title'], 5)
        rect(px + 15, y + 245, 76, 191, pp['nav'])
        rect(px + 91, y + 245, 208, 144, '#263c4e')
        rect(px + 299, y + 245, 91, 191, pp['panel'])
        rect(px + 101, y + 266, 88, 8, pp['primary'], 3)
        rect(px + 111, y + 310, 148, 45, '#718590', 4)
        rect(px + 312, y + 270, 62, 9, pp['line'], 3)
        rect(px + 312, y + 292, 62, 9, pp['line'], 3)
        rect(px + 312, y + 314, 62, 9, pp['line'], 3)
        text(px + 18, y + 470, name, 14, p['text'], 650)
        if selected: pill(px + 313, y + 450, 72, '当前', 'blue')
    notice(x + 260, y + 541, 838, '布局一致', '主题切换只改变视觉样式，不改变场景内容和面板位置。', 'blue')
    modal_footer(x, y, w, h, '完成')

@screen('22-empty-home', '首次使用与空状态', '没有最近场景时，提供清晰的新建和打开入口。')
def empty_home(theme):
    draw_home(theme, empty=True)

@screen('23-resource-library', '资源库分类与图片', '浏览模型、环境、天空盒、CAD、图片、图表、POI 和特效。')
def resource_library(theme):
    draw_editor(theme, asset_tab='模型')
    x, y, w, h = 300, 120, 1320, 840
    modal(x, y, w, h, '项目资源库', '资源与当前工程关联；所示条目均为示例。')
    rect(x + 1, y + 79, 170, h - 150, p['soft'])
    line(x + 171, y + 79, x + 171, y + h - 70)
    for i, label in enumerate(['模型', '环境', '天空盒', 'CAD', '图片', '图表', 'POI', '特效']):
        yy = y + 96 + i * 51
        if label == '图片': rect(x + 12, yy, 147, 40, p['tint'], 5)
        text(x + 26, yy + 26, label, 14, p['accent'] if label == '图片' else p['muted'], 600 if label == '图片' else 450)
    section(x + 199, y + 123, 756, '图片资源')
    field(x + 199, y + 151, 478, '按名称、图标 Key 或分类搜索')
    btn(x + 688, y + 151, 120, '同步资源', 'rotate')
    btn(x + 820, y + 151, 135, '全部分类')
    names = ['向右箭头', '向左箭头', '向上箭头', '向下箭头', '设备标记', '位置标记']
    for i, label in enumerate(names):
        xx = x + 199 + (i % 3) * 252
        yy = y + 224 + (i // 3) * 174
        rect(xx, yy, 235, 153, p['panel'], 5, p['primary'] if i == 0 else p['line'])
        rect(xx + 1, yy + 1, 233, 103, p['soft'], 4)
        if i < 4:
            add(f'<g transform="translate({xx + 118} {yy + 52}) rotate({[0, 180, -90, 90][i]})">')
            path('M-28 0 H28 M10 -17 28 0 10 17', p['accent'], 4)
            add('</g>')
        else:
            icon('cube' if i == 4 else 'grid', xx + 101, yy + 34, p['accent'], 1.8)
        text(xx + 13, yy + 132, label, 13, p['text'], 550)
        text(xx + 220, yy + 132, '内置' if i < 4 else '中台', 11, p['muted'], 400, 'text-anchor="end"')
    notice(x + 199, y + 608, 756, '图片来源', '内置箭头与中台同步图片可拖到支持的贴图参数中。', 'blue')
    line(x + 985, y + 105, x + 985, y + h - 100)
    text(x + 1010, y + 131, '资源详情', 15, p['text'], 650)
    rect(x + 1010, y + 161, 279, 155, p['soft'], 5, p['line'])
    add(f'<g transform="translate({x + 1149} {y + 239})">')
    path('M-45 0 H45 M22 -21 45 0 22 21', p['accent'], 5)
    add('</g>')
    text(x + 1010, y + 357, '向右箭头', 15, p['text'], 650)
    text(x + 1010, y + 388, '来源：内置资源', 12, p['muted'])
    text(x + 1010, y + 418, '用途：参数贴图', 12, p['muted'])
    text(x + 1010, y + 466, '本地图片手动导入暂未提供。', 12, p['muted'])
    modal_footer(x, y, w, h, '完成')

@screen('24-model-appearance', '模型参数与贴图', '编辑模型包提供的外观参数，并从已登记图片中选择贴图。')
def model_appearance(theme):
    draw_editor(theme)
    x, y, w, h = 412, 145, 1096, 790
    modal(x, y, w, h, '模型参数与外观', '具体可编辑参数由当前模型包提供；不是通用材质节点编辑器。')
    tabs(x + 30, y + 113, ['模型参数', '贴图参数'], 1, 150)
    section(x + 30, y + 164, 610, '输送机_03 / 参数示例')
    field(x + 30, y + 211, 610, '向右箭头', '方向标识贴图', select=True)
    text(x + 30, y + 279, '从项目已登记的图片或模型包允许的相对路径选择。', 12, p['muted'])
    field(x + 30, y + 329, 292, '默认', '颜色参数', select=True)
    field(x + 348, y + 329, 292, '1.00', '外观参数')
    notice(x + 30, y + 399, 610, '实例参数', '参数值随场景保存；重新导入时仅保留仍有效的同名参数。', 'blue')
    btn(x + 30, y + 508, 160, '选择图片资源')
    btn(x + 204, y + 508, 136, '恢复默认')
    rect(x + 677, y + 143, 388, 450, p['soft'], 6, p['line'])
    text(x + 697, y + 177, '对象预览', 14, p['text'], 650)
    add(f'<svg x="{x + 697}" y="{y + 202}" width="348" height="187" viewBox="0 0 200 90" preserveAspectRatio="xMidYMid meet">')
    asset_preview(0, 0, 0)
    add('</svg>')
    text(x + 697, y + 443, '显示具体模型包提供的参数。', 13, p['muted'])
    text(x + 697, y + 474, '图片资源可拖放到贴图槽位。', 13, p['muted'])
    modal_footer(x, y, w, h, '应用参数')

@screen('25-environment-transform', '环境位姿与显示', '调整环境位置、旋转、统一尺寸、透明度与显隐。')
def environment_transform(theme):
    draw_editor(theme, inspector='scene', asset_tab='环境')
    x, y, w, h = 405, 140, 1110, 800
    modal(x, y, w, h, '环境属性', '环境资源独立于场景层级，可配置姿态与外观。')
    section(x + 30, y + 122, 615, '当前环境')
    field(x + 30, y + 173, 615, 'factory_environment.glb', '资源', select=True)
    field(x + 30, y + 252, 290, '默认变体', '环境变体', select=True)
    field(x + 345, y + 252, 300, '厘米（cm）', '源单位', select=True)
    for j, (label, vals) in enumerate([('位置（m）', ['0.00', '0.00', '0.00']), ('旋转（°）', ['0.00', '0.00', '0.00'])]):
        yy = y + 332 + j * 80
        text(x + 30, yy - 11, label, 13, p['muted'], 500)
        for i, axis in enumerate('XYZ'):
            field(x + 30 + i * 205, yy, 190, vals[i], prefix=axis)
    field(x + 30, y + 500, 290, '1.00', '统一缩放')
    field(x + 345, y + 500, 300, '100%', '透明度')
    toggle(x + 30, y + 567, '显示环境', True)
    rect(x + 680, y + 124, 398, 474, p['soft'], 6, p['line'])
    text(x + 701, y + 160, '环境预览', 15, p['text'], 650)
    thumbnail(x + 701, y + 180, 356, 226)
    text(x + 701, y + 448, '重新导入成功后替换当前环境。', 12, p['muted'])
    btn(x + 701, y + 478, 156, '重新导入', 'upload')
    btn(x + 871, y + 478, 156, '重置位姿')
    modal_footer(x, y, w, h, '应用设置')

@screen('26-cad', 'CAD 参考图', '查看 DXF 线稿、单位换算、图层、线色及透明度。')
def cad(theme):
    draw_editor(theme, inspector='scene', asset_tab='环境')
    x, y, w, h = 393, 140, 1134, 800
    modal(x, y, w, h, 'CAD 参考图', '使用二维线稿作为场景布局参考，不提供完整 CAD 图元编辑。')
    section(x + 30, y + 121, 560, '参考资源')
    field(x + 30, y + 169, 560, 'workshop-layout.dxf', '源文件')
    field(x + 30, y + 248, 267, '毫米（mm）', '源文件单位', select=True)
    field(x + 323, y + 248, 267, '0.001', '换算到米')
    field(x + 30, y + 329, 267, '#8FB4CB', '线稿颜色')
    field(x + 323, y + 329, 267, '65%', '透明度')
    field(x + 30, y + 410, 267, '4 个图层', '图层统计', disabled=True)
    field(x + 323, y + 410, 267, '42 × 28 m', '包围盒示例', disabled=True)
    notice(x + 30, y + 487, 560, '文件依赖', '源文件移动或删除后，需要重新定位或导入。', 'warn')
    rect(x + 623, y + 120, 480, 444, '#263b4b', 6)
    text(x + 645, y + 152, '线稿预览示意', 14, '#d5e4ef', 650)
    for i in range(9): line(x + 655, y + 182 + i * 37, x + 1066, y + 182 + i * 37, '#3d5567', .8)
    for i in range(12): line(x + 655 + i * 37, y + 182, x + 655 + i * 37, y + 478, '#3d5567', .8)
    rect(x + 700, y + 205, 280, 195, 'none', 0, '#8fb8ce', 2)
    rect(x + 720, y + 225, 90, 66, 'none', 0, '#d6b268', 2)
    rect(x + 830, y + 225, 125, 66, 'none', 0, '#8fb8ce', 2)
    rect(x + 720, y + 312, 235, 65, 'none', 0, '#8fb8ce', 2)
    line(x + 680, y + 425, x + 998, y + 425, '#d6b268', 1)
    text(x + 840, y + 449, '42 m', 12, '#d6b268', 500, 'text-anchor="middle"')
    modal_footer(x, y, w, h, '应用设置')

@screen('27-chart-link', '图表立标与场景联动', '从当前中台工程选择图表卡片，并绑定到场景立标。')
def chart_link(theme):
    draw_editor(theme, selection='图表立标_01', asset_tab='POI')
    x, y, w, h = 360, 135, 1200, 810
    modal(x, y, w, h, '图表立标', '将当前工程的图表卡片绑定到场景对象。')
    section(x + 30, y + 123, 705, '项目图表资源', '示例数据')
    field(x + 30, y + 150, 460, '搜索图表名称')
    btn(x + 507, y + 150, 145, '同步图表', 'rotate')
    for i, label in enumerate(['设备运行卡片', '仓储状态卡片', '产线信息卡片']):
        yy = y + 215 + i * 110
        rect(x + 30, yy, 705, 96, p['tint'] if i == 0 else p['panel'], 6, p['primary'] if i == 0 else p['line'])
        rect(x + 45, yy + 15, 66, 66, p['soft'], 5)
        icon('grid', x + 68, yy + 37, p['accent'], 1.1)
        text(x + 130, yy + 38, label, 14, p['text'], 650)
        text(x + 130, yy + 67, '来源：当前中台项目', 12, p['muted'])
        pill(x + 630, yy + 32, 80, '已选择' if i == 0 else '可绑定', 'blue' if i == 0 else 'neutral')
    notice(x + 30, y + 578, 705, '绑定说明', '卡片可拖入立标槽位；拖到场景空白处不会创建大屏。', 'blue')
    line(x + 765, y + 106, x + 765, y + 700)
    text(x + 795, y + 131, '立标设置', 15, p['text'], 650)
    field(x + 795, y + 176, 365, '图表立标_01', '场景对象')
    field(x + 795, y + 258, 365, '设备运行卡片', '图表槽位', select=True)
    field(x + 795, y + 340, 365, '堆垛机_01', '关联对象', select=True)
    check(x + 795, y + 416, '允许图表请求选择 / 聚焦对象')
    check(x + 795, y + 452, '接收 Viewer 点击选择结果')
    text(x + 795, y + 518, '未绑定中台工程时，图表库显示空状态。', 12, p['muted'])
    modal_footer(x, y, w, h, '保存绑定')

@screen('28-light-details', '灯光类型与参数', '选择灯光类型，设置有效参数并区分阴影能力。')
def light_details(theme):
    draw_editor(theme)
    x, y, w, h = 405, 135, 1110, 810
    modal(x, y, w, h, '灯光设置', '灯光参数随类型变化；预设更改先进入草稿。')
    section(x + 30, y + 122, 634, '场景灯光')
    field(x + 30, y + 169, 302, '方向光', '灯光类型', select=True)
    field(x + 355, y + 169, 309, '主光_01', '灯光名称')
    field(x + 30, y + 251, 302, '#FFFFFF', '颜色')
    field(x + 355, y + 251, 309, '1.00', '强度')
    field(x + 30, y + 333, 302, '45°', '俯仰角')
    field(x + 355, y + 333, 309, '135°', '方向角')
    toggle(x + 30, y + 407, '参与场景照明', True)
    toggle(x + 355, y + 407, '启用实时阴影', True)
    notice(x + 30, y + 480, 634, '阴影能力因灯光类型而异', '点光和聚光可投实时阴影；半球光和矩形面光不具备同等能力。', 'blue')
    rect(x + 695, y + 121, 382, 455, p['soft'], 6, p['line'])
    text(x + 715, y + 158, '可选灯光类型', 15, p['text'], 650)
    for i, label in enumerate(['方向光', '点光', '聚光灯', '矩形面光', '半球光']):
        yy = y + 184 + i * 57
        if i == 0: rect(x + 715, yy, 341, 46, p['tint'], 5)
        icon('sun', x + 731, yy + 13, p['accent'] if i == 0 else p['muted'], .9)
        text(x + 764, yy + 30, label, 14, p['accent'] if i == 0 else p['text'], 600 if i == 0 else 450)
    modal_footer(x, y, w, h, '应用草稿')

@screen('29-save', '保存场景文件', '选择 JSON 场景文件位置，并保留项目资源依赖。')
def save_scene(theme):
    draw_editor(theme)
    x, y, w, h = 465, 193, 990, 694
    modal(x, y, w, h, '保存场景', '将当前场景配置保存为 JSON 文件。')
    field(x + 30, y + 144, 640, '智能分拣中心', '场景名称')
    field(x + 30, y + 226, 640, 'D:/TwinProjects/智能分拣中心/scene-01.json', '保存位置')
    btn(x + 686, y + 226, 166, '选择位置', 'folder')
    field(x + 30, y + 308, 310, 'JSON 场景文件', '文件类型', disabled=True)
    field(x + 360, y + 308, 310, '项目内资源引用', '资源方式', disabled=True)
    notice(x + 30, y + 386, 824, '资源引用', '模型、贴图和 CAD 等依赖需要随工程保留；仅移动 JSON 可能无法恢复资源。', 'warn')
    rect(x + 30, y + 486, 824, 90, p['soft'], 5, p['line'])
    text(x + 49, y + 518, '保存内容', 14, p['text'], 650)
    text(x + 49, y + 547, '层级与变换、对象参数、资源引用、灯光、相机和场景设置。', 12, p['muted'])
    modal_footer(x, y, w, h, '保存场景')

@screen('30-viewer-loading', 'Viewer 加载与就绪', '展示资源加载、首帧验证，以及未完成时的提示。')
def viewer_loading(theme):
    rect(0, 0, 1920, 40, p['title'])
    line(0, 39.5, 1920, 39.5)
    rect(17, 9, 23, 23, p['primary'], 6)
    icon('cube', 21, 11, '#ffffff', .83)
    text(51, 26, 'Twin Viewer', 16, p['text'], 700)
    text(960, 25, '智能分拣中心', 12, p['muted'], 450, 'text-anchor="middle"')
    add('<svg x="0" y="40" width="1920" height="1012" viewBox="280 96 1326 716" preserveAspectRatio="xMidYMid slice" overflow="hidden">')
    rect(280, 96, 1326, 716, 'url(#viewport)')
    add(SCENE_CLEAN)
    add('</svg>')
    rect(0, 40, 1920, 1012, '#091a28', extra='opacity=".70"')
    x, y, w, h = 625, 320, 670, 430
    rect(x, y, w, h, p['panel'], 8, p['line'])
    rect(x + 301, y + 38, 68, 68, p['tint'], 9)
    icon('cube', x + 321, y + 57, p['accent'], 1.8)
    text(x + 335, y + 153, '正在加载场景', 22, p['text'], 700, 'text-anchor="middle"')
    text(x + 335, y + 190, '正在准备资源与验证首帧，请稍候。', 14, p['muted'], 450, 'text-anchor="middle"')
    rect(x + 77, y + 230, 516, 8, p['line'], 4)
    rect(x + 77, y + 230, 310, 8, p['primary'], 4)
    text(x + 77, y + 269, '资源加载中（示例状态）', 13, p['muted'])
    text(x + 593, y + 269, '3 / 5', 13, p['text'], 600, 'text-anchor="end"')
    notice(x + 77, y + 304, 516, '等待全部资源', '超时或失败时保留未完成提示，不显示为已就绪。', 'blue')
    status('Viewer 加载中')

def gallery(items):
    cards = []
    for index, (slug, label, description, _) in enumerate(items, 1):
        tiles = []
        for theme, name in [('light', '明亮'), ('dark', '暗黑')]:
            tiles.append(f'''<figure data-theme="{theme}">
              <a href="{theme}/{slug}.png" target="_blank" title="打开原图"><img loading="lazy" src="{theme}/{slug}.png" alt="{escape(label)} · {name}主题"></a>
              <figcaption><span>{name}主题</span><span><a href="{theme}/{slug}.png" download>PNG</a><a href="{theme}/{slug}.svg" download>SVG</a></span></figcaption>
            </figure>''')
        cards.append(f'''<article><div class="screenhead"><div><span class="num">{index:02}</span><h2>{escape(label)}</h2><p>{escape(description)}</p></div></div><div class="pair">{''.join(tiles)}</div></article>''')
    body = ''.join(cards)
    return f'''<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Twin Studio · 全链路 UI 设计图</title><style>
:root{{color-scheme:light;--ink:#263e55;--muted:#70869a;--line:#d7e3ed;--accent:#286abb;--bg:#eff4f8}}
*{{box-sizing:border-box}}body{{margin:0;background:var(--bg);font:15px/1.6 "Microsoft YaHei UI","Microsoft YaHei",system-ui,sans-serif;color:var(--ink)}}
header{{background:#e5eef6;border-bottom:1px solid var(--line)}}.wrap{{max-width:1540px;margin:auto;padding:32px 32px 22px}}
.brand{{font-size:15px;font-weight:700;color:#315d88;letter-spacing:.02em}}h1{{font-size:29px;line-height:1.3;margin:12px 0 8px}}header p{{color:var(--muted);margin:0;max-width:950px}}
.controls{{display:flex;gap:8px;margin:20px 0 0;flex-wrap:wrap}}button{{background:white;border:1px solid var(--line);padding:8px 17px;border-radius:5px;color:var(--ink);font:inherit;cursor:pointer}}button[aria-pressed="true"]{{background:var(--accent);color:white;border-color:var(--accent)}}button:focus-visible,a:focus-visible{{outline:3px solid #75aef0;outline-offset:3px}}
main{{max-width:1540px;margin:auto;padding:6px 32px 60px}}.note{{color:var(--muted);font-size:13px;margin:16px 0 24px}}
article{{border-top:1px solid var(--line);padding:26px 0 30px}}.screenhead>div{{display:flex;align-items:baseline;gap:14px;flex-wrap:wrap}}.num{{color:#6388a8;font-variant-numeric:tabular-nums;font-weight:700}}h2{{font-size:19px;margin:0}}.screenhead p{{margin:0;color:var(--muted);font-size:13px}}
.pair{{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;margin-top:14px}}figure{{margin:0;background:white;border:1px solid var(--line);border-radius:7px;overflow:hidden}}figure>a{{display:block;background:#dce5ec}}figure img{{display:block;width:100%;height:auto}}figcaption{{display:flex;justify-content:space-between;align-items:center;padding:9px 13px;color:#536f88;font-size:13px}}figcaption span:last-child{{display:flex;gap:13px}}a{{color:var(--accent);text-decoration:none}}a:hover{{text-decoration:underline}}.hidden{{display:none}}body.single .pair{{grid-template-columns:minmax(0,1fr)}}
footer{{max-width:1540px;margin:auto;padding:0 32px 38px;color:var(--muted);font-size:12px}}@media(max-width:760px){{.wrap,main,footer{{padding-left:16px;padding-right:16px}}.pair{{grid-template-columns:1fr}}h1{{font-size:24px}}}}
</style></head><body><header><div class="wrap"><div class="brand">Twin Studio / 设计交付</div><h1>数字孪生编辑器 · 全链路 UI</h1>
<p>{len(items)} 个关键界面，每个界面包含明亮与暗黑版本。点击缩略图查看 1920 × 1080 原图，或下载 SVG 矢量稿。页面内容和数据均为设计示例，不代表功能已实现。</p>
<div class="controls" role="group" aria-label="选择主题"><button type="button" data-filter="both" aria-pressed="true">双主题</button><button type="button" data-filter="light" aria-pressed="false">只看明亮</button><button type="button" data-filter="dark" aria-pressed="false">只看暗黑</button></div></div></header>
<main><p class="note">建议先查看主流程：项目入口 → 资源与场景 → 照明烘焙 → MQTT 与预览 → 保存发布 → 异常恢复；后续页面补充资源、参数和加载细节。</p>{body}</main>
<footer>参考功能来源：<a href="https://github.com/wy32428011/babylon-3d-plus/blob/8df21dc9b70e5c131943e29242286699540fcae8/README.md">babylon-3d-plus README</a>。设计对齐功能范围，目标技术栈保持 Three.js + Electron + React + TypeScript。</footer>
<script>for(const b of document.querySelectorAll('[data-filter]'))b.addEventListener('click',()=>{{const f=b.dataset.filter;for(const t of document.querySelectorAll('[data-filter]'))t.setAttribute('aria-pressed',t===b?'true':'false');document.body.classList.toggle('single',f!=='both');for(const v of document.querySelectorAll('figure[data-theme]'))v.classList.toggle('hidden',f!=='both'&&v.dataset.theme!==f)}});</script></body></html>'''

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--only', help='只生成指定 slug（逗号分隔）；默认为全部')
    args = parser.parse_args()
    selected = set(args.only.split(',')) if args.only else None
    generated = []
    for slug, label, description, draw in SCREENS:
        if selected is not None and slug not in selected:
            continue
        for theme in ('light', 'dark'):
            begin(label, theme)
            draw(theme)
            svg = finish()
            target = ROOT / theme / f'{slug}.svg'
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(svg, encoding='utf-8')
            generated.append(str(target))
    (ROOT / 'index.html').write_text(gallery(SCREENS), encoding='utf-8')
    manifest = [{'slug': slug, 'title': label, 'description': description} for slug, label, description, _ in SCREENS]
    (ROOT / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'screen_count': len(SCREENS), 'svg_generated': len(generated), 'index': str(ROOT / 'index.html')}, ensure_ascii=False))

if __name__ == '__main__':
    main()
