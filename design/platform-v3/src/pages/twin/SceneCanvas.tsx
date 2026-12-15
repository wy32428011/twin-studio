import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import type { Asset, SceneCanvasProps, Vector3 } from '../../types';
import './canvas.css';

const ASSET_MIME = 'application/x-twin-asset';
const UP = new THREE.Vector3(0, 1, 0);

function disposeTree(root: THREE.Object3D) {
  const geometries = new Set<THREE.BufferGeometry>(), materials = new Set<THREE.Material>();
  root.traverse(object => {
    const mesh = object as THREE.Mesh;
    if (mesh.geometry) geometries.add(mesh.geometry);
    if (mesh.material) (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).forEach(m => materials.add(m));
  });
  geometries.forEach(g => g.dispose());
  materials.forEach(m => m.dispose());
}

// 所有设备均为程序化演示模型；运动只作用于内部零件，不修改实体变换。
function makeModel(asset?: Asset) {
  const root = new THREE.Group(), materials = new Map<string, THREE.MeshStandardMaterial>();
  const paint = asset?.color || '#3e8fa9', steel = '#a1b5c7', dark = '#293e52', amber = '#e2ad55';
  const part = (geometry: THREE.BufferGeometry, at: Vector3, color = paint, parent: THREE.Object3D = root) => {
    if (!materials.has(color)) materials.set(color, new THREE.MeshStandardMaterial({ color, roughness: .46, metalness: .48 }));
    const mesh = new THREE.Mesh(geometry, materials.get(color)!);
    mesh.position.fromArray(at); mesh.castShadow = mesh.receiveShadow = true; parent.add(mesh); return mesh;
  };
  const box = (size: Vector3, at: Vector3, color = paint, parent: THREE.Object3D = root) => part(new THREE.BoxGeometry(...size), at, color, parent);
  const cylinder = (radius: number, length: number, at: Vector3, color = paint, axis: 'x' | 'y' | 'z' = 'y', parent: THREE.Object3D = root) => {
    const mesh = part(new THREE.CylinderGeometry(radius, radius, length, 24), at, color, parent);
    if (axis === 'x') mesh.rotation.z = Math.PI / 2;
    if (axis === 'z') mesh.rotation.x = Math.PI / 2;
    return mesh;
  };
  const link = (a: Vector3, b: Vector3, radius: number, color = steel, parent: THREE.Object3D = root) => {
    const start = new THREE.Vector3(...a), end = new THREE.Vector3(...b), direction = end.clone().sub(start);
    const mesh = cylinder(radius, direction.length(), start.add(end).multiplyScalar(.5).toArray(), color, 'y', parent);
    mesh.quaternion.setFromUnitVectors(UP, direction.normalize()); return mesh;
  };
  if (!asset) {
    const missing = box([1, 1, 1], [0, .5, 0], '#b44e72'); missing.material.wireframe = true; return root;
  }
  switch (asset.shape) {
    case 'pump': {
      box([2.7, .18, 1.3], [0, .09, 0], dark);
      [-.8, .65].forEach(x => box([.45, .35, .7], [x, .32, 0], steel));
      cylinder(.35, 1.2, [-.55, .75, 0], paint, 'x');
      for (let i = 0; i < 8; i++) cylinder(.39, .045, [-1.02 + i * .13, .75, 0], paint, 'x');
      cylinder(.4, .12, [-1.2, .75, 0], dark, 'x');
      cylinder(.16, .32, [.23, .67, 0], amber, 'x');
      cylinder(.49, .45, [.64, .67, 0], paint, 'x');
      link([.85, .67, 0], [1.62, .67, 0], .16); cylinder(.25, .08, [1.6, .67, 0], steel, 'x');
      link([.64, .95, 0], [.64, 1.58, 0], .15); cylinder(.23, .08, [.64, 1.58, 0], steel);
      for (let i = 0; i < 8; i++) {
        const angle = i * Math.PI / 4;
        cylinder(.035, .07, [1.66, .67 + Math.sin(angle) * .2, Math.cos(angle) * .2], dark, 'x');
      }
      cylinder(.13, .06, [.64, 1.12, .4], '#edf5fa', 'z');
      const needle = box([.025, .16, .025], [.64, 1.12, .445], dark); needle.rotation.z = -.6;
      const fan = box([.04, .52, .09], [-1.28, .75, 0], steel);
      root.userData.motion = fan; root.userData.animation = 'spin'; break;
    }
    case 'tank': {
      for (const x of [-.48, .48]) for (const z of [-.48, .48]) cylinder(.08, .5, [x, .25, z], dark);
      cylinder(.77, 2.5, [0, 1.7, 0]);
      part(new THREE.SphereGeometry(.77, 28, 16), [0, 2.94, 0], steel).scale.y = .38;
      [.48, 2.91].forEach(y => cylinder(.8, .09, [0, y, 0], steel));
      cylinder(.16, .38, [0, 3.35, 0], steel); cylinder(.23, .08, [0, 3.53, 0], dark);
      link([0, .65, 0], [1.2, .65, 0], .12); link([1.2, .65, 0], [1.2, .2, 0], .12);
      [-.26, .26].forEach(x => link([x, .25, .9], [x, 3.12, .9], .035));
      for (let i = 0; i < 11; i++) link([-.26, .4 + i * .25, .9], [.26, .4 + i * .25, .9], .025);
      box([.1, 1.65, .06], [.5, 1.65, .65], dark); box([.055, 1.15, .065], [.5, 1.4, .69], '#5dd9e5');
      break;
    }
    case 'conveyor': {
      box([3.8, .15, 1.12], [0, .93, 0], dark);
      for (const z of [-.65, .65]) {
        box([4, .18, .1], [0, 1.04, z], steel);
        for (const x of [-1.5, 1.5]) box([.14, .9, .14], [x, .45, z], steel);
      }
      for (let i = 0; i < 14; i++) cylinder(.06, 1.13, [-1.8 + i * .28, 1.02, 0], steel, 'z');
      cylinder(.22, .4, [1.35, .83, .85], paint, 'z');
      const parcel = new THREE.Group(); root.add(parcel);
      box([.65, .52, .65], [0, 1.34, 0], amber, parcel); box([.12, .025, .66], [0, 1.61, 0], '#f3dcb3', parcel);
      root.userData.motion = parcel; root.userData.animation = 'travel'; break;
    }
    case 'robot': {
      cylinder(.57, .2, [0, .1, 0], dark); cylinder(.4, .56, [0, .48, 0]);
      const arm = new THREE.Group(); root.add(arm);
      const joints: Vector3[] = [[0, .8, 0], [-.35, 1.8, 0], [.65, 2.45, 0], [1.25, 1.95, 0]];
      joints.forEach((point, i) => {
        cylinder(.2, .4, point, dark, 'z', arm);
        cylinder(.13, .43, point, steel, 'z', arm);
        if (i) link(joints[i - 1], point, .16, paint, arm);
      });
      link([1.25, 1.95, 0], [1.25, 1.68, 0], .11, steel, arm);
      for (const z of [-.13, .13]) box([.12, .3, .06], [1.25, 1.56, z], dark, arm);
      root.userData.motion = arm; root.userData.animation = 'swing'; break;
    }
    case 'building': {
      box([1.95, .15, 1.1], [0, .075, 0], dark); box([1.8, 2.25, .92], [0, 1.27, 0]);
      box([1.65, 2.05, .04], [0, 1.27, .48], steel); box([.025, 2.05, .025], [0, 1.27, .51], dark);
      for (const x of [-.12, .12]) box([.035, .28, .06], [x, 1.3, .54], dark);
      for (const x of [-.44, .44]) for (let i = 0; i < 6; i++) box([.5, .026, .025], [x, .54 + i * .075, .51], dark);
      box([.53, .34, .035], [-.43, 1.95, .52], dark); box([.44, .24, .04], [-.43, 1.95, .54], '#69ccd8');
      ['#68cfaa', amber, '#cf6b6b'].forEach((color, i) => cylinder(.042, .035, [.26 + i * .16, 1.95, .53], color, 'z'));
      break;
    }
  }
  return root;
}

export function SceneCanvas(props: SceneCanvasProps) {
  const host = useRef<HTMLDivElement>(null), latest = useRef(props);
  const runtime = useRef<{ sync: (next: SceneCanvasProps) => void } | null>(null);
  const [error, setError] = useState<string | null>(null);
  latest.current = props;

  useEffect(() => {
    const container = host.current;
    if (!container) return;
    let renderer: THREE.WebGLRenderer;
    try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false }); }
    catch (cause) { setError(`WebGL 初始化失败。请启用硬件加速或更换支持 WebGL 的浏览器。${cause instanceof Error ? ` ${cause.message}` : ''}`); return; }
    setError(null);
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.outputColorSpace = THREE.SRGBColorSpace; renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.15;
    const canvas = renderer.domElement; container.appendChild(canvas);
    const world = new THREE.Scene(); world.background = new THREE.Color('#b7cadc');
    const camera = new THREE.PerspectiveCamera(42, 1, .1, 2000);
    camera.position.set(11, 10, 13);
    const orbit = new OrbitControls(camera, canvas); orbit.enableDamping = true; orbit.maxPolarAngle = Math.PI / 2 - .06; orbit.minDistance = 1;
    const transform = new TransformControls(camera, canvas); transform.setSize(.85); world.add(transform.getHelper());
    world.add(new THREE.HemisphereLight('#eff8ff', '#647589', 2));
    const sun = new THREE.DirectionalLight('#fff5e5', 3.2); sun.position.set(9, 16, 10); sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048); sun.shadow.normalBias = .025; world.add(sun, sun.target);
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(2000, 2000), new THREE.MeshStandardMaterial({ color: '#8fa3b7', roughness: .95 }));
    floor.rotation.x = -Math.PI / 2; floor.position.y = -.045; floor.receiveShadow = true; world.add(floor);
    const grid = new THREE.GridHelper(40, 40, '#708b9f', '#8da8bb'); grid.position.y = -.025;
    for (const material of Array.isArray(grid.material) ? grid.material : [grid.material]) { material.transparent = true; material.opacity = .32; material.depthWrite = false; }
    world.add(grid);
    const infrastructure = new THREE.Group(); world.add(infrastructure);
    for (let i = 0; i < 2; i++) {
      const pipe = new THREE.Mesh(new THREE.CylinderGeometry(.075, .075, 20, 12), new THREE.MeshStandardMaterial({ color: i ? '#4c899d' : '#ced7df', metalness: .65, roughness: .36 }));
      pipe.rotation.z = Math.PI / 2; pipe.position.set(0, .14, -5.5 - i * .35); pipe.castShadow = true; infrastructure.add(pipe);
      for (const x of [-8, -4, 0, 4, 8]) {
        const support = new THREE.Mesh(new THREE.BoxGeometry(.13, .12, .24), new THREE.MeshStandardMaterial({ color: '#647b91' }));
        support.position.set(x, .025, pipe.position.z); support.receiveShadow = true; infrastructure.add(support);
      }
    }
    const outline = new THREE.Box3Helper(new THREE.Box3(), 0x54d2eb); outline.visible = false; world.add(outline);
    const roots = new Map<string, THREE.Group>(), raycaster = new THREE.Raycaster(), pointer = new THREE.Vector2();
    const ground = new THREE.Plane(UP, 0), bounds = new THREE.Box3();
    let failed = false, sized = false, dirty = true, framedScene: string | null = null, empty = true, elapsed = 0, previous = 0;
    let dragging: THREE.Object3D | null = null;
    let gesture: { id: number; x: number; y: number; moved: boolean } | null = null;
    const editable = () => !failed && (latest.current.mode ?? 'editor') === 'editor';
    const invalidate = () => { dirty = true; };
    const fit = () => {
      const center = bounds.isEmpty() ? new THREE.Vector3(0, .8, 0) : bounds.getCenter(new THREE.Vector3());
      const radius = bounds.isEmpty() ? 4 : Math.max(2.5, bounds.getSize(new THREE.Vector3()).length() / 2);
      const halfFov = Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * Math.min(1, camera.aspect));
      const distance = radius / Math.sin(halfFov) * 1.02;
      orbit.target.copy(center); camera.position.copy(center).add(new THREE.Vector3(1.15, .95, 1.4).normalize().multiplyScalar(distance));
      camera.far = Math.max(2000, distance * 8); camera.updateProjectionMatrix(); orbit.update();
      sun.position.copy(center).add(new THREE.Vector3(radius, radius * 2.5, radius)); sun.target.position.copy(center);
      const span = Math.max(12, radius * 1.5), shadow = sun.shadow.camera;
      shadow.left = shadow.bottom = -span; shadow.right = shadow.top = span; shadow.far = radius * 8 + 50; shadow.updateProjectionMatrix();
      infrastructure.position.set(center.x, 0, center.z); dirty = true;
    };
    const cancelDrag = () => { gesture = null; dragging = null; if (transform.dragging) transform.reset(); transform.dragging = false; };
    const dragChanged = (event: { value: unknown }) => {
      orbit.enabled = !event.value && !failed && latest.current.mode !== 'thumbnail';
      if (event.value) { dragging = transform.object ?? null; if (gesture) gesture.moved = true; return; }
      const object = dragging; dragging = null;
      if (object && editable() && object.visible && roots.get(object.userData.entityId) === object) {
        // rotation 与 Three.js 保持一致：输入及回传均为弧度。
        latest.current.onTransformEnd?.(object.userData.entityId, { position: object.position.toArray(), rotation: [object.rotation.x, object.rotation.y, object.rotation.z], scale: object.scale.toArray() });
      }
    };
    const sync = (next: SceneCanvasProps) => {
      const assets = new Map(next.assets.map(asset => [asset.id, asset])), ids = new Set(next.scene.entities.map(entity => entity.id));
      if (dragging && (framedScene !== next.scene.id || next.selectedEntityId !== dragging.userData.entityId || !editable() || !next.onTransformEnd || transform.mode !== (next.transformMode ?? 'translate') || !next.scene.entities.some(e => e.id === dragging?.userData.entityId && e.visible))) cancelDrag();
      for (const [id, root] of roots) if (!ids.has(id)) { if (transform.object === root) transform.detach(); world.remove(root); disposeTree(root); roots.delete(id); }
      bounds.makeEmpty();
      next.scene.entities.forEach(entity => {
        const asset = assets.get(entity.assetId), stamp = asset ? `${asset.id}|${asset.shape}|${asset.color}` : 'missing';
        let root = roots.get(entity.id);
        if (!root || root.userData.stamp !== stamp) {
          if (root) { if (transform.object === root) { cancelDrag(); transform.detach(); } world.remove(root); disposeTree(root); }
          root = makeModel(asset); root.userData.entityId = entity.id; root.userData.stamp = stamp; roots.set(entity.id, root); world.add(root);
        }
        root.name = entity.name; root.visible = entity.visible;
        if (root !== dragging) { root.position.fromArray(entity.position); root.rotation.set(...entity.rotation); root.scale.fromArray(entity.scale); }
        if (root.visible) bounds.expandByObject(root);
      });
      const selected = next.selectedEntityId ? roots.get(next.selectedEntityId) : undefined;
      transform.enabled = editable() && !!next.onTransformEnd && !!selected?.visible;
      if (transform.enabled && selected) { if (transform.object !== selected) transform.attach(selected); } else transform.detach();
      transform.setMode(next.transformMode ?? 'translate'); orbit.enabled = !failed && next.mode !== 'thumbnail' && !transform.dragging;
      if (framedScene !== next.scene.id || (empty && !bounds.isEmpty())) fit();
      framedScene = next.scene.id; empty = bounds.isEmpty(); dirty = true;
      canvas.setAttribute('aria-label', `${next.scene.name}，程序化三维演示场景`);
    };
    const setRay = (x: number, y: number) => {
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height || x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return false;
      pointer.set((x - rect.left) / rect.width * 2 - 1, -(y - rect.top) / rect.height * 2 + 1);
      camera.updateMatrixWorld(); raycaster.setFromCamera(pointer, camera); return true;
    };
    const down = (event: PointerEvent) => { gesture = event.isPrimary && event.button === 0 ? { id: event.pointerId, x: event.clientX, y: event.clientY, moved: transform.dragging || !!transform.axis } : null; };
    const move = (event: PointerEvent) => { if (gesture && Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > 4) gesture.moved = true; };
    const up = (event: PointerEvent) => {
      const start = gesture; gesture = null;
      if (failed || !start || start.id !== event.pointerId || start.moved || latest.current.mode === 'thumbnail' || !setRay(event.clientX, event.clientY)) return;
      world.updateMatrixWorld(true);
      let hit: THREE.Object3D | null = raycaster.intersectObjects([...roots.values()].filter(root => root.visible), true)[0]?.object ?? null;
      while (hit && !hit.userData.entityId) hit = hit.parent;
      latest.current.onSelect?.(hit?.userData.entityId ?? null);
    };
    const dragOver = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes(ASSET_MIME)) return;
      event.preventDefault(); const allowed = editable() && !!latest.current.onDropAsset;
      event.dataTransfer.dropEffect = allowed ? 'copy' : 'none'; container.classList.toggle('is-drop-target', allowed);
    };
    const dragLeave = () => container.classList.remove('is-drop-target');
    const drop = (event: DragEvent) => {
      dragLeave();
      if (!event.dataTransfer?.types.includes(ASSET_MIME)) return;
      event.preventDefault();
      const id = event.dataTransfer.getData(ASSET_MIME), current = latest.current;
      if (!editable() || !current.onDropAsset || !current.assets.some(asset => asset.id === id) || !setRay(event.clientX, event.clientY)) return;
      const point = raycaster.ray.intersectPlane(ground, new THREE.Vector3());
      if (point) current.onDropAsset(id, [point.x, 0, point.z]);
    };
    const resize = () => {
      const { width, height } = container.getBoundingClientRect(); sized = width > 0 && height > 0;
      if (!sized) return;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2)); renderer.setSize(width, height, false);
      camera.aspect = width / height; camera.updateProjectionMatrix(); if (latest.current.mode === 'thumbnail') fit(); dirty = true;
    };
    const lost = (event: Event) => { event.preventDefault(); failed = true; cancelDrag(); transform.enabled = orbit.enabled = false; renderer.setAnimationLoop(null); setError('WebGL 上下文已丢失，场景已停止。请刷新页面重试。'); };
    transform.addEventListener('dragging-changed', dragChanged); transform.addEventListener('change', invalidate); orbit.addEventListener('change', invalidate);
    canvas.addEventListener('pointerdown', down); canvas.addEventListener('pointermove', move); canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', cancelDrag);
    canvas.addEventListener('dragover', dragOver); canvas.addEventListener('dragleave', dragLeave); canvas.addEventListener('drop', drop); canvas.addEventListener('webglcontextlost', lost); window.addEventListener('blur', cancelDrag);
    const observer = new ResizeObserver(resize); observer.observe(container); resize(); runtime.current = { sync };
    renderer.setAnimationLoop((time: number) => {
      const delta = previous ? Math.min((time - previous) / 1000, .05) : 0; previous = time;
      if (failed || !sized) return;
      if (latest.current.playing && latest.current.mode !== 'thumbnail') {
        elapsed += delta; dirty = true;
        roots.forEach(root => {
          const motion = root.userData.motion as THREE.Object3D | undefined;
          if (!motion || !root.visible) return;
          if (root.userData.animation === 'spin') motion.rotation.x = elapsed * 6;
          if (root.userData.animation === 'swing') motion.rotation.y = Math.sin(elapsed * .7) * .4;
          if (root.userData.animation === 'travel') motion.position.x = Math.sin(elapsed * .6) * 1.4;
        });
      }
      orbit.update(); if (!dirty) return;
      const selected = latest.current.selectedEntityId ? roots.get(latest.current.selectedEntityId) : undefined;
      outline.visible = !!selected?.visible && latest.current.mode !== 'thumbnail';
      if (outline.visible && selected) outline.box.setFromObject(selected);
      renderer.render(world, camera); dirty = false;
    });
    return () => {
      runtime.current = null; observer.disconnect(); renderer.setAnimationLoop(null); dragging = null;
      canvas.removeEventListener('pointerdown', down); canvas.removeEventListener('pointermove', move); canvas.removeEventListener('pointerup', up); canvas.removeEventListener('pointercancel', cancelDrag);
      canvas.removeEventListener('dragover', dragOver); canvas.removeEventListener('dragleave', dragLeave); canvas.removeEventListener('drop', drop); canvas.removeEventListener('webglcontextlost', lost); window.removeEventListener('blur', cancelDrag);
      transform.removeEventListener('dragging-changed', dragChanged); transform.removeEventListener('change', invalidate); orbit.removeEventListener('change', invalidate);
      transform.detach(); world.remove(transform.getHelper()); transform.dispose(); orbit.dispose(); disposeTree(world); sun.shadow.dispose();
      roots.clear(); world.clear(); renderer.dispose(); renderer.forceContextLoss(); canvas.remove();
    };
  }, []);

  useEffect(() => { runtime.current?.sync(props); }, [props]);
  const missing = props.scene.entities.some(entity => !props.assets.some(asset => asset.id === entity.assetId));
  return <div className="twin-scene-canvas" data-mode={props.mode ?? 'editor'}>
    <div className="twin-scene-viewport" ref={host} />
    {!error && props.mode !== 'thumbnail' && <>
      <div className="twin-scene-caption"><span className="twin-scene-dot" />演示数据<span>程序化示意</span></div>
      <div className="twin-scene-hint">{missing ? '线框代表未找到的资产 · ' : ''}拖动旋转 · 滚轮缩放 · 右键平移</div>
    </>}
    {error && <div className="twin-scene-error" role="alert"><strong>无法显示三维场景</strong><span>{error}</span></div>}
  </div>;
}
