import {MathUtils, Spherical, Vector3} from 'three';

export const phonePortraitQuery = '(max-width: 700px) and (orientation: portrait)';
export const DEFAULT_CAMERA_VIEW = 'pov';

export function createCameraRig(camera, portraitWall) {
  const phonePortrait = matchMedia(phonePortraitQuery);
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const focus = new Vector3();
  const offset = new Vector3();
  const shownFocus = new Vector3();
  const goalOrbit = new Spherical();
  const orbit = new Spherical();
  let view = DEFAULT_CAMERA_VIEW;
  let pens;
  let player = 0;
  let previousFrame;
  let held = false;

  function frame(now) {
    if (held) return false;
    const aspect = camera.aspect;
    const phone = phonePortrait.matches;
    const narrow = phone || aspect < .92;
    const scale = narrow ? Math.max(1, .72 / aspect) : Math.max(1, 1.15 / aspect);
    portraitWall.visible = phone && view !== 'pov';
    let fov = 38;
    focus.set(0, .50, 0);

    if (view === 'top') {
      focus.y = -.08;
      if (narrow) offset.set(.02 * scale, 12.7 * scale + .08, 0);
      else offset.set(0, 11.9 * scale + .08, .02 * scale);
    } else if (view === 'wide') {
      if (phone) {
        offset.set(11.7, 11.5, 5);
        fov = MathUtils.radToDeg(2 * Math.atan(Math.max(.53, .59 * .62 / aspect)));
      } else {
        offset.set(1.8 * scale, 10 * scale, 12.7 * scale);
        fov = 44;
      }
    } else if ((view === 'pov' || view === 'close') && pens?.length > 2) {
      focus.set(0, .06, 0);
      if (view === 'pov') {
        const own = pens[player] ?? pens[0];
        offset.set((own.x < 0 ? -5.3 : 5.3) * scale, 8.9 * scale, (own.z < 0 ? -3.4 : 3.4) * scale);
      } else offset.set(2.7 * scale, 8.3 * scale, 7.9 * scale);
      fov = phone ? 49 : 44;
    } else if ((view === 'pov' || view === 'close') && pens) {
      const own = pens[player];
      const rival = pens[1 - player];
      const dx = rival.x - own.x;
      const dz = rival.z - own.z;
      const gap = Math.hypot(dx, dz);

      if (view === 'pov') {
        focus.set(own.x + dx * .58, .08, own.z + dz * .58);
        const direction = gap > .15 ? Math.atan2(dx, dz) : (player === 0 ? Math.PI / 2 : -Math.PI / 2);
        const fit = Math.max(1, .85 / aspect, Math.min(1.3, gap / 3.4));
        const backZ = -Math.cos(direction);
        // Stay on the desk side of the chalkboard wall, even when a pen is at the rear edge.
        const wallDistance = backZ < 0 ? (focus.z + 6.55) / -backZ : Infinity;
        const distance = Math.min(5.55 * fit, wallDistance);
        offset.set(-Math.sin(direction) * distance, 3.8 * fit, backZ * distance);
        fov = phone ? 49 : 44;
      } else {
        focus.set((own.x + rival.x) / 2, .04, (own.z + rival.z) / 2);
        const distance = Math.max(4.55, gap * 1.15 / Math.min(1, aspect));
        if (phone) offset.set(.65 * distance, .82 * distance, .48 * distance);
        else offset.set(.16 * distance, .83 * distance, .82 * distance);
        fov = 39;
      }
    } else if (phone) {
      focus.y = -.05;
      offset.set(9.2, 8.65, 3.1);
      fov = MathUtils.radToDeg(2 * Math.atan(Math.max(.44, .51 * .62 / aspect)));
    } else if (narrow) {
      focus.y = -.08;
      offset.set(4.5 * scale, 10.3 * scale + .08, 0);
    } else {
      offset.set(0, 6.9 * scale - .50, 7.4 * scale);
    }

    goalOrbit.setFromVector3(offset);
    const mix = previousFrame === undefined || reduceMotion.matches
      ? 1 : 1 - Math.exp(-Math.min(now - previousFrame, 35) / 72);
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
    return Math.abs(turn * (1 - mix)) > .001 || Math.abs(goalOrbit.phi - orbit.phi) > .001 ||
      Math.abs(goalOrbit.radius - orbit.radius) > .005 || shownFocus.distanceToSquared(focus) > .000025 ||
      Math.abs(camera.fov - fov) > .01;
  }

  return {
    frame,
    track(state, perspectivePlayer) {
      player = perspectivePlayer ?? state.turn;
      if (state.phase === 'drop') pens = undefined;
      else if (state.ready && (state.phase === 'aim' || !pens)) {
        pens = state.pens.map(pen => pen.p);
      }
    },
    select(value) { view = value; },
    hold(value) { held = value; },
    reset() {
      view = DEFAULT_CAMERA_VIEW;
      pens = undefined;
      held = false;
      previousFrame = undefined;
    },
  };
}
