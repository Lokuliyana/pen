import {MathUtils, Spherical, Vector3} from 'three';
import {arenas} from './arena-config.js';

export const phonePortraitQuery = '(max-width: 700px) and (orientation: portrait)';
export const DEFAULT_CAMERA_VIEW = 'pov';

export function createCameraRig(camera, portraitWall) {
  const phonePortrait = matchMedia(phonePortraitQuery);
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const focus = new Vector3();
  const offset = new Vector3();
  const shownFocus = new Vector3();
  const right = new Vector3();
  const up = new Vector3();
  const corner = new Vector3();
  const rivals = new Vector3();
  const goalOrbit = new Spherical();
  const orbit = new Spherical();
  let view = DEFAULT_CAMERA_VIEW;
  let arena = arenas.classic;
  let turn = 0;
  let player;
  let settledPens = [];
  let previousFrame;
  let held = false;
  let moving = false;

  function fitPoint(x, y, z, aspect, tangent, inset) {
    corner.set(x, y, z).sub(focus);
    return corner.dot(offset) + Math.max(Math.abs(corner.dot(right)) / aspect,
      Math.abs(corner.dot(up))) / (tangent * inset);
  }

  function framePov(aspect, fov, active) {
    const own = settledPens[active];
    rivals.set(0, 0, 0);
    let count = 0;
    for (const [index, pen] of settledPens.entries()) {
      if (!pen || index === active) continue;
      rivals.add(pen);
      count++;
    }
    if (count) rivals.divideScalar(count);
    const dx = own && count ? rivals.x - own.x : 0;
    const dz = own && count ? rivals.z - own.z : 0;
    const gap = Math.hypot(dx, dz);
    const scale = Math.max(1, .85 / aspect, Math.min(1.3, gap / 3.4));
    const side = active % 2 ? 1 : -1;
    focus.set(own ? own.x + dx * .58 : 0, .08, own ? own.z + dz * .58 : 0);
    offset.set(gap > .15 ? -dx / gap * 5.55 : side * 5.55, 3.8,
      gap > .15 ? -dz / gap * 5.55 : 0).multiplyScalar(scale);
    let distance = offset.length();
    offset.normalize();
    right.set(offset.z, 0, -offset.x).normalize();
    up.crossVectors(offset, right);
    const tangent = Math.tan(MathUtils.degToRad(fov / 2));
    for (const pen of settledPens) {
      if (!pen) continue;
      for (const x of [pen.x - .76, pen.x + .76]) for (const z of [pen.z - .76, pen.z + .76]) {
        distance = Math.max(distance, fitPoint(x, .13, z, aspect, tangent, .88));
      }
    }
    // Keep the camera on the play side of the classroom walls. Near the
    // chalkboard, tuck it forward while retaining the elevated view.
    offset.multiplyScalar(distance);
    const rear = offset.z < 0 ? (-6.55 - focus.z) / offset.z : Infinity;
    const sideWall = offset.x ? (Math.sign(offset.x) * 11.25 - focus.x) / offset.x : Infinity;
    const room = Math.min(1, rear, sideWall);
    offset.x *= room;
    offset.z *= room;
    goalOrbit.setFromVector3(offset);
    if (room === 1) return fov;

    // The closer position may need a wider lens on a narrow screen.
    offset.normalize();
    right.set(offset.z, 0, -offset.x).normalize();
    up.crossVectors(offset, right);
    let visibleTangent = tangent;
    for (const pen of settledPens) {
      if (!pen) continue;
      for (const x of [pen.x - .76, pen.x + .76]) for (const z of [pen.z - .76, pen.z + .76]) {
        corner.set(x, .13, z).sub(focus);
        const depth = Math.max(.25, goalOrbit.radius - corner.dot(offset));
        const extent = Math.max(Math.abs(corner.dot(right)) / aspect, Math.abs(corner.dot(up)));
        visibleTangent = Math.max(visibleTangent, extent / (depth * .88));
      }
    }
    return Math.min(78, MathUtils.radToDeg(2 * Math.atan(visibleTangent)));
  }

  function frame(now) {
    if (held) return false;
    const aspect = camera.aspect;
    const narrow = phonePortrait.matches || aspect < .92;
    const sideways = aspect < arena.width / arena.depth && aspect < 1;
    const pov = view === 'pov' || view === 'follow';
    portraitWall.visible = phonePortrait.matches && !pov;
    let fov = narrow ? 49 : 39;
    focus.set(0, .15, 0);
    if (view === 'top') {
      offset.set(sideways ? .001 : 0, 1, sideways ? 0 : .001);
      fov = 24;
    } else if (view === 'wide') {
      offset.set(sideways ? .85 : .20, 1.02, sideways ? .35 : 1.25);
      fov = narrow ? 55 : 46;
    } else if (view === 'close') {
      offset.set(sideways ? .85 : .15, .85, sideways ? .30 : .8);
    } else if (!pov) {
      offset.set(sideways ? .90 : .04, 1, sideways ? .42 : .90);
    }
    if (pov) {
      const seat = view === 'follow' ? turn : player ?? turn;
      fov = framePov(aspect, narrow ? 49 : 44, settledPens[seat] ? seat : turn);
    } else {
      offset.normalize();
      right.set(offset.z, 0, -offset.x).normalize();
      up.crossVectors(offset, right);
      const tangent = Math.tan(MathUtils.degToRad(fov / 2));
      let distance = 0;
      const inset = view === 'wide' ? .65 : view === 'close' ? .92 : .84;
      for (const x of [-arena.width / 2, arena.width / 2]) {
        for (const z of [-arena.depth / 2, arena.depth / 2]) {
          for (const y of [0, .22]) distance = Math.max(distance, fitPoint(x, y, z, aspect, tangent, inset));
        }
      }
      goalOrbit.setFromVector3(offset.multiplyScalar(distance));
    }
    const mix = previousFrame === undefined || reduceMotion.matches
      ? 1 : 1 - Math.exp(-Math.min(now - previousFrame, 100) / 72);
    previousFrame = now;
    const sweep = MathUtils.euclideanModulo(goalOrbit.theta - orbit.theta + Math.PI, 2 * Math.PI) - Math.PI;
    orbit.theta += sweep * mix;
    orbit.phi = MathUtils.lerp(orbit.phi, goalOrbit.phi, mix);
    orbit.radius = MathUtils.lerp(orbit.radius, goalOrbit.radius, mix);
    shownFocus.lerp(focus, mix);

    camera.position.setFromSpherical(orbit).add(shownFocus);
    if (pov) {
      camera.position.x = MathUtils.clamp(camera.position.x, -11.25, 11.25);
      camera.position.z = Math.max(-6.55, camera.position.z);
    }
    camera.lookAt(shownFocus);
    camera.updateMatrixWorld();
    let nextFov = MathUtils.lerp(camera.fov, fov, mix);
    if (pov) {
      // When the camera swings sideways, both pens must fit across the narrower portrait frame.
      let tangent = Math.tan(MathUtils.degToRad(nextFov / 2));
      for (const pen of settledPens) {
        if (!pen) continue;
        for (const x of [pen.x - .76, pen.x + .76]) for (const z of [pen.z - .76, pen.z + .76]) {
          corner.set(x, .13, z).applyMatrix4(camera.matrixWorldInverse);
          tangent = Math.max(tangent, Math.max(Math.abs(corner.x) / aspect, Math.abs(corner.y)) /
            (Math.max(.25, -corner.z) * .92));
        }
      }
      nextFov = Math.min(89, MathUtils.radToDeg(2 * Math.atan(tangent)));
    }
    if (Math.abs(camera.fov - nextFov) > .001) {
      camera.fov = nextFov;
      camera.updateProjectionMatrix();
    }
    moving = Math.abs(sweep * (1 - mix)) > .001 || Math.abs(goalOrbit.phi - orbit.phi) > .001 ||
      Math.abs(goalOrbit.radius - orbit.radius) > .005 || shownFocus.distanceToSquared(focus) > .000025 ||
      Math.abs(camera.fov - fov) > .01;
    return moving;
  }

  return {
    frame,
    get moving() { return moving; },
    track(state, perspectivePlayer) {
      const preset = arenas[state.config?.arena] ?? arenas.classic;
      if (preset !== arena) {
        settledPens = [];
        moving = true;
      }
      arena = preset;
      if (state.phase !== 'aim' || state.ready === false) return;
      const nextActive = state.turn ?? 0;
      const positions = state.pens.map(({p}, index) => state.fallen?.[index] ? undefined : p);
      const followsTurn = view === 'follow' || perspectivePlayer === undefined || !positions[perspectivePlayer];
      const changed = perspectivePlayer !== player || (followsTurn && nextActive !== turn) ||
        positions.length !== settledPens.length ||
        positions.some((p, i) => p?.x !== settledPens[i]?.x || p?.z !== settledPens[i]?.z);
      turn = nextActive;
      player = perspectivePlayer;
      if (!changed) return;
      settledPens = positions;
      if (view === 'pov' || view === 'follow') moving = true;
    },
    select(value) {
      if (view !== value) moving = true;
      view = value;
    },
    hold(value) { held = value; },
    reset() {
      view = DEFAULT_CAMERA_VIEW;
      arena = arenas.classic;
      turn = 0;
      player = undefined;
      settledPens = [];
      held = false;
      moving = false;
      previousFrame = undefined;
    },
  };
}
