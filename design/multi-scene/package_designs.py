from pathlib import Path
import json
import struct
import xml.etree.ElementTree as ET
from zipfile import ZipFile, ZIP_DEFLATED, ZIP_STORED

ROOT = Path(__file__).resolve().parent
ARCHIVE = ROOT.parent / 'twin-studio-multi-scene-design.zip'
items = json.loads((ROOT / 'manifest.json').read_text(encoding='utf-8'))
files = [ROOT / 'index.html', ROOT / 'README.md', ROOT / 'manifest.json', ROOT / 'implementation-design.md']
for item in items:
    for theme in ('light', 'dark'):
        png = ROOT / theme / (item['slug'] + '.png')
        svg = ROOT / theme / (item['slug'] + '.svg')
        if not png.is_file() or not svg.is_file():
            raise FileNotFoundError(f'缺少 {item["slug"]} 的 {theme} 设计图')
        with png.open('rb') as f:
            header = f.read(24)
            if header[:8] != b'\x89PNG\r\n\x1a\n' or struct.unpack('>II', header[16:24]) != (1920, 1080):
                raise ValueError(f'PNG 格式或尺寸不正确：{png}')
            f.seek(-12, 2)
            if f.read() != b'\x00\x00\x00\x00IEND\xaeB`\x82':
                raise ValueError(f'PNG 不完整：{png}')
        ET.parse(svg)
        files.extend((png, svg))
if ARCHIVE.exists():
    raise FileExistsError(f'设计包已存在，未覆盖：{ARCHIVE}')
with ZipFile(ARCHIVE, 'x', compression=ZIP_DEFLATED, compresslevel=6) as bundle:
    for file in files:
        mode = ZIP_STORED if file.suffix == '.png' else ZIP_DEFLATED
        bundle.write(file, file.relative_to(ROOT).as_posix(), compress_type=mode, compresslevel=6 if mode == ZIP_DEFLATED else None)
with ZipFile(ARCHIVE, 'r') as bundle:
    damaged = bundle.testzip()
    if damaged:
        raise ValueError(f'压缩包文件校验失败：{damaged}')
    if len(bundle.namelist()) != len(files):
        raise ValueError('压缩包文件数量不匹配')
print(json.dumps({'screens': len(items), 'themes': 2, 'png_count': len(items) * 2,
                  'svg_count': len(items) * 2, 'archive': str(ARCHIVE),
                  'archive_bytes': ARCHIVE.stat().st_size, 'entries': len(files)}, ensure_ascii=False))
