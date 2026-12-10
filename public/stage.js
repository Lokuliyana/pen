import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {profiles} from './profiles.js';
import {createCameraRig, phonePortraitQuery} from './cameras.js';
import {renderOnDemand} from './render-on-demand.js';
import {normalizePen} from './pen-model.js';
import {classroomDesks, deskParts} from './classroom-desks.js';
import {aimGuideEnd} from './aim-guide.js';
import {arenas, surfaces, matchConfig, FLOOR_Y, MIN_PULL, MAX_PULL} from './arena-config.js';

const loader = new GLTFLoader();
const pens = new Map();
export const teams = [0x254f97, 0xa43731, 0x35674d, 0x78528b];

function material(color, extra = {}) {
  return new THREE.MeshStandardMaterial({color, roughness: .49, ...extra});
}

function box(parent, size, position, surface) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), surface);
  mesh.position.set(...position);
  mesh.castShadow = mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function furnitureBatch(parent, geometry, surface, positions) {
  const mesh = new THREE.InstancedMesh(geometry, surface, positions.length);
  const transform = new THREE.Matrix4();
  positions.forEach(([x, y, z], index) => mesh.setMatrixAt(index, transform.makeTranslation(x, y, z)));
  mesh.computeBoundingSphere();
  mesh.castShadow = mesh.receiveShadow = true;
  parent.add(mesh);
}

function fallbackPen(type) {
  const spec = profiles[type];
  const group = new THREE.Group();
  const shell = material(0x788d9c, {metalness: .25});
  const metal = material(0xcbd4d3, {metalness: .64, roughness: .24});
  function barrel(front, back, length, x, surface) {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(front, back, length, 24), surface);
    mesh.rotation.z = -Math.PI / 2;
    mesh.position.x = x;
    group.add(mesh);
  }
  barrel(spec.radius * .86, spec.radius, spec.length * .87, -spec.length * .065, shell);
  barrel(.01, spec.radius * .86, spec.length * .13, spec.length * .435, metal);
  box(group, [spec.length * .23, .019, .036], [-spec.length * .33, spec.radius, 0], metal);
  return group;
}

function penModel(type) {
  if (!pens.has(type)) {
    const spec = profiles[type];
    const model = loader.loadAsync('/assets/' + type + '.glb').then(({scene}) => {
      const group = normalizePen(scene, spec);
      scene.traverse(node => {
        if (!node.isMesh) return;
        node.castShadow = node.receiveShadow = true;
      });
      return group;
    }).catch(() => fallbackPen(type));
    pens.set(type, model);
  }
  return pens.get(type).then(model => model.clone(true));
}

export function loadPens() {
  for (const type of Object.keys(profiles)) void penModel(type);
}

function createStage(host, {alpha = false, fov = 38, shadows = false, onResize} = {}) {
  const renderer = new THREE.WebGLRenderer({antialias: true, alpha});
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.04;
  renderer.shadowMap.enabled = shadows;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = shadows;
  const canvas = renderer.domElement;
  host.append(canvas);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(fov, 1, .05, 90);
  let width;
  let height;
  let requestRender;

  function resize() {
    const nextWidth = host.clientWidth;
    const nextHeight = host.clientHeight;
    if (!nextWidth || !nextHeight) return;
    if (nextWidth !== width || nextHeight !== height) {
      if (width !== undefined) onResize?.();
      width = nextWidth;
      height = nextHeight;
      renderer.setSize(width, height);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    }
    requestRender();
  }

  function run(draw) {
    requestRender = renderOnDemand(now => {
      const animating = draw(now);
      renderer.render(scene, camera);
      return animating;
    }, () => !document.hidden && Boolean(width && height) && !host.closest('[hidden]'));
    new ResizeObserver(resize).observe(host);
    document.addEventListener('visibilitychange', requestRender);
    canvas.addEventListener('webglcontextrestored', () => {
      renderer.shadowMap.needsUpdate = shadows;
      requestRender();
    });
    resize();
  }
  return {
    scene, camera, canvas, run,
    requestRender: () => requestRender?.(),
    updateShadows: () => { renderer.shadowMap.needsUpdate = shadows; },
  };
}

export function createPreview(host) {
  const stage = createStage(host, {alpha: true, fov: 35});
  const {scene, camera, canvas} = stage;
  const pivot = new THREE.Group();
  const cradle = new THREE.Group();
  cradle.rotation.set(0, .02, .18);
  pivot.add(cradle);
  scene.add(pivot);
  scene.add(new THREE.HemisphereLight(0xfff2dd, 0x9c6c47, 2.4));
  function lamp(color, intensity, position) {
    const light = new THREE.DirectionalLight(color, intensity);
    light.position.set(...position);
    scene.add(light);
    return light;
  }
  lamp(0xfff3d5, 2.7, [-2, 4, 4]);
  lamp(0xe6edff, 1.7, [0, 2, -3]);
  const book = exerciseBook(2.6, 1.65, material(teams[0]));
  book.position.set(0, -.48, 0);
  book.rotation.y = -.16;
  scene.add(book);
  let angle = -.37;
  let tilt = .05;
  let pointer = null;
  let lastTouch;
  let current = '';
  let lastFrameTime;
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const phonePortrait = matchMedia(phonePortraitQuery);
  reduceMotion.addEventListener('change', stage.requestRender);
  phonePortrait.addEventListener('change', stage.requestRender);
  canvas.addEventListener('pointerdown', event => {
    pointer = event.pointerId;
    if (event.pointerType === 'touch') lastTouch = {x: event.clientX, y: event.clientY};
    canvas.setPointerCapture(pointer);
  });
  canvas.addEventListener('pointermove', event => {
    if (event.pointerId !== pointer) return;
    const dx = lastTouch ? event.clientX - lastTouch.x : event.movementX;
    const dy = lastTouch ? event.clientY - lastTouch.y : event.movementY;
    if (lastTouch) {
      lastTouch.x = event.clientX;
      lastTouch.y = event.clientY;
    }
    angle += dx * .012;
    tilt = THREE.MathUtils.clamp(tilt + dy * .008, -.8, .8);
    stage.requestRender();
  });
  canvas.addEventListener('lostpointercapture', event => {
    if (event.pointerId !== pointer) return;
    pointer = null;
    lastTouch = undefined;
    stage.requestRender();
  });
  stage.run(now => {
    const dt = Math.min(32, now - (lastFrameTime ?? now));
    lastFrameTime = now;
    if (pointer === null && !reduceMotion.matches) angle += dt * .00037;
    pivot.rotation.set(tilt, angle, 0);
    const distance = 3.4 * Math.max(1, 1.27 / camera.aspect);
    camera.position.set(0, distance * (phonePortrait.matches ? .24 : .30), distance);
    camera.lookAt(0, -.13, 0);
    return pointer === null && !reduceMotion.matches;
  });
  return {
    async select(type, color) {
      current = type;
      book.children[0].material.color.set(color);
      const model = await penModel(type);
      if (current !== type) return;
      model.scale.setScalar(2.15 / profiles[type].length);
      cradle.clear();
      cradle.add(model);
      angle = -.37;
      tilt = .05;
      stage.requestRender();
    },
  };
}

function paintedTexture(width, height, paint) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  paint(canvas.getContext('2d'), width, height);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  return map;
}

const binder = material(0xb89c71);
const pageEdge = material(0xe4cfad);
const notebookCovers = [0x405e87, 0xa25443, 0x6d7a51].map(color => material(color));
let ruledPages;

function exerciseBook(width, depth, cover = binder) {
  ruledPages ??= material(0xffffff, {map: paintedTexture(512, 384, (ctx, w, h) => {
    ctx.fillStyle = '#fff7e4';
    ctx.fillRect(0, 0, w, h);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#91aecb';
    for (let z = 53; z < h - 19; z += 22) {
      ctx.beginPath();
      ctx.moveTo(16, z);
      ctx.lineTo(w - 16, z);
      ctx.stroke();
    }
    ctx.strokeStyle = '#b95758';
    ctx.beginPath();
    ctx.moveTo(62, 21);
    ctx.lineTo(62, h - 14);
    ctx.stroke();
  })});
  const book = new THREE.Group();
  box(book, [width, .035, depth], [0, 0, 0], cover);
  box(book, [width - .055, .068, depth - .06], [0, .045, 0],
    [pageEdge, pageEdge, ruledPages, pageEdge, pageEdge, pageEdge]);
  return book;
}

const tabletopFinishes = new Map();

function tabletopFinish(surface, width, depth) {
  const key = [surface, width, depth].join('/');
  if (tabletopFinishes.has(key)) return tabletopFinishes.get(key);
  const {colors, roughness, finish: textureStyle, scratches} = surfaces[surface];
  const map = paintedTexture(Math.round(width * 144), Math.round(depth * 144), (ctx, w, h) => {
    const finish = ctx.createLinearGradient(0, 0, w, h);
    finish.addColorStop(0, colors[0]);
    finish.addColorStop(.55, colors[1]);
    finish.addColorStop(1, colors[2]);
    ctx.fillStyle = finish;
    ctx.fillRect(0, 0, w, h);
    if (textureStyle === 'wood') for (let i = 0; i < h * 2.2; i++) {
      const y = i * 137 % h;
      const wave = Math.sin(i * .77) * (4 + i % 26);
      ctx.strokeStyle = i % 4 ? '#77441e15' : '#ffeccf3a';
      ctx.lineWidth = .35 + i % 7 * .21;
      ctx.beginPath();
      ctx.moveTo(-4, y);
      ctx.bezierCurveTo(w * .34, y + wave, w * .62, y - wave, w + 4, y + wave * .2);
      ctx.stroke();
    }
    if (textureStyle === 'speckle') for (let i = 0; i < w * h / 100; i++) {
      const x = (Math.imul(i, 0x9e3779b1) >>> 0) % w;
      const y = (Math.imul(i, 0x85ebca6b) >>> 0) % h;
      ctx.fillStyle = i % 3 ? '#fff6d516' : '#1b0d0923';
      ctx.fillRect(x, y, i % 2 + 1, 1);
    }
    for (let i = 1; i <= scratches * width * depth / 31.68; i++) {
      const x = 17 + i * 197 % (w - 36);
      const z = 15 + i * 113 % (h - 33);
      ctx.strokeStyle = i % 2 ? '#6d4a3544' : '#ffe0aa87';
      ctx.lineWidth = i % 3 ? 1 : 2;
      ctx.beginPath();
      ctx.moveTo(x, z);
      ctx.lineTo(x + 7 + (i * i) % 23, z + i % 12 - 6);
      ctx.stroke();
    }
    if (surface === 'backbench') {
      ctx.save();
      ctx.translate(w * .76, h * .73);
      ctx.rotate(-.15);
      ctx.font = '18px cursive';
      ctx.fillStyle = '#4d393551';
      ctx.fillText('P + R', 0, 0);
      ctx.lineWidth = 1;
      ctx.strokeStyle = '#5f433544';
      ctx.beginPath();
      ctx.moveTo(-12, 13);
      ctx.lineTo(40, 9);
      ctx.stroke();
      ctx.restore();
    }
  });
  const result = material(0xffffff, {map, roughness});
  if (tabletopFinishes.size >= 8) {
    const oldest = [...tabletopFinishes.keys()].find(entry => entry !== 'classic/2.5/1.42');
    const replaced = tabletopFinishes.get(oldest);
    replaced.map.dispose();
    replaced.dispose();
    tabletopFinishes.delete(oldest);
  }
  tabletopFinishes.set(key, result);
  return result;
}

function classroom(scene) {
  const tableTop = tabletopFinish('classic', 2.5, 1.42);
  const trim = material(0x9b5e34, {roughness: .77});
  const steel = material(0x6b6e65, {roughness: .54, metalness: .18});
  const panel = material(0xcda473);
  const plaster = material(0xf4dfb9);
  const wainscot = material(0xb69870);
  const wallZ = -7;
  const finish = [trim, trim, tableTop, trim, trim, trim];

  function schoolDesks(parent, layouts, topFinish = finish) {
    const batches = new Map();
    for (const layout of layouts) {
      const parts = deskParts(layout);
      const key = JSON.stringify([parts.top.size, parts.apron.size, parts.legHeight, parts.legTopRadius, parts.legBaseRadius]);
      if (!batches.has(key)) batches.set(key, []);
      batches.get(key).push(parts);
    }
    for (const group of batches.values()) {
      const {top, apron, legHeight, legTopRadius, legBaseRadius} = group[0];
      furnitureBatch(parent, new THREE.BoxGeometry(...top.size), topFinish, group.map(({top}) => top.position));
      furnitureBatch(parent, new THREE.BoxGeometry(...apron.size), trim, group.map(({apron}) => apron.position));
      furnitureBatch(parent, new THREE.CylinderGeometry(legTopRadius, legBaseRadius, legHeight, 10), steel,
        group.flatMap(({legs}) => legs));
    }
  }

  function schoolChairs(parent, layouts) {
    const chairs = layouts.map(({x, z, depth}) => [x, z - depth / 2 - .58]);
    const seatY = FLOOR_Y + .98;
    furnitureBatch(parent, new THREE.BoxGeometry(.94, .12, .85), finish, chairs.map(([x, z]) => [x, seatY, z]));
    furnitureBatch(parent, new THREE.BoxGeometry(1, .48, .12), panel,
      chairs.map(([x, z]) => [x, seatY + .80, z - .38]));
    furnitureBatch(parent, new THREE.BoxGeometry(.066, 1.74, .066), steel,
      chairs.flatMap(([x, z]) => [-.37, .37].map(offset => [x + offset, FLOOR_Y + .87, z - .34])));
    furnitureBatch(parent, new THREE.BoxGeometry(.066, .98, .066), steel,
      chairs.flatMap(([x, z]) => [-.37, .37].map(offset => [x + offset, FLOOR_Y + .49, z + .31])));
  }

  const floor = material(0xffffff, {map: paintedTexture(768, 768, (ctx, w, h) => {
    const tones = ['#c9b99e', '#d4c4a9', '#c6b69b', '#cebea2'];
    ctx.fillStyle = '#ad9f83';
    ctx.fillRect(0, 0, w, h);
    for (let z = 0; z < 12; z++) {
      for (let x = 0; x < 12; x++) {
        ctx.fillStyle = tones[(x * 7 + z * 11 + x * z) % tones.length];
        ctx.fillRect(x * 64 + 1, z * 64 + 1, 62, 62);
      }
    }
    for (let i = 0; i < 12000; i++) {
      ctx.fillStyle = i % 3 ? '#6d503024' : '#fff4d34a';
      ctx.fillRect(i * 179 % w, (i * 233 + Math.floor(i / 51)) % h, 1 + i % 2, 1);
    }
  }), roughness: .91});
  box(scene, [26, .1, 25], [0, FLOOR_Y - .05, -1], floor);
  box(scene, [.22, 8, 24], [-11.8, FLOOR_Y + 4, 1], plaster);
  box(scene, [.22, 8, 24], [11.8, FLOOR_Y + 4, 1], plaster);
  const front = new THREE.Group();
  box(front, [24, 8, .22], [0, FLOOR_Y + 4, wallZ], plaster);
  scene.add(front);
  box(front, [23.8, 1.65, .09], [0, FLOOR_Y + .825, wallZ + .14], wainscot);
  box(front, [23.8, .08, .17], [0, FLOOR_Y + 1.65, wallZ + .18], trim);

  const slate = material(0xffffff, {map: paintedTexture(640, 256, (ctx, w, h) => {
    ctx.fillStyle = '#4d5b53';
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 1000; i++) {
      ctx.fillStyle = i % 2 ? '#dddac711' : '#202d2322';
      ctx.fillRect(i * 163 % w, i * 43 % h, 5 + i % 43, 1 + i % 4);
    }
    ctx.fillStyle = '#ede7d6c9';
    ctx.font = '34px cursive';
    ctx.fillText('a² + b² = c²', 58, 97);
    ctx.strokeStyle = '#ede7d6af';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(369, 186);
    ctx.lineTo(369, 62);
    ctx.lineTo(541, 186);
    ctx.closePath();
    ctx.moveTo(369, 168);
    ctx.lineTo(387, 168);
    ctx.lineTo(387, 186);
    ctx.stroke();
  })});
  box(front, [6.55, 2.55, .13], [0, .35, wallZ + .16], trim);
  box(front, [6.28, 2.30, .07], [0, .35, wallZ + .25], slate);
  box(front, [6.46, .12, .25], [0, -.90, wallZ + .30], trim);
  box(front, [.40, .095, .14], [2.45, -.80, wallZ + .37], material(0xa77b51));
  box(front, [.17, .04, .05], [2.08, -.815, wallZ + .36], material(0xf7eddb));

  const windowFrame = material(0xf4dfbc);
  const panes = material(0xc5dddf, {emissive: 0xffdd9c, emissiveIntensity: .2});
  for (const x of [-5.63, 5.63, 9.14]) {
    box(front, [2.94, 3.07, .13], [x, .72, wallZ + .15], trim);
    box(front, [2.74, 2.87, .06], [x, .72, wallZ + .24], panes);
    box(front, [.08, 2.92, .10], [x, .72, wallZ + .30], windowFrame);
    box(front, [2.76, .10, .10], [x, .78, wallZ + .30], windowFrame);
    box(front, [3.1, .13, .31], [x, -.86, wallZ + .32], windowFrame);
  }

  const furniture = new THREE.Group();
  scene.add(furniture);
  let playingTop;
  let lastArena;
  let lastSurface;

  function configure(arena, surface) {
    if (arena === lastArena && surface === lastSurface) return false;
    const {playing, nearby} = classroomDesks(arena);
    const top = tabletopFinish(surface, playing.width, playing.depth);
    if (arena !== lastArena) {
      furniture.traverse(node => {
        node.geometry?.dispose();
        if (node.isInstancedMesh) node.dispose();
      });
      furniture.clear();
      schoolDesks(furniture, [playing], [trim, trim, top, trim, trim, trim]);
      playingTop = furniture.children[0];
      schoolDesks(furniture, nearby);
      schoolChairs(furniture, nearby);
      for (const [index, {x, z, height}] of nearby.entries()) {
        const book = exerciseBook(.79, .57, notebookCovers[index % notebookCovers.length]);
        book.position.set(x + (index % 2 ? .32 : -.43), height + .025, z);
        book.rotation.y = index % 2 ? .27 : -.14;
        furniture.add(book);
      }
    } else playingTop.material[2] = top;
    lastArena = arena;
    lastSurface = surface;
    return true;
  }
  configure('classic', 'classic');

  // The portrait camera looks diagonally across the other side of the room.
  const portraitWall = front.clone();
  portraitWall.rotation.y = Math.PI / 2;
  portraitWall.position.x = -1.55;
  portraitWall.visible = false;
  scene.add(portraitWall);
  return {portraitWall, configure};
}

function createAimGuide(scene) {
  const guide = new THREE.Group();
  guide.visible = false;
  scene.add(guide);

  const spacing = .23;
  const dashLength = .13;
  const ink = new THREE.MeshBasicMaterial({
    color: 0xfffcf3, transparent: true, opacity: .89, depthWrite: false, toneMapped: false,
  });
  const dashes = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, .027), ink,
    Math.ceil(Math.max(...Object.values(arenas).map(({width, depth}) => Math.hypot(width, depth))) / spacing));
  dashes.rotation.x = -Math.PI / 2;
  dashes.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  dashes.frustumCulled = false;
  guide.add(dashes);

  const contactMark = new THREE.Mesh(new THREE.RingGeometry(.060, .083, 24), ink);
  contactMark.rotation.x = -Math.PI / 2;
  guide.add(contactMark);
  const transform = new THREE.Matrix4();

  return {
    update(state, dx, dz, player, grab) {
      const pull = Math.hypot(dx, dz);
      const pen = state?.pens[player]?.p;
      if (!pen || (!grab && pull < MIN_PULL)) {
        guide.visible = false;
        return;
      }
      const origin = grab ? {x: pen.x + grab.x, z: pen.z + grab.z} : pen;
      guide.position.set(origin.x, pen.y + profiles[state.types[player]].radius + .018, origin.z);
      guide.visible = true;
      contactMark.visible = Boolean(grab);
      if (pull < MIN_PULL) {
        dashes.count = 0;
        return;
      }
      const x = dx / pull;
      const z = dz / pull;
      const {distance, contact} = aimGuideEnd(state, player, x, z, origin);

      guide.rotation.y = -Math.atan2(z, x);
      const limit = contact ? distance - .085 : distance;
      let count = 0;
      for (let start = .035; start < limit && count < dashes.instanceMatrix.count; start += spacing) {
        const length = Math.min(dashLength, limit - start);
        transform.makeScale(length, 1, 1).setPosition(start + length / 2, 0, 0);
        dashes.setMatrixAt(count++, transform);
      }
      dashes.count = count;
      dashes.instanceMatrix.needsUpdate = true;
    },
    clear() { guide.visible = false; },
  };
}

export function createArena(host, input, {onCameraSettled, onResize} = {}) {
  const stage = createStage(host, {shadows: true, onResize});
  const {scene, camera, canvas} = stage;
  scene.background = new THREE.Color(0xe7d7b8);
  scene.fog = new THREE.Fog(0xe7d7b8, 24, 58);
  scene.add(new THREE.HemisphereLight(0xfff1db, 0xbfa28d, 1.8));
  const light = new THREE.DirectionalLight(0xffe6ad, 2.15);
  light.position.set(-5, 9, 3);
  light.castShadow = true;
  light.shadow.mapSize.set(1536, 1536);
  light.shadow.normalBias = .018;
  Object.assign(light.shadow.camera, {left: -9.5, right: 9.5, top: 8, bottom: -8});
  scene.add(light);
  const {portraitWall, configure} = classroom(scene);

  const pawns = teams.map(color => {
    const group = new THREE.Group();
    const marker = new THREE.Mesh(
      new THREE.RingGeometry(.32, .35, 48),
      new THREE.MeshBasicMaterial({color, side: THREE.DoubleSide, transparent: true, opacity: .8})
    );
    marker.rotation.x = -Math.PI / 2;
    marker.position.y = .012;
    scene.add(group, marker);
    return {group, marker, type: null};
  });

  const ray = new THREE.Raycaster();
  const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0));
  const coords = new THREE.Vector2();
  const start = new THREE.Vector3();
  const end = new THREE.Vector3();
  const nearest = new THREE.Vector3();
  const axis = new THREE.Vector3();
  const center = new THREE.Vector3();
  const guide = createAimGuide(scene);
  const cameraRig = createCameraRig(camera, portraitWall);
  let state;
  let interpolateMotion = true;
  let rerenderPositions = true;
  let previousFrame;
  let remoteAim;
  const cameraTarget = new THREE.Vector3();
  const rotation = new THREE.Quaternion();

  function pointerRay(event) {
    const bounds = canvas.getBoundingClientRect();
    coords.set((event.clientX - bounds.left) * 2 / bounds.width - 1,
      1 - (event.clientY - bounds.top) * 2 / bounds.height);
    ray.setFromCamera(coords, camera);
  }

  function frame(now) {
    const elapsed = Math.min(50, now - (previousFrame ?? now - 16.7));
    previousFrame = now;
    let aiming = false;
    if (remoteAim?.startedAt !== undefined) {
      const progress = THREE.MathUtils.clamp((now - remoteAim.startedAt) / 40, 0, 1);
      remoteAim.x = THREE.MathUtils.lerp(remoteAim.fromX, remoteAim.dx, progress);
      remoteAim.z = THREE.MathUtils.lerp(remoteAim.fromZ, remoteAim.dz, progress);
      guide.update(state, remoteAim.x, remoteAim.z, remoteAim.player, remoteAim.grab);
      remoteAim.power(Math.hypot(remoteAim.x, remoteAim.z) / MAX_PULL, remoteAim.x, remoteAim.z, remoteAim.grab);
      aiming = progress < 1;
      if (!aiming) remoteAim.startedAt = undefined;
    }
    const wallWasVisible = portraitWall.visible;
    const wasMoving = cameraRig.moving;
    const cameraMoving = cameraRig.frame(now);
    if (wasMoving && !cameraRig.moving) onCameraSettled?.();
    let shadowsChanged = wallWasVisible !== portraitWall.visible;
    if (!state) {
      if (shadowsChanged) stage.updateShadows();
      return cameraMoving;
    }
    const interpolate = !rerenderPositions && (state.phase === 'drop' || (state.phase === 'moving' && interpolateMotion));
    const positionBlend = 1 - Math.pow(.58, elapsed / 16.7);
    const rotationBlend = 1 - Math.pow(.52, elapsed / 16.7);
    let pensMoving = false;
    pawns.forEach(({group, marker}, index) => {
      const pose = state.pens[index];
      shadowsChanged ||= group.visible !== Boolean(pose);
      group.visible = Boolean(pose);
      if (!pose) {
        marker.visible = false;
        return;
      }
      cameraTarget.copy(pose.p);
      rotation.copy(pose.q);
      const betweenPoses = interpolate && (
        group.position.distanceToSquared(cameraTarget) > .000025 || 1 - Math.abs(group.quaternion.dot(rotation)) > .000001
      );
      if (!betweenPoses) {
        shadowsChanged ||= !group.position.equals(cameraTarget) || !group.quaternion.equals(rotation);
        group.position.copy(cameraTarget);
        group.quaternion.copy(rotation);
      } else {
        group.position.lerp(cameraTarget, positionBlend);
        group.quaternion.slerp(rotation, rotationBlend);
        shadowsChanged = pensMoving = true;
      }
      marker.visible = state.ready && state.phase === 'aim' && !state.fallen?.[index] && group.position.y > 0;
      marker.position.x = group.position.x;
      marker.position.z = group.position.z;
      marker.material.opacity = index === state.turn ? .92 : .23;
      marker.scale.setScalar(index === state.turn ? 1.12 : 1);
    });
    rerenderPositions = false;
    if (shadowsChanged) stage.updateShadows();
    return cameraMoving || pensMoving || aiming;
  }

  for (const [event, handler] of Object.entries(input)) canvas.addEventListener(event, handler);
  stage.run(frame);
  matchMedia(phonePortraitQuery).addEventListener('change', stage.requestRender);
  matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', stage.requestRender);
  return {
    canvas,
    get cameraMoving() { return cameraRig.moving; },
    update(next, perspectivePlayer, {keepCamera = false, smoothMotion = true} = {}) {
      if (!keepCamera) cameraRig.track(next, perspectivePlayer);
      const config = matchConfig(next.config);
      if (configure(config.arena, config.surface)) {
        const {width, depth} = arenas[config.arena];
        const spread = Math.max(9.5, Math.hypot(width, depth) / 2 + 4.5);
        Object.assign(light.shadow.camera, {left: -spread, right: spread, top: spread, bottom: -spread});
        light.shadow.camera.updateProjectionMatrix();
        stage.updateShadows();
      }
      if (!state || state.round !== next.round || state.ready !== next.ready || state.phase !== next.phase) rerenderPositions = true;
      interpolateMotion = smoothMotion;
      state = next;
      stage.requestRender();
      pawns.forEach((pawn, index) => {
        const type = next.types[index];
        if (!type || pawn.type === type) return;
        pawn.type = type;
        void penModel(type).then(model => {
          if (pawn.type !== type) return;
          pawn.group.clear();
          pawn.group.add(model);
          stage.updateShadows();
          stage.requestRender();
        });
      });
    },
    point(event, height) {
      pointerRay(event);
      plane.constant = -height;
      return ray.ray.intersectPlane(plane, new THREE.Vector3());
    },
    grab(event, player) {
      pointerRay(event);
      const {p, q} = state.pens[player];
      const {length, radius} = profiles[state.types[player]];
      const half = length / 2;
      const pawn = pawns[player].group;
      center.copy(p);
      axis.set(1, 0, 0).applyQuaternion(q);
      start.copy(center).addScaledVector(axis, -half);
      end.copy(center).addScaledVector(axis, half);
      const distance = ray.ray.distanceSqToSegment(start, end, undefined, nearest);
      const hit = ray.intersectObject(pawn, true)[0];
      const depth = ray.ray.direction.dot(start.copy(center).sub(camera.position));
      const unitsPerPixel = 2 * depth * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / canvas.clientHeight;
      const touch = event.pointerType === 'touch';
      const slop = radius + Math.min(touch ? .46 : .22, unitsPerPixel * (touch ? 16 : 6));
      if (!hit && distance > slop * slop) return;
      const offset = THREE.MathUtils.clamp((hit?.point ?? nearest).sub(center).dot(axis), -half, half);
      return {offset, x: axis.x * offset, z: axis.z * offset};
    },
    aim(dx, dz, player, grab) {
      cameraRig.hold(true);
      guide.update(state, dx, dz, player, grab);
      stage.requestRender();
    },
    rivalAim(dx, dz, player, power, grab) {
      remoteAim ??= {x: 0, z: 0};
      Object.assign(remoteAim, {
        player, power, dx, dz, grab, fromX: remoteAim.x, fromZ: remoteAim.z, startedAt: performance.now(),
      });
      stage.requestRender();
    },
    holdAim() { cameraRig.hold(true); },
    clearAim() {
      remoteAim = undefined;
      cameraRig.hold(false);
      guide.clear();
      stage.requestRender();
    },
    setView(view) {
      cameraRig.select(view);
      stage.requestRender();
    },
    resetView() {
      cameraRig.reset();
      stage.requestRender();
    },
  };
}
