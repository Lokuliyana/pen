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
  const goalOrbit = new Spherical();
  const orbit = new Spherical();
  let view = DEFAULT_CAMERA_VIEW;
  let arena = arenas.classic;
  let player = 0;
  let players = 2;
  let povWidth = 0;
  let povDepth = 0;
  let previousFrame;
  let held = false;
  let moving = false;

  function frame(now) {
    if (held) return false;
    const aspect = camera.aspect;
    const narrow = phonePortrait.matches || aspect < .92;
    const sideways = aspect < arena.width / arena.depth && aspect < 1;
    portraitWall.visible = phonePortrait.matches && view !== 'pov';
    let fov = narrow ? 49 : 39;
    focus.set(0, .15, 0);
    if (view === 'top') {
      offset.set(sideways ? .001 : 0, 1, sideways ? 0 : .001);
      fov = 24;
    } else if (view === 'pov') {
      const side = players === 3 && player === 2 ? 0 : player % 2 ? 1 : -1;
      const end = players === 2 ? .08 : player < 2 ? .34 : -.34;
      focus.y = .10;
      offset.set(side, narrow ? .79 : .65, side ? end : .94);
      fov = narrow ? 53 : 44;
    } else if (view === 'wide') {
      offset.set(sideways ? .85 : .20, 1.02, sideways ? .35 : 1.25);
      fov = narrow ? 55 : 46;
    } else if (view === 'close') {
      offset.set(sideways ? .85 : .15, .85, sideways ? .30 : .8);
    } else {
      offset.set(sideways ? .90 : .04, 1, sideways ? .42 : .90);
    }
    offset.normalize();
    right.set(offset.z, 0, -offset.x).normalize();
    up.crossVectors(offset, right);
    const tangent = Math.tan(MathUtils.degToRad(fov / 2));
    // Fit every corner of the play area plus a margin for the height of a resting pen.
    let distance = 0;
    const inset = view === 'wide' ? .65 : view === 'close' ? .92 : .84;
    const halfWidth = view === 'pov' ? Math.max(arena.width * .34, povWidth) : arena.width / 2;
    const halfDepth = view === 'pov' ? Math.max(arena.depth * .33, povDepth) : arena.depth / 2;
    for (const x of [-halfWidth, halfWidth]) {
      for (const z of [-halfDepth, halfDepth]) {
        for (const y of [0, .22]) {
          corner.set(x, y, z).sub(focus);
          const fit = Math.max(Math.abs(corner.dot(right)) / aspect, Math.abs(corner.dot(up))) / (tangent * inset);
          distance = Math.max(distance, corner.dot(offset) + fit);
        }
      }
    }
    goalOrbit.setFromVector3(offset.multiplyScalar(distance));
    const mix = previousFrame === undefined || reduceMotion.matches
      ? 1 : 1 - Math.exp(-Math.min(now - previousFrame, 100) / 72);
    previousFrame = now;
    const turn = MathUtils.euclideanModulo(goalOrbit.theta - orbit.theta + Math.PI, 2 * Math.PI) - Math.PI;
    orbit.theta += turn * mix;
    orbit.phi = MathUtils.lerp(orbit.phi, goalOrbit.phi, mix);
    orbit.radius = MathUtils.lerp(orbit.radius, goalOrbit.radius, mix);
    shownFocus.lerp(focus, mix);

    const nextFov = MathUtils.lerp(camera.fov, fov, mix);
    if (Math.abs(camera.fov - fov) > .001) {
      camera.fov = nextFov;
      camera.updateProjectionMatrix();
    }
    camera.position.setFromSpherical(orbit).add(shownFocus);
    camera.lookAt(shownFocus);
    camera.updateMatrixWorld();
    moving = Math.abs(turn * (1 - mix)) > .001 || Math.abs(goalOrbit.phi - orbit.phi) > .001 ||
      Math.abs(goalOrbit.radius - orbit.radius) > .005 || shownFocus.distanceToSquared(focus) > .000025 ||
      Math.abs(camera.fov - fov) > .01;
    return moving;
  }

  return {
    frame,
    get moving() { return moving; },
    track(state, perspectivePlayer) {
      const preset = arenas[state.config?.arena] ?? arenas.classic;
      const nextPlayer = perspectivePlayer ?? state.turn ?? 0;
      if (preset !== arena) povWidth = povDepth = 0;
      if (preset !== arena || (view === 'pov' && (nextPlayer !== player || players !== state.pens.length))) moving = true;
      arena = preset;
      player = nextPlayer;
      players = state.pens.length;
      if (state.phase === 'aim') {
        // Widen the view when needed without moving the viewpoint to the opposite
        // side or changing the pitch after pens land or cross each other.
        let x = arena.width * .34;
        let z = arena.depth * .33;
        for (const [index, {p}] of state.pens.entries()) {
          if (state.fallen?.[index]) continue;
          x = Math.max(x, Math.abs(p.x) + .78);
          z = Math.max(z, Math.abs(p.z) + .78);
        }
        // Keep that coverage for subsequent shots and drops within the match.
        if (view === 'pov' && (x > povWidth && x > arena.width * .34 || z > povDepth && z > arena.depth * .33)) moving = true;
        povWidth = Math.max(povWidth, x);
        povDepth = Math.max(povDepth, z);
      }
    },
    select(value) {
      if (view !== value) moving = true;
      view = value;
    },
    hold(value) { held = value; },
    reset() {
      view = DEFAULT_CAMERA_VIEW;
      arena = arenas.classic;
      povWidth = povDepth = 0;
      held = false;
      moving = false;
      previousFrame = undefined;
    },
  };
}
