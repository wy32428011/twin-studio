from pathlib import Path
from html import escape
import ast
import json
import subprocess
import tempfile
import xml.etree.ElementTree as ET

OUT = Path(__file__).resolve().parent
W, H = 1920, 1080
shared = ast.parse((OUT / 'make_ui_design.py').read_text(encoding='utf-8'))
names = {'add', 'rect', 'line', 'text', 'poly', 'path', 'icon'}
functions = [node for node in shared.body if isinstance(node, ast.FunctionDef) and node.name in names]
# 只复用绘图函数，避免执行原脚本并覆写已交付的编辑器设计图。
context = {'parts': [], 'escape': escape}
exec(compile(ast.Module(body=functions, type_ignores=[]), '<shared-drawing-functions>', 'exec'), context)
globals().update({name: context[name] for name in names})
parts = context['parts']

ET.register_namespace('', 'http://www.w3.org/2000/svg')
ns = {'s': 'http://www.w3.org/2000/svg'}
editor = ET.parse(OUT / 'twin-studio-ui.svg').getroot()
defs = ET.tostring(editor.find('s:defs', ns), encoding='unicode')
scene = editor.find(".//s:g[@clip-path='url(#sceneClip)']", ns)
if scene is None:
    raise ValueError('编辑器设计源文件中缺少示例场景')
scene_svg = ET.tostring(scene, encoding='unicode')


def button(x, y, w, label, ico=None, primary=False, h=42):
    rect(x, y, w, h, '#286abb' if primary else '#ffffff', 5, None if primary else '#d3dee8')
    if ico:
        icon(ico, x + 16, y + (h - 18) / 2, '#ffffff' if primary else '#58748e', .95)
    text(x + (43 if ico else w / 2), y + h / 2 + 5, label, 14, '#ffffff' if primary else '#3d566e', 550, '' if ico else 'text-anchor="middle"')


def clock(x, y, color='#7b91a5'):
    add(f'<circle cx="{x + 8}" cy="{y + 8}" r="7" fill="none" stroke="{color}" stroke-width="1.4"/>')
    path(f'M{x + 8} {y + 3.5} V{y + 8} L{x + 11.5} {y + 10}', color, 1.3)


def warehouse(x, y, w, h, mode='meet'):
    rect(x, y, w, h, '#263b4b', 5)
    add(f'<svg x="{x}" y="{y}" width="{w}" height="{h}" viewBox="430 145 1135 650" preserveAspectRatio="xMidYMin {mode}" overflow="hidden">')
    rect(280, 96, 1326, 716, 'url(#viewport)')
    add(scene_svg)
    add('</svg>')


def shade(color, factor):
    return '#' + ''.join(f'{min(255, int(int(color[i:i+2], 16) * factor)):02x}' for i in (1, 3, 5))


def miniature(x, y, w, h, kind):
    add(f'<svg x="{x}" y="{y}" width="{w}" height="{h}" viewBox="0 0 400 190" overflow="hidden">')
    rect(0, 0, 400, 190, '#263b4b')
    objects = []

    def p(a, b, z=0):
        return (200 + (a - b) * 12.5, 29 + (a + b) * 6.0 - z * 15)

    def box(a, b, z, bw, bd, bh, col):
        objects.append((a + b + (bw + bd) / 2, a, b, z, bw, bd, bh, col))

    def rail(a, b, length):
        box(a, b, .85, length, .8, .16, '#acbdc8')
        box(a + .06, b + .09, 1.02, length - .12, .62, .025, '#59717f')
        for t in range(int(length * 4)):
            box(a + .1 + t * .25, b + .11, 1.045, .08, .58, .025, '#c6d1d6')
        for aa in (a + .2, a + length - .3):
            for bb in (b + .12, b + .56):
                box(aa, bb, .02, .13, .13, .83, '#718795')

    poly([p(0, 0, -.12), p(13, 0, -.12), p(13, 10, -.12), p(0, 10, -.12)], '#152733')
    poly([p(0, 0), p(13, 0), p(13, 10), p(0, 10)], '#83919b')
    for a in range(1, 13):
        line(*p(a, 0), *p(a, 10), '#95a2aa', .4)
    for b in range(1, 10):
        line(*p(0, b), *p(13, b), '#95a2aa', .4)

    if kind == 'assembly':
        rail(1.0, 7.5, 10.5)
        for aa, bb in [(2.5, 4.2), (7.3, 4.1), (9.1, 1.8)]:
            box(aa, bb, .02, 1.4, 1.2, .3, '#a7b3ba')
            box(aa + .38, bb + .32, .32, .6, .6, 1.3, '#d39655')
            box(aa + .25, bb + .25, 1.55, .82, .8, .45, '#b97d42')
            box(aa + .55, bb + .38, 1.98, 1.5, .43, .42, '#e5ab68')
            box(aa + 1.62, bb + .4, 1.23, .42, .4, .8, '#d49754')
            box(aa + 1.66, bb + .48, .99, .32, .24, .27, '#536b7b')
        for aa in (1.4, 5.9, 10.4):
            box(aa, 1.0, .02, 1.5, 1.0, 2.2, '#becbd2')
            box(aa + .1, 2.0, 1.25, .9, .02, .5, '#557589')
        for aa in (1, 4, 7, 10, 12):
            box(aa, .4, .02, .09, .09, 1.4, '#d2af62')
        box(1, .4, 1.3, 11.1, .09, .08, '#d2af62')
    elif kind == 'campus':
        poly([p(.2, 7.8), p(12.8, 7.8), p(12.8, 9.3), p(.2, 9.3)], '#53636c')
        line(*p(.3, 8.55), *p(12.7, 8.55), '#d6d4bd', 1, 'stroke-dasharray="4 4"')
        for aa, bb, bw, bd, bh in [(1.2, 1.2, 6.2, 2.1, 2), (2.2, 4.4, 8.7, 2.0, 1.8), (8.6, 1.3, 3.0, 2.1, 2.3)]:
            box(aa, bb, .05, bw, bd, bh, '#c2d0db')
            box(aa - .1, bb - .1, bh + .05, bw + .2, bd + .2, .14, '#829eb3')
            box(aa + .2, bb + bd, bh * .5, bw - .4, .03, .55, '#668ba5')
            box(aa + bw - .05, bb + .18, bh * .5, .08, bd - .36, .55, '#577d98')
        for aa, bb in [(1, 7.4), (3.5, 7.4), (6, 7.4), (8.5, 7.4), (11, 7.4), (.5, 1.3), (.5, 3.4), (.5, 5.4), (12.2, 1.4), (12.2, 4), (12.2, 6.3)]:
            box(aa, bb, .02, .14, .14, .45, '#8b846b')
            box(aa - .26, bb - .26, .4, .65, .65, .65, '#66896b')
            box(aa - .12, bb - .12, 1, .39, .39, .3, '#789a78')
    else:
        for aa, bb, ll in [(1, 2, 7), (3, 5.2, 8.5), (1.6, 8, 9.5)]:
            rail(aa, bb, ll)
        for aa, bb in [(4.8, 2.1), (8, 5.3), (3.2, 8.1)]:
            box(aa, bb, 1.06, .7, .58, .55, '#bca88e')
        for aa in (10.0, 11.0):
            box(aa, 1.5, .03, .7, .65, 1.7, '#b8c8d3')
            box(aa + .1, 2.16, .9, .37, .02, .35, '#47677c')

    for _, aa, bb, z, bw, bd, bh, col in sorted(objects, key=lambda o: (o[0], o[3])):
        poly([p(aa, bb + bd, z), p(aa + bw, bb + bd, z), p(aa + bw, bb + bd, z + bh), p(aa, bb + bd, z + bh)], shade(col, .84))
        poly([p(aa + bw, bb, z), p(aa + bw, bb + bd, z), p(aa + bw, bb + bd, z + bh), p(aa + bw, bb, z + bh)], shade(col, .69))
        poly([p(aa, bb, z + bh), p(aa + bw, bb, z + bh), p(aa + bw, bb + bd, z + bh), p(aa, bb + bd, z + bh)], shade(col, 1.08))
    add('</svg>')


add(f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">')
add('<title>Twin Studio 首页 UI 设计稿</title><desc>项目工作台的独立视觉设计。页面中的项目、时间和路径均为示例内容，并非应用运行截图。</desc>')
add(defs)
add('<g font-family="\'Microsoft YaHei UI\',\'Microsoft YaHei\',\'Segoe UI\',sans-serif">')
rect(0, 0, 1920, 1080, '#f4f7fa')
rect(0, 0, 1920, 40, '#e9eff4')
line(0, 39.5, 1920, 39.5, '#d7e2eb')
rect(17, 9, 23, 23, '#286abb', 6)
icon('cube', 21, 11, '#ffffff', .83)
text(50, 26, 'Twin Studio', 16, '#253d55', 700)
text(1000, 25, '数字孪生场景编辑器', 12, '#718398', 450, 'text-anchor="middle"')
line(1790, 20, 1802, 20, '#6f8091', 1.2)
rect(1840, 14, 11, 11, 'none', 0, '#6f8091')
line(1884, 14, 1896, 26, '#6f8091', 1.2)
line(1896, 14, 1884, 26, '#6f8091', 1.2)

rect(0, 40, 244, 1012, '#edf3f8')
line(243.5, 40, 243.5, 1052, '#d7e2eb')
text(26, 94, '工作空间', 15, '#3e576e', 650)
rect(12, 126, 220, 48, '#dceafa', 5)
rect(0, 126, 3, 48, '#286abb')
icon('home', 28, 140, '#286abb', 1.1)
text(62, 157, '项目工作台', 16, '#286abb', 600)
icon('folder', 28, 199, '#6d849a', 1.1)
text(62, 217, '本地项目', 15, '#526d85')
icon('grid', 28, 257, '#6d849a', 1.1)
text(62, 275, '中台项目', 15, '#526d85')
line(25, 891, 218, 891, '#dce6ee')
add('<circle cx="38" cy="927" r="10" fill="none" stroke="#758b9f" stroke-width="1.5"/>')
text(38, 932, '?', 15, '#758b9f', 600, 'text-anchor="middle"')
text(62, 933, '使用帮助', 15, '#607a92')
icon('settings', 28, 975, '#758b9f', 1.1)
text(62, 992, '设置', 15, '#607a92')

text(284, 79, '工作空间  /  项目工作台', 13, '#7b90a4')
text(284, 126, '项目工作台', 30, '#273f56', 700)
text(284, 160, '从上次的场景继续，或创建一个新项目。', 15, '#7c90a3')
button(1523, 101, 168, '新建项目', 'plus', True, 44)
button(1707, 101, 173, '打开项目', 'folder', False, 44)

rect(284, 195, 1596, 387, '#ffffff', 8, '#dce5ed')
text(308, 226, '继续编辑', 16, '#405a71', 650)
warehouse(308, 245, 990, 315, 'slice')
text(1332, 291, '智能分拣中心', 26, '#2b445b', 700)
rect(1558, 267, 91, 29, '#edf3f9', 4)
text(1603, 287, '本地项目', 12, '#6f88a0', 500, 'text-anchor="middle"')
text(1332, 325, '仓储设备与输送系统场景', 15, '#7e91a4')
line(1332, 350, 1854, 350, '#e7edf2')
clock(1333, 374)
text(1361, 388, '上次编辑', 13, '#8195a7')
text(1452, 388, '今天 14:32', 14, '#58738d')
icon('folder', 1333, 409, '#7b91a5', .88)
text(1361, 425, '项目路径', 13, '#8195a7')
text(1452, 425, 'D:/TwinProjects/智能分拣中心', 13, '#58738d')
button(1332, 476, 354, '继续编辑', 'play', True, 46)
text(1332, 547, '打开场景后继续模型编排与属性编辑', 12, '#91a2b1')

text(284, 633, '最近项目', 20, '#344f67', 650)
for x, label, active in [(431, '全部项目', True), (553, '本地', False), (632, '中台', False)]:
    text(x, 632, label, 14, '#286abb' if active else '#7d91a4', 600 if active else 400)
    if active:
        rect(x - 2, 646, 64, 2, '#286abb', 1)
rect(1322, 608, 330, 39, '#eef3f8', 5, '#dce5ed')
icon('search', 1335, 618, '#8197aa', .95)
text(1364, 633, '搜索项目名称', 13, '#93a4b4')
button(1668, 608, 212, '最近编辑', 'settings', False, 39)
icon('down', 1851, 620, '#7d94a8', .8)

projects = [
    ('智能分拣中心', '本地', '今天 14:32', 'warehouse'),
    ('装配产线演示', '本地', '昨天 17:20', 'assembly'),
    ('园区建筑场景', '中台', '10月26日', 'campus'),
    ('输送系统联调', '本地', '10月24日', 'conveyor'),
]
for i, (label, source, edited, kind) in enumerate(projects):
    x, y, cw = 284 + i * 404.5, 670, 382.5
    rect(x, y, cw, 258, '#ffffff', 7, '#dbe5ed')
    if kind == 'warehouse':
        warehouse(x + 1, y + 1, cw - 2, 174)
    else:
        miniature(x + 1, y + 1, cw - 2, 174, kind)
    text(x + 18, y + 205, label, 15, '#3f5a73', 600)
    rect(x + 151, y + 185, 46, 25, '#e8f1fc' if source == '中台' else '#f0f4f8', 4)
    text(x + 174, y + 203, source, 12, '#3a77b6' if source == '中台' else '#7c91a5', 450, 'text-anchor="middle"')
    text(x + cw - 25, y + 206, '···', 20, '#6e8aa3', 600, 'text-anchor="middle"')
    clock(x + 18, y + 224)
    text(x + 43, y + 238, '上次编辑', 12, '#90a2b3')
    text(x + 115, y + 238, edited, 12, '#6a839b')

rect(284, 954, 1596, 66, '#ffffff', 6, '#dce5ed')
rect(303, 968, 40, 39, '#eaf2fc', 6)
icon('folder', 313, 977, '#3e7ab7', 1.1)
text(361, 982, '已有工程文件？', 15, '#47637b', 600)
text(361, 1005, '打开项目文件，继续场景编辑。', 13, '#8b9eaf')
button(1691, 969, 169, '选择文件', None, False, 36)

rect(0, 1052, 1920, 28, '#e7eef4')
line(0, 1052, 1920, 1052, '#d2dee8')
icon('folder', 15, 1058, '#8298ab', .7)
text(37, 1071, '本地工作空间', 11, '#7a90a5')
text(1898, 1071, 'UI 设计稿 · 示例项目 · 非运行截图', 11, '#7c90a3', 400, 'text-anchor="end"')
add('</g></svg>')

svg = ''.join(parts)
svg_path = OUT / 'twin-studio-home.svg'
html_path = OUT / 'twin-studio-home.html'
png_path = OUT / 'twin-studio-home.png'
svg_path.write_text(svg, encoding='utf-8')
html_path.write_text('<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><title>Twin Studio 首页 UI 设计稿</title><style>html,body{margin:0;width:1920px;height:1080px;overflow:hidden;background:#f4f7fa}svg{display:block}</style>' + svg + '</html>', encoding='utf-8')
browsers = [Path(r'C:\Program Files\Google\Chrome\Application\chrome.exe'), Path(r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe')]
browser = next((p for p in browsers if p.is_file()), None)
if browser is None:
    raise RuntimeError('找不到用于导出 PNG 的浏览器；SVG 已保存')
from time import monotonic, sleep

with tempfile.TemporaryDirectory(prefix='twin-home-export-') as profile:
    args = [str(browser), '--headless=new', '--disable-gpu', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--force-device-scale-factor=1', '--window-size=1920,1080', '--screenshot=' + str(png_path), '--user-data-dir=' + profile, html_path.as_uri()]
    started_at = __import__('time').time()
    proc = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=90)
    deadline = monotonic() + 10
    complete = False
    # 浏览器启动进程结束与截图落盘可能不同步，不能仅凭进程退出就判断图片未生成。
    while monotonic() < deadline:
        if png_path.is_file() and png_path.stat().st_mtime >= started_at:
            data = png_path.read_bytes()
            complete = (data[:8] == b'\x89PNG\r\n\x1a\n' and data[-12:] == b'\x00\x00\x00\x00IEND\xaeB`\x82'
                        and int.from_bytes(data[16:20], 'big') == W and int.from_bytes(data[20:24], 'big') == H)
            if complete:
                break
        sleep(.1)
    if not complete:
        raise RuntimeError(f'PNG 导出未完成，浏览器退出码 {proc.returncode}: ' + proc.stderr.decode('utf-8', errors='replace')[-1500:])
result = {'svg': str(svg_path), 'png': str(png_path), 'png_bytes': png_path.stat().st_size, 'renderer_exit_code': proc.returncode}
if proc.returncode != 0:
    result['renderer_warning'] = '浏览器返回非零退出码，但本次生成的 PNG 文件完整；' + proc.stderr.decode('utf-8', errors='replace')[-1000:]
print(json.dumps(result, ensure_ascii=False))
