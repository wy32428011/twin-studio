from pathlib import Path
from html import escape
import json
import os
import subprocess
import tempfile

OUT = Path(__file__).resolve().parent
W, H = 1920, 1080
parts = []

def add(s):
    parts.append(s)

def rect(x, y, w, h, fill, r=0, stroke=None, sw=1, extra=''):
    add(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{r}" fill="{fill}"' + (f' stroke="{stroke}" stroke-width="{sw}"' if stroke else '') + f' {extra}/>')

def line(x1, y1, x2, y2, color='#dce3e9', width=1, extra=''):
    add(f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="{color}" stroke-width="{width}" stroke-linecap="round" {extra}/>')

def text(x, y, value, size=14, color='#324252', weight=400, extra=''):
    add(f'<text x="{x}" y="{y}" font-size="{size}" fill="{color}" font-weight="{weight}" {extra}>{escape(str(value))}</text>')

def poly(points, fill, stroke=None, width=1, extra=''):
    coords = ' '.join(f'{x:.2f},{y:.2f}' for x, y in points)
    add(f'<polygon points="{coords}" fill="{fill}"' + (f' stroke="{stroke}" stroke-width="{width}"' if stroke else '') + f' {extra}/>')

def path(d, color='#697b8a', width=1.6, fill='none', extra=''):
    add(f'<path d="{d}" fill="{fill}" stroke="{color}" stroke-width="{width}" stroke-linecap="round" stroke-linejoin="round" {extra}/>')

def icon(name, x, y, color='#6c7c8c', scale=1):
    shapes = {
        'cube': 'M9 1 17 5.5 17 14.5 9 19 1 14.5 1 5.5 Z M1 5.5 9 10 17 5.5 M9 10 V19 M5 3.3 13 7.8',
        'folder': 'M1 5 V16 Q1 18 3 18 H16 Q18 18 18 16 V7 Q18 5 16 5 H9 L7 2 H3 Q1 2 1 4 Z',
        'search': 'M14 8 A6 6 0 1 1 2 8 A6 6 0 1 1 14 8 M12.5 12.5 18 18',
        'eye': 'M1 10 Q9 -1 17 10 Q9 21 1 10 Z M12 10 A3 3 0 1 1 6 10 A3 3 0 1 1 12 10',
        'lock': 'M5 8 V5 A4 4 0 0 1 13 5 V8 M3 8 H15 V18 H3 Z M9 12 V14',
        'unlock': 'M13 5 A4 4 0 0 0 5 5 V8 M3 8 H15 V18 H3 Z M9 12 V14',
        'plus': 'M9 2 V16 M2 9 H16',
        'chevron': 'M6 5 11 10 6 15',
        'down': 'M4 7 9 12 14 7',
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
        'trash': 'M2 5 H16 M6 2 H12 M4 5 5 18 H13 L14 5 M8 8 V14 M11 8 V14',
        'reset': 'M3 7 A7 7 0 1 1 3 13 M3 2 V7 H8',
        'home': 'M1 9 9 2 17 9 M3 8 V18 H15 V8 M7 18 V12 H11 V18',
        'settings': 'M2 5 H17 M2 10 H17 M2 15 H17 M6 2 V8 M12 7 V13 M7 12 V18',
    }
    add(f'<g transform="translate({x} {y}) scale({scale})">')
    path(shapes[name], color)
    add('</g>')

def button(x, y, w, label, ico=None, primary=False):
    rect(x, y, w, 34, '#286abb' if primary else '#ffffff', 5, None if primary else '#d5dfe8')
    if ico:
        icon(ico, x + 11, y + 7, '#ffffff' if primary else '#5c7185', .9)
    text(x + (35 if ico else w / 2), y + 22, label, 13, '#ffffff' if primary else '#3d5268', 550, '' if ico else 'text-anchor="middle"')

def field(x, y, w, value, prefix=None):
    rect(x, y, w, 33, '#f7f9fb', 4, '#dce4eb')
    if prefix:
        color = {'X': '#ba6267', 'Y': '#4a8b78', 'Z': '#517ca7'}[prefix]
        text(x + 9, y + 21, prefix, 11, color, 650)
    text(x + w - 10, y + 21, value, 12, '#374b5f', 450, 'text-anchor="end"')

add(f'''<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">
<title>Twin Studio 数字孪生编辑器 — UI 设计稿</title>
<desc>独立设计的桌面三维编辑器概念图。功能分类参考 babylon-3d-plus，示例内容不是运行数据。</desc>
<defs>
  <linearGradient id="viewport" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#2c4052"/><stop offset="1" stop-color="#192733"/></linearGradient>
  <linearGradient id="thumb" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#edf2f6"/><stop offset="1" stop-color="#e4ebf1"/></linearGradient>
  <radialGradient id="light"><stop stop-color="#5e7a8c" stop-opacity=".20"/><stop offset="1" stop-color="#5e7a8c" stop-opacity="0"/></radialGradient>
  <filter id="shadow" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="13"/></filter>
  <clipPath id="sceneClip"><rect x="280" y="96" width="1326" height="716"/></clipPath>
</defs>
<g font-family="'Microsoft YaHei UI','Microsoft YaHei','Segoe UI',sans-serif">
''')
rect(0, 0, W, H, '#f4f7fa')
rect(0, 0, W, 40, '#e9eff4')
rect(0, 40, W, 56, '#ffffff')
line(0, 39.5, W, 39.5, '#dce4eb')
line(0, 95.5, W, 95.5, '#dce4eb')
rect(17, 9, 23, 23, '#286abb', 6)
icon('cube', 21, 11, '#ffffff', .83)
text(50, 26, 'Twin Studio', 16, '#253d55', 700)
for x, label in [(220, '文件'), (280, '编辑'), (340, '创建'), (400, '视图'), (460, '工具'), (520, '帮助')]:
    text(x, 25, label, 13, '#52687c')
text(1000, 25, '数字孪生场景编辑器', 12, '#718398', 450, 'text-anchor="middle"')
line(1790, 20, 1802, 20, '#6f8091', 1.2)
rect(1840, 14, 11, 11, 'none', 0, '#6f8091')
line(1884, 14, 1896, 26, '#6f8091', 1.2)
line(1896, 14, 1884, 26, '#6f8091', 1.2)
icon('home', 19, 55, '#5f7892', .9)
text(48, 64, '智能分拣中心', 14, '#2c4258', 650)
text(48, 83, '本地项目 / scene-01', 11, '#8292a2')
icon('down', 245, 59, '#7c8e9e', .85)
line(279.5, 40, 279.5, 96)
icon('undo', 302, 59)
icon('redo', 341, 59, '#a2b0bd')
line(377, 55, 377, 80)
for x, name in [(398, 'pointer'), (446, 'move'), (494, 'rotate'), (542, 'scale')]:
    if name == 'move':
        rect(x - 10, 50, 38, 37, '#e7effa', 5)
    icon(name, x, 59, '#286abb' if name == 'move' else '#637b91')
line(583, 55, 583, 80)
text(604, 73, '世界坐标', 12, '#526a80')
icon('down', 670, 59, '#72889a', .8)
button(709, 51, 78, '阵列', 'array')
button(1202, 51, 139, '光照与烘焙', 'sun')
button(1352, 51, 121, 'MQTT 配置', 'plug')
button(1484, 51, 90, '导出', 'upload')
button(1618, 51, 106, '保存', 'save')
button(1736, 51, 157, '运行预览', 'play', True)

rect(0, 96, 280, 956, '#f9fbfd')
line(279.5, 96, 279.5, 1052)
text(19, 125, '场景层级', 15, '#2b4258', 650)
icon('plus', 216, 108, '#758b9f', .9)
text(252, 124, '···', 20, '#758b9f', 600, 'text-anchor="middle"')
rect(16, 145, 248, 34, '#edf2f7', 5)
icon('search', 27, 153, '#8a9aaa', .8)
text(51, 168, '搜索场景对象', 12, '#91a0ae')
icon('down', 17, 199, '#70869a', .85)
icon('cube', 42, 197, '#6587a8', .85)
text(69, 212, '智能分拣中心', 13, '#3d556d', 600)
rows = [
    (251, '建筑与地面', 'folder', 0),
    (290, '货架区', 'folder', 0),
    (329, '输送系统', 'folder', 0),
    (368, '输送机_01', 'cube', 1),
    (407, '输送机_02', 'cube', 1),
    (446, '输送机_03', 'cube', 1),
    (485, '转弯输送机_01', 'cube', 1),
    (524, '堆垛机_01', 'cube', 0),
    (563, '堆垛机_02', 'cube', 0),
    (602, '指示标牌', 'folder', 0),
    (641, '灯光', 'folder', 0),
]
line(42, 344, 42, 476, '#d8e2ec')
for y, label, ico, indent in rows:
    selected = label == '输送机_03'
    if selected:
        rect(0, y - 26, 280, 37, '#e5effb')
        rect(0, y - 26, 3, 37, '#286abb')
    if ico == 'folder':
        icon('down' if label == '输送系统' else 'chevron', 17, y - 14, '#7e91a3', .7)
    ix = 58 if indent else 42
    icon(ico, ix, y - 17, '#286abb' if selected else '#8ba0b5', .8)
    text(ix + 27, y - 2, label, 12.5, '#245b98' if selected else '#4d647a', 600 if selected else 400)
    icon('eye', 220, y - 15, '#8c9cac' if not selected else '#668cb5', .7)
    icon('lock' if label == '建筑与地面' else 'unlock', 248, y - 15, '#99a8b6', .65)
line(16, 967, 264, 967)
icon('settings', 20, 987, '#68829a', .9)
text(49, 1002, '场景设置', 13, '#496379', 550)
icon('chevron', 244, 988, '#879bac', .8)
text(20, 1030, '将资源拖入视口，开始场景编排', 11, '#97a6b4')

rect(280, 96, 1326, 716, 'url(#viewport)')
add('<g clip-path="url(#sceneClip)">')
add('<ellipse cx="979" cy="405" rx="640" ry="400" fill="url(#light)"/>')
# 场景仅用于展示空间层级，不代表项目已经具备运行模型或实时数据。
A, B, C = 28.5, 13.5, 31
OX, OY = 905, 282

def p(x, y, z=0):
    return (OX + (x - y) * A, OY + (x + y) * B - z * C)

def ground_line(x1, y1, x2, y2, color, width=1, z=0.012, extra=''):
    a, b = p(x1, y1, z), p(x2, y2, z)
    line(*a, *b, color, width, extra)

def shade(color, factor):
    c = color.lstrip('#')
    vals = [int(c[i:i+2], 16) for i in (0, 2, 4)]
    return '#' + ''.join(f'{min(255, max(0, int(v * factor))):02x}' for v in vals)

shadow = [p(-.2, -.2, -.3), p(22.5, -.2, -.3), p(22.5, 15.5, -.3), p(-.2, 15.5, -.3)]
poly(shadow, '#09121b', extra='filter="url(#shadow)" opacity=".72"')
poly([p(0, 15), p(22, 15), p(22, 15, -.25), p(0, 15, -.25)], '#384c5b')
poly([p(22, 0), p(22, 15), p(22, 15, -.25), p(22, 0, -.25)], '#304453')
poly([p(0, 0), p(22, 0), p(22, 15), p(0, 15)], '#74828c', '#8c9ba5', .7)
for x in range(1, 22):
    ground_line(x, 0, x, 15, '#84929c', .55)
for y in range(1, 15):
    ground_line(0, y, 22, y, '#84929c', .55)
for y in (7.2, 8.1, 13.6):
    ground_line(.9, y, 21, y, '#ddc68c', 2.2, extra='stroke-dasharray="10 9" opacity=".8"')
for x in (1, 20.8):
    ground_line(x, .8, x, 14, '#d1d8da', 1.3, extra='opacity=".6"')

objects = []
def box(x, y, z, w, d, h, color, edge=False):
    objects.append((x + y + (w + d) / 2, x, y, z, w, d, h, color, edge))

def rack(x, y, bays=4):
    length, depth = bays * 2.25, 1.4
    for xx in [x + i * 2.25 for i in range(bays + 1)]:
        for yy in (y, y + depth):
            box(xx, yy, .05, .11, .11, 4.1, '#41698a')
            box(xx - .06, yy - .06, 0, .23, .23, .07, '#425562')
    for z in (.4, 1.65, 2.9, 4.0):
        for yy in (y + .04, y + depth - .02):
            box(x, yy, z, length, .10, .13, '#c89b58')
        if z < 3.0:
            box(x, y, z + .12, length, depth, .055, '#84939c')
            for i in range(bays):
                for j in range(2):
                    bx, by = x + i * 2.25 + .22 + j * .92, y + .16
                    box(bx, by, z + .18, .76, 1.03, .88, '#bca98b', True)
                    box(bx + .34, by, z + 1.06, .075, 1.03, .008, '#8d806d')

rack(2, 1.1, 4)
rack(2, 4.0, 4)
rack(14.5, 1.2, 2)

for x in (4.2, 13.0):
    y = 6.25 if x < 10 else 4.7
    box(x - .35, y - .15, .02, 1.2, 1.6, .23, '#d5ac55')
    box(x, y, .22, .18, 1.1, 4.0, '#d9b25d')
    box(x + .7, y, .22, .18, 1.1, 4.0, '#c99c47')
    box(x, y, 4.13, .88, 1.1, .20, '#e1bb6c')
    box(x + .25, y + .2, .4, .35, .7, 3.8, '#455966')
    box(x - .16, y + .2, 1.1, 1.2, .8, .23, '#c2cad0')
    box(x - .16, y + 1.0, 1.1, .18, 1.0, .10, '#a9b5be')
    box(x + .75, y + 1.0, 1.1, .18, 1.0, .10, '#a9b5be')

for x in (2.8, 6.4, 10.0, 13.6, 17.2):
    y, w, d = 10.2, 3.4, 1.05
    for lx in (x + .2, x + w - .32):
        for ly in (y + .12, y + d - .24):
            box(lx, ly, .04, .12, .12, .78, '#536a79')
            box(lx - .07, ly - .07, .01, .26, .26, .05, '#3a505f')
    box(x, y, .79, w, d, .12, '#445d6c')
    box(x, y, .86, w, .10, .13, '#c4cdd2')
    box(x, y + d - .10, .86, w, .10, .13, '#b0bdc6')
    for k in range(14):
        box(x + .12 + k * .235, y + .11, .90, .09, .83, .04, '#a4b5bf')
for x, y in [(5.2, 10.33), (8.1, 10.30), (17.9, 10.32)]:
    box(x, y, .97, .78, .72, .7, '#baa68b', True)
    box(x + .35, y, 1.67, .08, .72, .01, '#817465')
for x in (18.8, 20.0):
    box(x, 6.8, .02, .85, .70, 1.75, '#bcc8d0')
    box(x + .04, 7.49, .26, .74, .02, 1.35, '#7894a6')
    box(x + .30, 7.52, 1.29, .25, .03, .20, '#314b5b')
    box(x + .68, 7.52, 1.02, .045, .02, .11, '#d4dce0')
for x in (2.2, 3.6, 5.0):
    box(x, 13.0, .01, 1.0, .95, .14, '#97856b')
    box(x + .06, 13.06, .15, .88, .83, .7, '#b6a087', True)

for _, x, y, z, w, d, h, col, edge in sorted(objects, key=lambda item: (item[0], item[3])):
    st = shade(col, .7) if edge else None
    poly([p(x, y + d, z), p(x + w, y + d, z), p(x + w, y + d, z + h), p(x, y + d, z + h)], shade(col, .80), st, .45)
    poly([p(x + w, y, z), p(x + w, y + d, z), p(x + w, y + d, z + h), p(x + w, y, z + h)], shade(col, .67), st, .45)
    poly([p(x, y, z + h), p(x + w, y, z + h), p(x + w, y + d, z + h), p(x, y + d, z + h)], shade(col, 1.10), st, .45)

sx, sy, sw, sd = 9.97, 10.17, 3.46, 1.11
for z in (.02, 1.06):
    pts = [p(sx, sy, z), p(sx + sw, sy, z), p(sx + sw, sy + sd, z), p(sx, sy + sd, z)]
    for a, b in zip(pts, pts[1:] + pts[:1]):
        line(*a, *b, '#f1ba66', 1.7, 'opacity=".94"')
for x, y in [(sx, sy), (sx + sw, sy), (sx + sw, sy + sd), (sx, sy + sd)]:
    line(*p(x, y, .02), *p(x, y, 1.06), '#f1ba66', 1.4)
gx, gy = p(11.75, 10.72, 1.1)
line(gx, gy, gx + 66, gy + 31, '#ef8a85', 3)
poly([(gx + 66, gy + 31), (gx + 53, gy + 30), (gx + 59, gy + 20)], '#ef8a85')
line(gx, gy, gx - 60, gy + 29, '#72a9eb', 3)
poly([(gx - 60, gy + 29), (gx - 48, gy + 28), (gx - 53, gy + 18)], '#72a9eb')
line(gx, gy, gx, gy - 73, '#78c8b0', 3)
poly([(gx, gy - 73), (gx - 6, gy - 59), (gx + 6, gy - 59)], '#78c8b0')
add(f'<circle cx="{gx}" cy="{gy}" r="5" fill="#eef5fc" stroke="#273d50" stroke-width="2"/>')
text(gx + 72, gy + 38, 'X', 12, '#ef9c97', 600)
text(gx - 76, gy + 39, 'Z', 12, '#89b8f1', 600)
text(gx + 9, gy - 73, 'Y', 12, '#8ed6c2', 600)
rect(gx + 100, gy - 24, 114, 33, '#263d50', 5, '#52738d', 1)
icon('cube', gx + 109, gy - 18, '#f1ba66', .8)
text(gx + 135, gy - 3, '输送机_03', 12, '#d8e6f1', 550)
line(gx + 100, gy - 7, gx + 38, gy + 3, '#8da7b9', 1, 'stroke-dasharray="3 3"')
add('</g>')
rect(300, 114, 95, 32, '#1e3040', 5, '#466073', 1)
icon('cube', 310, 120, '#9bb2c6', .75)
text(335, 135, '透视', 12, '#c3d3df')
icon('down', 373, 121, '#9bb2c6', .65)
rect(405, 114, 98, 32, '#1e3040', 5, '#466073', 1)
icon('grid', 415, 120, '#a6bacb', .75)
text(440, 135, '实体着色', 11, '#c3d3df')
# 视角导航是示意性控件，不展示虚构的帧率或设备在线状态。
cx, cy = 1538, 149
poly([(cx, cy - 30), (cx + 26, cy - 15), (cx, cy), (cx - 26, cy - 15)], '#7890a3', '#a2b4c1', .65)
poly([(cx - 26, cy - 15), (cx, cy), (cx, cy + 30), (cx - 26, cy + 15)], '#526c82', '#a2b4c1', .65)
poly([(cx, cy), (cx + 26, cy - 15), (cx + 26, cy + 15), (cx, cy + 30)], '#3f5a70', '#a2b4c1', .65)
text(cx, cy - 11, '上', 10, '#eff5f8', 500, 'text-anchor="middle"')
text(cx - 14, cy + 9, '前', 10, '#e7eff6', 500, 'text-anchor="middle"')
text(cx + 14, cy + 9, '右', 10, '#d8e5ef', 500, 'text-anchor="middle"')
text(304, 789, '鼠标右键旋转视角', 11, '#8da4b8')
text(445, 789, '滚轮缩放', 11, '#8da4b8')
text(1569, 789, '示例场景', 11, '#8da4b8', 400, 'text-anchor="end"')

rect(1606, 96, 314, 956, '#fbfcfe')
line(1606.5, 96, 1606.5, 1052, '#d3dde7')
text(1626, 125, '属性检查器', 15, '#2d445c', 650)
icon('settings', 1876, 108, '#8295a7', .85)
line(1606, 144, 1920, 144)
rect(1626, 160, 36, 36, '#e8f0f8', 6)
icon('cube', 1635, 167, '#4379ad', 1)
text(1673, 177, '输送机_03', 16, '#2c465f', 650)
text(1673, 197, '输送系统 / 参数化模型', 11, '#8799aa')
text(1631, 229, '属性', 13, '#286abb', 650)
text(1726, 229, '模型参数', 13, '#8395a6')
line(1606, 241, 1920, 241)
rect(1627, 238, 34, 3, '#286abb', 1)
text(1626, 270, '名称', 12, '#7d8e9e')
rect(1626, 283, 274, 34, '#f7f9fb', 4, '#dce4eb')
text(1638, 305, '输送机_03', 13, '#40586e')
for x, label, on in [(1626, '显示', True), (1773, '锁定', False)]:
    text(x, 350, label, 12, '#6f8294')
    rect(x + 45, 335, 31, 17, '#4382c6' if on else '#c6d2dd', 9)
    add(f'<circle cx="{x + (68 if on else 53)}" cy="343.5" r="6.5" fill="white"/>')
line(1626, 373, 1900, 373)
icon('down', 1625, 389, '#778fa4', .65)
text(1647, 403, '变换', 13, '#3e576f', 650)
icon('reset', 1879, 389, '#8c9eae', .8)
for yy, label, vals in [(429, '位置（m）', ['4.20', '0.00', '2.40']), (497, '旋转（°）', ['0.00', '90.00', '0.00']), (565, '缩放', ['1.00', '1.00', '1.00'])]:
    text(1626, yy, label, 12, '#7b8e9f')
    for i, prefix in enumerate('XYZ'):
        field(1626 + i * 94, yy + 12, 86, vals[i], prefix)
line(1626, 630, 1900, 630)
icon('down', 1625, 647, '#778fa4', .65)
text(1647, 661, '模型参数', 13, '#3e576f', 650)
for yy, label, value in [(682, '长度', '6.00 m'), (727, '宽度', '0.80 m'), (772, '高度', '0.90 m'), (817, '方向', '正向')]:
    text(1626, yy + 21, label, 12, '#75899b')
    field(1735, yy, 165, value)
line(1626, 873, 1900, 873)
icon('sun', 1626, 889, '#6888a4', .85)
text(1651, 905, '光照与烘焙', 13, '#3e576f', 650)
text(1626, 930, '跟随场景光照规则', 12, '#8699a9')
button(1626, 948, 274, '打开光照与烘焙管理器')
text(1626, 1016, '属性修改作用于当前选中对象', 11, '#9ba8b4')

rect(280, 812, 1326, 240, '#f7f9fc')
line(280, 812, 1606, 812, '#cdd9e3')
text(304, 841, '资源', 14, '#286abb', 650)
text(374, 841, '控制台', 14, '#8797a8')
rect(302, 853, 33, 3, '#286abb', 1)
rect(1198, 822, 235, 31, '#edf2f7', 5)
icon('search', 1208, 829, '#93a3b2', .8)
text(1233, 843, '搜索项目资源', 12, '#94a3b1')
button(1450, 820, 136, '导入模型', 'plus')
line(280, 859, 1606, 859, '#e3e9ef')
for i, label in enumerate(['模型', '环境', '天空盒', '图片', 'POI', '特效']):
    x = 302 + i * 77
    if i == 0:
        rect(x - 8, 870, 61, 25, '#e5eef9', 4)
    text(x + 22, 887, label, 12, '#2c6cab' if i == 0 else '#7f91a2', 600 if i == 0 else 450, 'text-anchor="middle"')
text(1585, 887, '项目内资源', 11, '#93a1ae', 400, 'text-anchor="end"')

def mini_box(x, y, w, h, depth, col):
    poly([(x, y), (x + w, y + w * .4), (x + w - depth, y + w * .4 + depth * .4), (x - depth, y + depth * .4)], shade(col, 1.1))
    poly([(x - depth, y + depth * .4), (x + w - depth, y + w * .4 + depth * .4), (x + w - depth, y + w * .4 + depth * .4 + h), (x - depth, y + depth * .4 + h)], shade(col, .84))
    poly([(x + w, y + w * .4), (x + w - depth, y + w * .4 + depth * .4), (x + w - depth, y + w * .4 + depth * .4 + h), (x + w, y + w * .4 + h)], shade(col, .68))

asset_labels = ['直线输送机', '转弯输送机', '堆垛机', '立体货架', '托盘货物', '工业控制柜']
for i, label in enumerate(asset_labels):
    x, y, w = 301 + i * 214, 908, 201
    rect(x, y, w, 124, '#ffffff', 5, '#5590cb' if i == 0 else '#dce5ee', 1.3 if i == 0 else 1)
    rect(x + 1, y + 1, w - 2, 90, 'url(#thumb)', 4)
    ax, ay = x + 65, y + 23
    if i in (0, 1):
        for dx, dy in [(4, 10), (65, 34)]:
            mini_box(ax + dx, ay + dy, 5, 27, 5, '#8195a3')
        mini_box(ax, ay, 82, 7, 29, '#a7b9c6')
        for k in range(9):
            line(ax + k * 9 - 2, ay + k * 3.6 + 2, ax + k * 9 - 25, ay + k * 3.6 + 11, '#667d90', 1.2)
        if i == 1:
            mini_box(ax + 70, ay + 30, 21, 7, 38, '#a7b9c6')
    elif i == 2:
        mini_box(ax + 7, ay + 47, 65, 7, 33, '#caa14f')
        mini_box(ax + 21, ay - 5, 9, 60, 10, '#d7ae58')
        mini_box(ax + 48, ay + 5, 9, 60, 10, '#d7ae58')
        mini_box(ax + 19, ay - 8, 41, 7, 13, '#ddba72')
        mini_box(ax + 17, ay + 24, 35, 4, 28, '#9babb7')
    elif i == 3:
        for xx in (0, 35, 70):
            mini_box(ax + xx, ay - 8 + xx * .4, 4, 59, 4, '#527f9f')
        for hh in (0, 23, 46):
            mini_box(ax - 2, ay - 6 + hh, 76, 3, 25, '#b9a06c')
            if hh < 40:
                mini_box(ax + 4, ay + hh - 4, 20, 17, 18, '#b5a187')
                mini_box(ax + 34, ay + hh + 8, 20, 17, 18, '#b5a187')
    elif i == 4:
        mini_box(ax + 8, ay + 26, 64, 6, 40, '#9b896e')
        mini_box(ax + 13, ay - 4, 52, 34, 32, '#bca98e')
        line(ax + 34, ay + 5, ax + 34, ay + 38, '#8f816f', 3)
    else:
        mini_box(ax + 16, ay - 6, 47, 57, 30, '#a7bac7')
        poly([(ax - 11, ay + 11), (ax + 30, ay + 27), (ax + 30, ay + 64), (ax - 11, ay + 48)], '#7f9aaf')
        rect(ax + 1, ay + 25, 12, 9, '#345267', 1)
    text(x + 12, y + 112, label, 12, '#4c647b', 500)
    text(x + w - 12, y + 112, '模型', 10, '#9aabb9', 400, 'text-anchor="end"')

rect(0, 1052, 1920, 28, '#e7eef4')
line(0, 1052, 1920, 1052, '#d2dee8')
add('<circle cx="19" cy="1066" r="3" fill="#477faf"/>')
text(30, 1070, '编辑模式', 11, '#627c94')
text(299, 1070, '已选中：输送机_03', 11, '#627c94')
text(485, 1070, '单位：米', 11, '#8396a7')
text(1898, 1070, 'UI 设计稿 · 示例场景 · 非运行截图', 11, '#7c90a3', 400, 'text-anchor="end"')
add('</g></svg>')

svg = ''.join(parts)
svg_path = OUT / 'twin-studio-ui.svg'
png_path = OUT / 'twin-studio-ui.png'
html_path = OUT / 'twin-studio-ui.html'
svg_path.write_text(svg, encoding='utf-8')
html_path.write_text('<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Twin Studio UI 设计稿</title><style>html,body{margin:0;width:1920px;height:1080px;overflow:hidden;background:#e7eef4}svg{display:block}</style>' + svg + '</html>', encoding='utf-8')

browsers = [Path(r'C:\Program Files\Google\Chrome\Application\chrome.exe'), Path(r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe')]
browser = next((p for p in browsers if p.is_file()), None)
result = {'svg': str(svg_path), 'svg_bytes': svg_path.stat().st_size}
if browser:
    # 独立临时配置隔离用户浏览器；浏览器仅用于把本地设计源文件导出为 PNG。
    with tempfile.TemporaryDirectory(prefix='twin-ui-export-') as profile:
        args = [str(browser), '--headless=new', '--disable-gpu', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--force-device-scale-factor=1', '--window-size=1920,1080', '--screenshot=' + str(png_path), '--user-data-dir=' + profile, html_path.as_uri()]
        proc = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=90)
        result['renderer_exit_code'] = proc.returncode
        if png_path.is_file():
            result['png'] = str(png_path)
            result['png_bytes'] = png_path.stat().st_size
        else:
            result['render_error'] = proc.stderr.decode('utf-8', errors='replace')[-1500:]
print(json.dumps(result, ensure_ascii=False))
