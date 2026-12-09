import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {profiles} from './profiles.js';
import {createCameraRig, phonePortraitQuery} from './cameras.js';
import {renderFrames} from './render-frames.js';
import {normalizePen} from './pen-model.js';
import {deskParts, nearbyDesks, playingDesk} from './classroom-desks.js';
import {DESK_WIDTH, DESK_DEPTH, FLOOR_Y, MIN_PULL, MAX_PULL} from './arena-config.js';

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

function createStage(host, {alpha = false, fov = 38, shadows = false, maxHz} = {}) {
  const renderer = new THREE.WebGLRenderer({antialias: true, alpha});
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.04;
  renderer.shadowMap.enabled = shadows;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const canvas = renderer.domElement;
  host.append(canvas);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(fov, 1, .05, 90);
  let paint;

  function resize() {
    if (!host.clientWidth || !host.clientHeight) return;
    renderer.setSize(host.clientWidth, host.clientHeight);
    camera.aspect = host.clientWidth / host.clientHeight;
    camera.updateProjectionMatrix();
    paint();
  }

  function run(draw) {
    paint = renderFrames(now => {
      const active = draw(now);
      renderer.render(scene, camera);
      return active;
    }, {maxHz, visible: () => !document.hidden && !host.closest('[hidden]')});
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    document.addEventListener('visibilitychange', paint);
    resize();
  }
  return {scene, camera, canvas, run, paint: () => paint()};
}

export function createPreview(host) {
  const stage = createStage(host, {alpha: true, fov: 35, maxHz: 30});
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
    stage.paint();
  });
  canvas.addEventListener('lostpointercapture', event => {
    if (event.pointerId !== pointer) return;
    pointer = null;
    lastTouch = undefined;
    stage.paint();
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
      stage.paint();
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

function woodTexture() {
  return paintedTexture(1024, 640, (ctx, w, h) => {
    const finish = ctx.createLinearGradient(0, 0, w, h);
    finish.addColorStop(0, '#c79056');
    finish.addColorStop(.55, '#d7a365');
    finish.addColorStop(1, '#bd824c');
    ctx.fillStyle = finish;
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 1400; i++) {
      const y = i * 137 % h;
      const wave = Math.sin(i * .77) * (4 + i % 26);
      ctx.strokeStyle = i % 4 ? '#77441e15' : '#ffeccf3a';
      ctx.lineWidth = .35 + i % 7 * .21;
      ctx.beginPath();
      ctx.moveTo(-4, y);
      ctx.bezierCurveTo(w * .34, y + wave, w * .62, y - wave, w + 4, y + wave * .2);
      ctx.stroke();
    }
    for (let i = 1; i <= 59; i++) {
      const x = 17 + i * 197 % (w - 36);
      const z = 15 + i * 113 % (h - 33);
      ctx.strokeStyle = i % 2 ? '#6d4a3544' : '#ffe0aa87';
      ctx.lineWidth = i % 3 ? 1 : 2;
      ctx.beginPath();
      ctx.moveTo(x, z);
      ctx.lineTo(x + 7 + (i * i) % 23, z + i % 12 - 6);
      ctx.stroke();
    }
  });
}

function classroom(scene) {
  const tableTop = material(0xffffff, {map: woodTexture(), roughness: .74});
  const trim = material(0x9b5e34, {roughness: .77});
  const steel = material(0x6b6e65, {roughness: .54, metalness: .18});
  const panel = material(0xcda473);
  const plaster = material(0xf4dfb9);
  const wainscot = material(0xb69870);
  const wallZ = -7;
  const finish = [trim, trim, tableTop, trim, trim, trim];

  function schoolDesk(layout) {
    const {top, apron, legHeight, legTopRadius, legBaseRadius, legs} = deskParts(layout);
    box(scene, top.size, top.position, finish);
    box(scene, apron.size, apron.position, trim);
    const legShape = new THREE.CylinderGeometry(legTopRadius, legBaseRadius, legHeight, 10);
    for (const position of legs) {
      const leg = new THREE.Mesh(legShape, steel);
      leg.position.set(...position);
      leg.castShadow = leg.receiveShadow = true;
      scene.add(leg);
    }
  }

  function schoolChair({x, z, depth}) {
    const chairZ = z - depth / 2 - .58;
    const seatY = FLOOR_Y + .98;
    box(scene, [.94, .12, .85], [x, seatY, chairZ], finish);
    box(scene, [1, .48, .12], [x, seatY + .80, chairZ - .38], panel);
    for (const dx of [-.37, .37]) {
      box(scene, [.066, 1.74, .066], [x + dx, FLOOR_Y + .87, chairZ - .34], steel);
      box(scene, [.066, .98, .066], [x + dx, FLOOR_Y + .49, chairZ + .31], steel);
    }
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

  schoolDesk(playingDesk);
  for (const [index, desk] of nearbyDesks.entries()) {
    const {x, z, height} = desk;
    schoolDesk(desk);
    schoolChair(desk);
    const book = exerciseBook(.79, .57, notebookCovers[index % notebookCovers.length]);
    book.position.set(x + (index % 2 ? .32 : -.43), height + .025, z);
    book.rotation.y = index % 2 ? .27 : -.14;
    scene.add(book);
  }

  // The portrait camera looks diagonally across the other side of the room.
  const portraitWall = front.clone();
  portraitWall.rotation.y = Math.PI / 2;
  portraitWall.position.x = -1.55;
  portraitWall.visible = false;
  scene.add(portraitWall);
  return portraitWall;
}

function createAimGuide(scene, host, camera) {
  const guide = new THREE.Group();
  guide.visible = false;
  scene.add(guide);

  const readout = host.querySelector('#aim-readout');
  const anchor = new THREE.Vector3();
  const projected = new THREE.Vector3();
  const overlay = {toneMapped: false, depthTest: false, depthWrite: false};
  const ink = new THREE.MeshBasicMaterial({color: teams[0], ...overlay});
  const paper = new THREE.MeshBasicMaterial({color: 0xfff6e1, ...overlay});
  const strip = new THREE.PlaneGeometry(1, 1);
  const circle = new THREE.CircleGeometry(1, 20);

  function flat(parent, geometry, paint, layer) {
    const mesh = new THREE.Mesh(geometry, paint);
    mesh.rotation.x = -Math.PI / 2;
    mesh.renderOrder = 10 + layer;
    parent.add(mesh);
    return mesh;
  }

  const tetherBorder = flat(guide, strip, paper, 0);
  const tether = flat(guide, strip, ink, 1);
  flat(guide, circle, paper, 2).scale.setScalar(.069);
  flat(guide, circle, ink, 3).scale.setScalar(.044);

  const handle = new THREE.Group();
  const grip = flat(handle, circle, paper, 2);
  grip.scale.setScalar(.134);
  flat(handle, new THREE.RingGeometry(.077, .106, 32), ink, 3);
  flat(handle, new THREE.CircleGeometry(.033, 16), ink, 3);
  guide.add(handle);

  const dots = Array.from({length: 17}, (_, index) => {
    const bead = new THREE.Group();
    flat(bead, circle, paper, 0).scale.setScalar(.048);
    flat(bead, circle, ink, 1).scale.setScalar(.032);
    bead.position.x = .24 + index * .24;
    guide.add(bead);
    return bead;
  });
  const sight = new THREE.Group();
  flat(sight, new THREE.RingGeometry(.083, .143, 32), paper, 0);
  flat(sight, new THREE.RingGeometry(.099, .125, 32), ink, 1);
  guide.add(sight);

  return {
    update(origin, dx, dz, player) {
      const pull = Math.hypot(dx, dz);
      guide.visible = pull >= MIN_PULL;
      readout.hidden = !guide.visible;
      if (!guide.visible) return;

      const x = dx / pull;
      const z = dz / pull;
      const power = Math.min(1, pull / MAX_PULL);
      const edgeX = x === 0 ? Infinity : (Math.sign(x) * DESK_WIDTH / 2 - origin.x) / x;
      const edgeZ = z === 0 ? Infinity : (Math.sign(z) * DESK_DEPTH / 2 - origin.z) / z;
      const end = Math.min(edgeX, edgeZ, 4.25) - .14;

      guide.position.copy(origin);
      guide.rotation.y = -Math.atan2(z, x);
      tether.position.x = tetherBorder.position.x = -pull / 2;
      tetherBorder.scale.set(pull, .062, 1);
      tether.scale.set(pull, .027 + .014 * power, 1);
      handle.position.x = -pull;
      anchor.set(origin.x - dx, origin.y, origin.z - dz);

      ink.color.setHex(teams[player]);
      for (const bead of dots) bead.visible = bead.position.x < end - .16;
      sight.visible = end >= .33;
      sight.position.x = end;

      readout.textContent = Math.round(power * 100) + '%';
      readout.style.setProperty('--aim-ink', '#' + ink.color.getHexString());
      readout.dataset.maxed = String(power === 1);
    },
    positionReadout() {
      if (readout.hidden) return;
      projected.copy(anchor).project(camera);
      const x = (projected.x + 1) * host.clientWidth / 2;
      const y = (1 - projected.y) * host.clientHeight / 2;
      readout.style.left = THREE.MathUtils.clamp(x, 34, host.clientWidth - 34) + 'px';
      readout.style.top = THREE.MathUtils.clamp(y - 11, 48, host.clientHeight - 27) + 'px';
    },
    clear() {
      guide.visible = false;
      readout.hidden = true;
    },
  };
}

export function createArena(host, input) {
  const stage = createStage(host, {shadows: true});
  const {scene, camera, canvas} = stage;
  scene.background = new THREE.Color(0xe7d7b8);
  scene.fog = new THREE.Fog(0xe7d7b8, 15, 36);
  scene.add(new THREE.HemisphereLight(0xfff1db, 0xbfa28d, 1.8));
  const light = new THREE.DirectionalLight(0xffe6ad, 2.15);
  light.position.set(-5, 9, 3);
  light.castShadow = true;
  light.shadow.mapSize.set(1536, 1536);
  light.shadow.normalBias = .018;
  Object.assign(light.shadow.camera, {left: -9.5, right: 9.5, top: 8, bottom: -8});
  scene.add(light);
  const portraitWall = classroom(scene);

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
  const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -.075);
  const guide = createAimGuide(scene, host, camera);
  const cameraRig = createCameraRig(camera, portraitWall);
  let state;
  let rerenderPositions = true;
  const cameraTarget = new THREE.Vector3();
  const rotation = new THREE.Quaternion();

  function frame(now) {
    const cameraMoving = cameraRig.frame(now);
    guide.positionReadout();
    if (!state) return cameraMoving;
    let pensMoving = false;
    pawns.forEach(({group, marker}, index) => {
      const pose = state.pens[index];
      group.visible = Boolean(pose);
      if (!pose) {
        marker.visible = false;
        return;
      }
      cameraTarget.copy(pose.p);
      rotation.copy(pose.q);
      if (rerenderPositions || !['moving', 'drop'].includes(state.phase)) {
        group.position.copy(cameraTarget);
        group.quaternion.copy(rotation);
      } else {
        group.position.lerp(cameraTarget, .42);
        group.quaternion.slerp(rotation, .48);
        pensMoving ||= group.position.distanceToSquared(cameraTarget) > .0001 ||
          1 - Math.abs(group.quaternion.dot(rotation)) > .0001;
      }
      marker.visible = state.ready && state.phase === 'aim' && !state.fallen?.[index] && group.position.y > 0;
      marker.position.x = group.position.x;
      marker.position.z = group.position.z;
      marker.material.opacity = index === state.turn ? .92 : .23;
      marker.scale.setScalar(index === state.turn ? 1.12 : 1);
    });
    rerenderPositions = false;
    return cameraMoving || pensMoving;
  }

  for (const [event, handler] of Object.entries(input)) canvas.addEventListener(event, handler);
  stage.run(frame);
  return {
    canvas,
    update(next, perspectivePlayer) {
      cameraRig.track(next, perspectivePlayer);
      if (!state || state.round !== next.round || state.ready !== next.ready || state.phase !== next.phase) rerenderPositions = true;
      state = next;
      stage.paint();
      pawns.forEach((pawn, index) => {
        const type = next.types[index];
        if (!type || pawn.type === type) return;
        pawn.type = type;
        void penModel(type).then(model => {
          if (pawn.type !== type) return;
          pawn.group.clear();
          pawn.group.add(model);
          stage.paint();
        });
      });
    },
    point(event) {
      const bounds = canvas.getBoundingClientRect();
      const coords = new THREE.Vector2(
        (event.clientX - bounds.left) * 2 / bounds.width - 1,
        1 - (event.clientY - bounds.top) * 2 / bounds.height
      );
      ray.setFromCamera(coords, camera);
      return ray.ray.intersectPlane(plane, new THREE.Vector3());
    },
    aim(...args) {
      cameraRig.hold(true);
      guide.update(...args);
      stage.paint();
    },
    rivalAim(...args) {
      guide.update(...args);
      stage.paint();
    },
    holdAim() { cameraRig.hold(true); },
    clearAim() {
      cameraRig.hold(false);
      guide.clear();
      stage.paint();
    },
    setView(value) {
      cameraRig.select(value);
      stage.paint();
    },
    resetView() {
      cameraRig.reset();
      stage.paint();
    },
  };
}
