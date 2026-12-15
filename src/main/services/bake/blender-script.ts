// 该脚本只接收暂存目录；场景数据和输出文件名均由烘焙协议限定。
export const BLENDER_BAKE_SCRIPT = String.raw`
import array
import json
import math
import os
import re
import struct
import sys

import bpy


PROGRESS = 'TWIN_BAKE_PROGRESS_V1='
UUID_PATTERN = re.compile(r'[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}')


def progress(phase, completed, total):
    print(PROGRESS + json.dumps({'phase': phase, 'completed': completed, 'total': total}, separators=(',', ':')), flush=True)


def inside_stage(root, name):
    path = os.path.realpath(os.path.join(root, name))
    if os.path.normcase(os.path.commonpath((root, path))) != os.path.normcase(root):
        raise RuntimeError('Stage path escapes the stage directory')
    return path


def reject_external_uris(value):
    # 导入器只能访问 GLB 内嵌资源，不能跟随外部 URI。
    if isinstance(value, dict):
        for key, child in value.items():
            if key == 'extras':
                continue
            if key == 'uri' and (not isinstance(child, str) or not child.startswith('data:')):
                raise RuntimeError('GLB contains an external or invalid URI')
            reject_external_uris(child)
    elif isinstance(value, list):
        for child in value:
            reject_external_uris(child)


def check_glb(path):
    with open(path, 'rb') as source:
        header = source.read(20)
        if len(header) != 20:
            raise RuntimeError('Invalid GLB header')
        magic, version, length, json_length, chunk_type = struct.unpack('<4sIIII', header)
        if (magic != b'glTF' or version != 2 or length != os.fstat(source.fileno()).st_size or
                chunk_type != 0x4e4f534a or json_length % 4 or json_length > length - 20):
            raise RuntimeError('Invalid GLB JSON chunk')
        data = source.read(json_length)
        if len(data) != json_length:
            raise RuntimeError('Truncated GLB JSON chunk')
        reject_external_uris(json.loads(data.decode('utf-8')))


def exclusive_file(path):
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_BINARY', 0)
    return os.fdopen(os.open(path, flags, 0o600), 'wb')


def write_all(output, data):
    view = memoryview(data).cast('B')
    if output.write(view) != len(view):
        raise OSError('Incomplete output write')


def float_bytes(values):
    if values.itemsize != 4:
        raise RuntimeError('Platform does not provide 32-bit floats')
    if sys.byteorder != 'little':
        values.byteswap()
    return values


def configure_device(scene, device):
    # Cycles 的普通偏好设置在无可用 GPU 时会回退 CPU；设备覆盖只允许指定后端。
    if bpy.app.version < (4, 0, 0):
        raise RuntimeError('Blender 4 or later is required')
    import _cycles
    if not hasattr(_cycles, 'set_device_override') or not _cycles.set_device_override(device):
        raise RuntimeError('Cannot enforce the requested Cycles device')
    if device == 'CPU':
        scene.cycles.device = 'CPU'
    else:
        addon = bpy.context.preferences.addons.get('cycles')
        if addon is None:
            raise RuntimeError('Cycles preferences are unavailable')
        prefs = addon.preferences
        prefs.compute_device_type = device
        if prefs.compute_device_type != device or not hasattr(prefs, 'refresh_devices'):
            raise RuntimeError('Requested Cycles backend is unavailable')
        prefs.refresh_devices()
        available = _cycles.available_devices(device)
        if not any(len(item) >= 3 and item[1] == device for item in available):
            raise RuntimeError('No compatible device found for the requested Cycles backend')
        for item in prefs.devices:
            item.use = item.type == device and getattr(item, 'meets_driver_requirement', True)
        if not any(item.type == device and item.use for item in prefs.devices):
            raise RuntimeError('Cannot enable the requested Cycles backend')
        scene.cycles.device = 'GPU'
    expected = 'CPU' if device == 'CPU' else 'GPU'
    if scene.cycles.device != expected:
        raise RuntimeError('Cannot select the requested Cycles device')


def configure_world(scene, color):
    world = bpy.data.worlds.new('TwinBakeWorld')
    world.use_nodes = True
    nodes = world.node_tree.nodes
    nodes.clear()
    background = nodes.new('ShaderNodeBackground')
    output = nodes.new('ShaderNodeOutputWorld')
    background.inputs['Color'].default_value = (color[0], color[1], color[2], 1.0)
    background.inputs['Strength'].default_value = 1.0
    actual = background.inputs['Color'].default_value
    if any(not math.isfinite(actual[i]) or not math.isclose(actual[i], color[i], rel_tol=1e-6, abs_tol=0.0) for i in range(3)):
        raise RuntimeError('World color cannot be represented safely')
    world.node_tree.links.new(background.outputs['Background'], output.inputs['Surface'])
    scene.world = world


def select_object(obj):
    if bpy.context.object and bpy.context.object.mode != 'OBJECT':
        raise RuntimeError('Expected object mode')
    if 'FINISHED' not in bpy.ops.object.select_all(action='DESELECT'):
        raise RuntimeError('Cannot clear object selection')
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    if not obj.select_get() or bpy.context.view_layer.objects.active != obj:
        raise RuntimeError('Cannot select bake target')


def check_topology(mesh, count):
    if count <= 0 or count % 3 or len(mesh.loops) != count or len(mesh.polygons) * 3 != count:
        raise RuntimeError('Mesh corner count does not match the manifest')
    for index, polygon in enumerate(mesh.polygons):
        if polygon.loop_total != 3 or polygon.loop_start != index * 3:
            raise RuntimeError('Mesh contains non-triangle or inconsistent faces')


def corner_mapping(mesh, marker_name, count):
    marker = mesh.uv_layers.get(marker_name)
    if marker is None or len(marker.data) != count:
        raise RuntimeError('Corner marker UV layer is missing')
    missing = 0xffffffff
    mappings = [array.array('I', [missing]) * count, array.array('I', [missing]) * count]
    if mappings[0].itemsize != 4:
        raise RuntimeError('Platform does not provide 32-bit indices')
    valid = [True, True]
    for loop_index, item in enumerate(marker.data):
        u, v = item.uv
        if not math.isfinite(u) or not math.isfinite(v):
            raise RuntimeError('Non-finite corner marker')
        x, y = round(u * 65535), round(v * 65535)
        if (x < 0 or x > 65535 or y < 0 or y > 65535 or
                abs(u * 65535 - x) > 0.01 or abs(v * 65535 - y) > 0.01):
            raise RuntimeError('Invalid corner marker')
        for direction, high in enumerate((y, 65535 - y)):
            if not valid[direction]:
                continue
            corner = x + 65536 * high
            if corner >= count or mappings[direction][corner] != missing:
                valid[direction] = False
            else:
                mappings[direction][corner] = loop_index
        if not any(valid):
            raise RuntimeError('Corner markers are missing, duplicated, or out of range')
    if sum(valid) != 1:
        raise RuntimeError('Corner marker orientation is ambiguous')
    return mappings[valid.index(True)]


def unwrap(obj, channel, count, resolution):
    if obj.modifiers or obj.data.shape_keys is not None:
        raise RuntimeError('Deformed bake targets are not supported')
    if obj.data.users > 1:
        obj.data = obj.data.copy()
    mesh = obj.data
    check_topology(mesh, count)
    if channel >= len(mesh.uv_layers):
        raise RuntimeError('Corner marker UV channel is missing')
    marker_name = mesh.uv_layers[channel].name
    render_layer = next((layer for layer in mesh.uv_layers if layer.active_render), None)
    if render_layer is None:
        raise RuntimeError('Cannot identify the material render UV layer')
    render_name = render_layer.name
    layer = mesh.uv_layers.new(name='TwinBakeUV', do_init=False)
    if layer is None or layer.name == marker_name:
        raise RuntimeError('Cannot create an independent bake UV layer')
    bake_name = layer.name
    mesh.uv_layers.active = layer
    mesh.uv_layers[render_name].active_render = True
    select_object(obj)
    if 'FINISHED' not in bpy.ops.object.mode_set(mode='EDIT'):
        raise RuntimeError('Cannot enter mesh edit mode')
    try:
        if 'FINISHED' not in bpy.ops.mesh.select_all(action='SELECT'):
            raise RuntimeError('Cannot select mesh faces')
        if not bpy.ops.uv.smart_project.poll():
            raise RuntimeError('Smart UV projection is unavailable in this context')
        result = bpy.ops.uv.smart_project(island_margin=min(0.02, max(0.002, 4.0 / resolution)), correct_aspect=False)
        if 'FINISHED' not in result:
            raise RuntimeError('Smart UV projection failed')
    finally:
        if 'FINISHED' not in bpy.ops.object.mode_set(mode='OBJECT'):
            raise RuntimeError('Cannot leave mesh edit mode')
    check_topology(mesh, count)
    layer = mesh.uv_layers.get(bake_name)
    if layer is None or len(layer.data) != count or not mesh.uv_layers[render_name].active_render:
        raise RuntimeError('Bake UV layer or material render UV layer changed')
    # 编辑模式往返后重新读取标记，避免依赖角点索引保持不变。
    mapping = corner_mapping(mesh, marker_name, count)
    for polygon in mesh.polygons:
        a, b, c = (layer.data[index].uv for index in polygon.loop_indices)
        for uv in (a, b, c):
            if any(not math.isfinite(value) or value < -0.00001 or value > 1.00001 for value in uv):
                raise RuntimeError('Invalid bake UV coordinate')
        if (b.x - a.x) * (c.y - a.y) == (b.y - a.y) * (c.x - a.x):
            raise RuntimeError('Smart UV projection produced a degenerate triangle')
    return bake_name, mapping


def write_uv(path, layer, mapping):
    with exclusive_file(path) as output:
        chunk = array.array('f')
        written = 0
        for index in mapping:
            u, v = layer.data[index].uv
            if not math.isfinite(u) or not math.isfinite(v):
                raise RuntimeError('Non-finite bake UV coordinate')
            chunk.extend((u, v))
            if len(chunk) >= 65536:
                write_all(output, float_bytes(chunk))
                written += len(chunk)
                chunk = array.array('f')
        if chunk:
            write_all(output, float_bytes(chunk))
            written += len(chunk)
        if written != 2 * len(mapping):
            raise RuntimeError('Bake UV output size mismatch')


def materials_for_bake(obj):
    mesh = obj.data
    if not obj.material_slots:
        default = bpy.data.materials.new('TwinBakeDefault')
        default.use_nodes = True
        mesh.materials.append(default)
    used = {polygon.material_index for polygon in mesh.polygons}
    if any(index >= len(obj.material_slots) for index in used):
        raise RuntimeError('Mesh has an invalid material index')
    default = None
    materials = []
    seen = set()
    for index in sorted(used):
        slot = obj.material_slots[index]
        if slot.material is None:
            if default is None:
                default = bpy.data.materials.new('TwinBakeDefault')
                default.use_nodes = True
            slot.material = default
        material = slot.material
        if not material.use_nodes or material.node_tree is None:
            raise RuntimeError('Cannot safely add a bake image to the material')
        pointer = material.as_pointer()
        if pointer not in seen:
            materials.append(material)
            seen.add(pointer)
    return materials


def write_pixels(path, image, resolution):
    count = resolution * resolution * 4
    if tuple(image.size) != (resolution, resolution) or image.channels != 4 or not image.is_float or len(image.pixels) != count:
        raise RuntimeError('Bake image dimensions or format do not match')
    pixels = array.array('f', [0.0]) * count
    if pixels.itemsize != 4:
        raise RuntimeError('Platform does not provide 32-bit floats')
    image.pixels.foreach_get(pixels)
    if len(pixels) != count or not all(map(math.isfinite, pixels)):
        raise RuntimeError('Bake image contains invalid float data')
    with exclusive_file(path) as output:
        write_all(output, float_bytes(pixels))


def bake_target(obj, uv_name, path, resolution):
    select_object(obj)
    image = bpy.data.images.new('TwinBakeImage', width=resolution, height=resolution, alpha=True, float_buffer=True, is_data=True)
    added = []
    try:
        for material in materials_for_bake(obj):
            nodes = material.node_tree.nodes
            active = nodes.active
            selected = [node for node in nodes if node.select]
            node = nodes.new('ShaderNodeTexImage')
            added.append((nodes, node, active, selected))
            for other in nodes:
                other.select = False
            node.image = image
            node.select = True
            nodes.active = node
        result = bpy.ops.object.bake(type='DIFFUSE', pass_filter={'INDIRECT'}, target='IMAGE_TEXTURES',
                                     save_mode='INTERNAL', use_clear=True, use_selected_to_active=False,
                                     margin=max(2, min(16, resolution // 128)), uv_layer=uv_name)
        if 'FINISHED' not in result:
            raise RuntimeError('Cycles diffuse indirect bake failed')
        write_pixels(path, image, resolution)
    finally:
        for nodes, node, active, selected in reversed(added):
            nodes.remove(node)
            for other in selected:
                other.select = True
            nodes.active = active
        bpy.data.images.remove(image)


def main():
    if '--' not in sys.argv or len(sys.argv[sys.argv.index('--') + 1:]) != 1:
        raise RuntimeError('Expected exactly one stage directory argument')
    root = os.path.realpath(os.path.abspath(sys.argv[sys.argv.index('--') + 1]))
    input_path = inside_stage(root, 'input.json')
    glb_path = inside_stage(root, 'input.glb')
    output_dir = inside_stage(root, 'output')
    if not os.path.isdir(root) or not os.path.isdir(output_dir):
        raise RuntimeError('Stage or output directory is missing')
    with open(input_path, 'r', encoding='utf-8') as source:
        manifest = json.load(source)
    targets = manifest['targets']
    resolution = manifest['resolution']
    samples = manifest['samples']
    device = manifest['device']
    color = manifest['worldColor']
    if (manifest['format'] != 'twin-studio/bake-input' or manifest['schemaVersion'] != 1 or
            not isinstance(targets, list) or not 1 <= len(targets) <= 100000 or
            not isinstance(resolution, int) or not 1 <= resolution <= 8192 or
            not isinstance(samples, int) or not 1 <= samples <= 4096 or
            device not in ('CPU', 'CUDA', 'OPTIX', 'HIP', 'ONEAPI', 'METAL') or
            len(color) != 3 or any(not isinstance(value, (int, float)) or not math.isfinite(value) or value < 0 for value in color)):
        raise RuntimeError('Invalid bake input manifest')
    target_by_id = {}
    for target in targets:
        target_id = target['targetId']
        count = target['geometry']['cornerCount']
        channel = target['geometry']['uvChannel']
        if (not isinstance(target_id, str) or UUID_PATTERN.fullmatch(target_id) is None or target_id in target_by_id or
                not isinstance(count, int) or not 0 < count <= 0xffffffff or count % 3 or channel not in (1, 2, 3)):
            raise RuntimeError('Invalid or duplicate bake target')
        target_by_id[target_id] = target
    check_glb(glb_path)
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    configure_device(scene, device)
    scene.cycles.samples = samples
    if scene.cycles.samples != samples:
        raise RuntimeError('Cannot set Cycles samples')
    scene.cycles.use_adaptive_sampling = False
    scene.cycles.use_denoising = False
    progress('import', 0, 1)
    # Three 的灯光数值直接参与着色，不采用 glTF 到瓦特的光效换算。
    imported = bpy.ops.import_scene.gltf(filepath=glb_path, merge_vertices=False, export_import_convert_lighting_mode='COMPAT')
    if 'FINISHED' not in imported:
        raise RuntimeError('GLB import failed')
    configure_world(scene, color)
    objects = {}
    for obj in bpy.data.objects:
        target_id = obj.get('twinBakeTarget')
        if target_id is None:
            if obj.type == 'MESH':
                raise RuntimeError('Imported mesh has no bake target ID')
            continue
        if (not isinstance(target_id, str) or target_id not in target_by_id or target_id in objects or
                obj.type != 'MESH' or obj.name not in scene.objects or obj.name not in bpy.context.view_layer.objects):
            raise RuntimeError('Unexpected, duplicate, or unavailable bake target object')
        if obj.hide_render or not obj.visible_get(view_layer=bpy.context.view_layer):
            raise RuntimeError('Bake target is hidden from render or the active view layer')
        objects[target_id] = obj
    if len(objects) != len(targets):
        raise RuntimeError('Bake target object is missing')
    progress('import', 1, 1)
    prepared = []
    progress('unwrap', 0, len(targets))
    for index, target in enumerate(targets):
        target_id = target['targetId']
        geometry = target['geometry']
        obj = objects[target_id]
        uv_name, mapping = unwrap(obj, geometry['uvChannel'], geometry['cornerCount'], resolution)
        uv_file = target_id + '.uv'
        write_uv(os.path.join(output_dir, uv_file), obj.data.uv_layers[uv_name], mapping)
        prepared.append((target, obj, uv_name, uv_file))
        progress('unwrap', index + 1, len(targets))
    results = []
    progress('bake', 0, len(targets))
    for index, (target, obj, uv_name, uv_file) in enumerate(prepared):
        target_id = target['targetId']
        lightmap_file = target_id + '.rgba32f'
        bake_target(obj, uv_name, os.path.join(output_dir, lightmap_file), resolution)
        results.append({'targetId': target_id, 'cornerCount': target['geometry']['cornerCount'],
                        'uvFile': uv_file, 'lightMapFile': lightmap_file, 'width': resolution, 'height': resolution})
        progress('bake', index + 1, len(targets))
    output = {'format': 'twin-studio/bake-output', 'schemaVersion': 1, 'jobId': manifest['jobId'], 'targets': results}
    with exclusive_file(os.path.join(output_dir, 'output.json')) as destination:
        write_all(destination, json.dumps(output, ensure_ascii=True, separators=(',', ':')).encode('utf-8'))
    progress('complete', 1, 1)


main()
`;
