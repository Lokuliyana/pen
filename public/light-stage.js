import {PerspectiveCamera, Plane, Quaternion, Raycaster, Vector2, Vector3} from 'three';
import {DESK_WIDTH, DESK_DEPTH, FLOOR_Y, MAX_PULL, MIN_PULL} from './arena-config.js';
import {createCameraRig} from './cameras.js';
import {deskParts, nearbyDesks, playingDesk} from './classroom-desks.js';
import {profiles} from './profiles.js';
import {renderFrames} from './render-frames.js';

const inks = ['#254f97', '#a43731', '#35674d', '#78528b'];
const barrels = {classic: '#3b639a', slim: '#354c57', heavy: '#86463a', grip: '#396c55'};
const halfWidth = DESK_WIDTH / 2;
const halfDepth = DESK_DEPTH / 2;

function createCanvas(host, draw) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', {alpha: false});
  canvas.style.width = canvas.style.height = '100%';
  canvas.style.display = 'block';
  canvas.style.touchAction = 'none';
  host.append(canvas);
  const view = {canvas, ctx, width: 0, height: 0, changed: true};
  const request = renderFrames(now => draw(view, now), {
    maxHz: 30,
    visible: () => !document.hidden && view.width > 0 && !host.closest('[hidden]'),
  });
  function resize() {
    const {clientWidth, clientHeight} = host;
    if (!clientWidth || !clientHeight) return;
    const scale = Math.min(1, 840 / Math.max(clientWidth, clientHeight));
    const width = Math.max(1, Math.round(clientWidth * scale));
    const height = Math.max(1, Math.round(clientHeight * scale));
    if (view.width !== width || view.height !== height) {
      view.width = canvas.width = width;
      view.height = canvas.height = height;
      view.changed = true;
    }
    request();
  }
  new ResizeObserver(resize).observe(host);
  document.addEventListener('visibilitychange', request);
  return {canvas, request};
}

function projector(camera) {
  const point = new Vector3();
  function project(x, y, z, width, height) {
    point.set(x, y, z).project(camera);
    if (point.z < -1 || point.z > 1) return;
    return [(point.x + 1) * width / 2, (1 - point.y) * height / 2, point.z];
  }
  return project;
}

function line(ctx, from, to, color, width) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(from[0], from[1]);
  ctx.lineTo(to[0], to[1]);
  ctx.stroke();
}

function dot(ctx, point, color, radius) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(point[0], point[1], radius, 0, Math.PI * 2);
  ctx.fill();
}

function poly(ctx, vertices, color) {
  ctx.beginPath();
  ctx.moveTo(vertices[0][0], vertices[0][1]);
  for (let index = 1; index < vertices.length; index++) ctx.lineTo(vertices[index][0], vertices[index][1]);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

function deskFaces(layout, main) {
  const {top, legs, legHeight} = deskParts(layout);
  const [x, y, z] = top.position;
  const [dx, dy, dz] = top.size.map(value => value / 2);
  const corners = [[x - dx, z - dz], [x + dx, z - dz], [x + dx, z + dz], [x - dx, z + dz]];
  const upper = corners.map(([cx, cz]) => [cx, y + dy, cz]);
  const lower = corners.map(([cx, cz]) => [cx, y - dy, cz]);
  const rim = ['#996538', '#b37743', '#a06a3c', '#bd854d'];
  const faces = corners.map((_, index) => ({
    vertices: [upper[index], upper[(index + 1) % 4], lower[(index + 1) % 4], lower[index]],
    color: rim[index],
  }));
  for (const [legX, legY, legZ] of legs) {
    faces.push({vertices: [
      [legX - .055, legY + legHeight / 2, legZ], [legX + .055, legY + legHeight / 2, legZ],
      [legX + .065, legY - legHeight / 2, legZ], [legX - .065, legY - legHeight / 2, legZ],
    ], color: '#6d6960'});
  }
  return [...faces, {vertices: upper, color: main ? '#d6a367' : '#c38e55', grain: main}];
}

function makeBackground(camera, project) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', {alpha: false});
  const furniture = [...nearbyDesks.flatMap(desk => deskFaces(desk, false)), ...deskFaces(playingDesk, true)];
  const chalkboard = [[-3.2, -.85, -7], [3.2, -.85, -7], [3.2, 1.45, -7], [-3.2, 1.45, -7]];

  return {
    canvas,
    draw(width, height) {
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      const sky = ctx.createLinearGradient(0, 0, 0, height);
      sky.addColorStop(0, '#f3dfb8');
      sky.addColorStop(1, '#c6aa83');
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, width, height);
      function worldLine(a, b, color, thickness) {
        const from = project(...a, width, height);
        const to = project(...b, width, height);
        if (from && to) line(ctx, from, to, color, thickness);
      }
      for (let offset = -10; offset <= 10; offset += 2) {
        worldLine([offset, FLOOR_Y, -7], [offset, FLOOR_Y, camera.position.z - 1], '#826d532b', 1);
        if (offset < camera.position.z - 1) worldLine([-10, FLOOR_Y, offset], [10, FLOOR_Y, offset], '#826d532b', 1);
      }
      const board = chalkboard.map(vertex => project(...vertex, width, height));
      if (board.every(Boolean)) {
        poly(ctx, board, '#4f6057');
        worldLine(chalkboard[0], chalkboard[1], '#8c633b', 4);
      }
      const faces = furniture.map(face => {
        const vertices = face.vertices.map(vertex => project(...vertex, width, height));
        return vertices.every(Boolean) && {...face, vertices, depth: vertices.reduce((total, vertex) => total + vertex[2], 0) / 4};
      }).filter(Boolean).sort((a, b) => b.depth - a.depth);
      for (const face of faces) {
        poly(ctx, face.vertices, face.color);
        if (!face.grain) continue;
        for (let index = 1; index < 17; index++) {
          const z = -halfDepth + index * DESK_DEPTH / 17;
          worldLine([-halfWidth, .001, z], [halfWidth, .001, z], '#78452029', .7);
        }
      }
    },
  };
}

function penPainter(camera, project) {
  const axis = new Vector3();
  const rotation = new Quaternion();
  return function paint(ctx, {p, q}, type, index, width, height, active = false) {
    const {length, radius} = profiles[type];
    axis.set(1, 0, 0).applyQuaternion(rotation.copy(q));
    const tip = project(p.x + axis.x * length / 2, p.y + axis.y * length / 2, p.z + axis.z * length / 2, width, height);
    const tail = project(p.x - axis.x * length / 2, p.y - axis.y * length / 2, p.z - axis.z * length / 2, width, height);
    if (!tip || !tail) return;
    const distance = Math.max(1, camera.position.distanceTo(p));
    const thickness = Math.max(2, radius * height / (distance * Math.tan(camera.fov * Math.PI / 360)));
    if (p.y > 0 && Math.abs(p.x) < halfWidth && Math.abs(p.z) < halfDepth) {
      const shadow = project(p.x, .008, p.z, width, height);
      if (shadow) {
        ctx.fillStyle = '#4d302431';
        ctx.beginPath();
        ctx.ellipse(shadow[0], shadow[1], thickness * 2.5, thickness * .6, 0, 0, Math.PI * 2);
        ctx.fill();
        if (active) {
          ctx.strokeStyle = inks[index];
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.ellipse(shadow[0], shadow[1], thickness * 2.7, thickness * 1.38, 0, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }
    const grip = [tip[0] * .82 + tail[0] * .18, tip[1] * .82 + tail[1] * .18];
    line(ctx, tail, grip, '#292e30', thickness + 1.4);
    line(ctx, tail, grip, barrels[type], thickness);
    line(ctx, grip, tip, '#d3d8d4', Math.max(1.2, thickness * .42));
    const band = [tail[0] * .73 + tip[0] * .27, tail[1] * .73 + tip[1] * .27];
    line(ctx, tail, band, inks[index] ?? barrels[type], Math.max(2, thickness * .72));
  };
}

export function createPreview(host) {
  const camera = new PerspectiveCamera(34, 1, .05, 30);
  const paint = penPainter(camera, projector(camera));
  const rotation = new Quaternion();
  const yAxis = new Vector3(0, 1, 0);
  let type = 'classic';
  let angle = -.55;
  let pointer;
  let lastX;
  const {canvas, request} = createCanvas(host, view => {
    const {ctx, width, height, changed} = view;
    const distance = 3.7 * Math.max(1, .9 * height / width);
    camera.aspect = width / height;
    camera.position.set(0, distance * .56, distance);
    camera.lookAt(0, 0, 0);
    if (changed) {
      camera.updateProjectionMatrix();
      view.changed = false;
    }
    camera.updateMatrixWorld();
    ctx.fillStyle = '#e2b477';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#f7e8cb';
    ctx.fillRect(width * .11, height * .16, width * .78, height * .68);
    for (let y = Math.round(height * .25); y < height * .84; y += 12) {
      line(ctx, [width * .11, y], [width * .89, y], '#8ba5ba60', 1);
    }
    rotation.setFromAxisAngle(yAxis, angle);
    paint(ctx, {p: {x: 0, y: .12, z: 0}, q: rotation}, type, null, width, height);
    return false;
  });
  canvas.addEventListener('pointerdown', event => {
    pointer = event.pointerId;
    lastX = event.clientX;
    canvas.setPointerCapture(pointer);
  });
  canvas.addEventListener('pointermove', event => {
    if (event.pointerId !== pointer) return;
    angle += (event.clientX - lastX) * .013;
    lastX = event.clientX;
    request();
  });
  canvas.addEventListener('lostpointercapture', () => { pointer = undefined; });
  return {
    select(next) {
      type = next;
      angle = -.55;
      request();
    },
  };
}

export function createArena(host, input) {
  const camera = new PerspectiveCamera(38, 1, .05, 90);
  const rig = createCameraRig(camera, {visible: false});
  const ray = new Raycaster();
  const plane = new Plane(new Vector3(0, 1, 0), -.075);
  const project = projector(camera);
  const background = makeBackground(camera, project);
  const paintPen = penPainter(camera, project);
  const readout = host.querySelector('#aim-readout');
  let backgroundDirty = true;
  let state;
  let aim;

  const {canvas, request} = createCanvas(host, (view, now) => {
    const {ctx, width, height, changed} = view;
    if (changed) {
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      view.changed = false;
    }
    const movingView = rig.frame(now);
    if (changed || backgroundDirty || movingView) background.draw(width, height);
    backgroundDirty = movingView;
    ctx.drawImage(background.canvas, 0, 0);
    state?.pens.forEach((pose, index) => {
      paintPen(ctx, pose, state.types[index], index, width, height,
        state.ready && state.phase === 'aim' && state.turn === index && !state.fallen?.[index]);
    });
    if (!aim) return movingView;
    const {origin, dx, dz, player} = aim;
    const start = project(origin.x, .03, origin.z, width, height);
    const grab = project(origin.x - dx, .03, origin.z - dz, width, height);
    const length = Math.hypot(dx, dz);
    if (!start || !grab || length < MIN_PULL) return movingView;
    line(ctx, grab, start, inks[player], 2);
    dot(ctx, grab, inks[player], 4);
    for (let meter = .24; meter < 2.5; meter += .24) {
      const x = origin.x + dx / length * meter;
      const z = origin.z + dz / length * meter;
      if (Math.abs(x) > halfWidth || Math.abs(z) > halfDepth) break;
      const point = project(x, .03, z, width, height);
      if (point) dot(ctx, point, inks[player], 2);
    }
    readout.style.left = Math.min(host.clientWidth - 30, Math.max(30, grab[0] * host.clientWidth / width)) + 'px';
    readout.style.top = Math.min(host.clientHeight - 25, Math.max(24, grab[1] * host.clientHeight / height - 10)) + 'px';
    return movingView;
  });
  for (const [event, handler] of Object.entries(input)) canvas.addEventListener(event, handler);

  function showAim(origin, dx, dz, player) {
    aim = {origin, dx, dz, player};
    const power = Math.min(1, Math.hypot(dx, dz) / MAX_PULL);
    readout.hidden = Math.hypot(dx, dz) < MIN_PULL;
    readout.textContent = Math.round(power * 100) + '%';
    readout.style.setProperty('--aim-ink', inks[player]);
    readout.dataset.maxed = String(power === 1);
    request();
  }

  return {
    canvas,
    update(next, perspectivePlayer) {
      state = next;
      rig.track(next, perspectivePlayer);
      request();
    },
    point(event) {
      const rect = canvas.getBoundingClientRect();
      ray.setFromCamera(new Vector2(
        2 * (event.clientX - rect.left) / rect.width - 1,
        1 - 2 * (event.clientY - rect.top) / rect.height,
      ), camera);
      return ray.ray.intersectPlane(plane, new Vector3());
    },
    holdAim() { rig.hold(true); },
    aim(...args) {
      rig.hold(true);
      showAim(...args);
    },
    rivalAim: showAim,
    clearAim() {
      rig.hold(false);
      aim = undefined;
      readout.hidden = true;
      request();
    },
    setView(value) {
      rig.select(value);
      backgroundDirty = true;
      request();
    },
    resetView() {
      rig.reset();
      state = undefined;
      backgroundDirty = true;
      request();
    },
  };
}
