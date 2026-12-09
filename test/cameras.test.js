import assert from 'node:assert/strict';
import test from 'node:test';
import {PerspectiveCamera, Vector3} from 'three';
import {createCameraRig, phonePortraitQuery} from '../public/cameras.js';

function setup(t, mobile = false) {
  t.mock.method(globalThis, 'matchMedia', query => ({
    matches: query === phonePortraitQuery ? mobile : true,
  }));
  const camera = new PerspectiveCamera(38, mobile ? .62 : 16 / 9, .05, 90);
  const wall = {visible: false};
  return {camera, wall, rig: createCameraRig(camera, wall)};
}

// Node has no media queries. The rig reads these when it is created or when a viewport changes.
globalThis.matchMedia ??= () => ({matches: false});

const match = {
  ready: true,
  phase: 'aim',
  pens: [{p: {x: -1.45, y: .075, z: 0}}, {p: {x: 1.45, y: .075, z: 0}}],
};

test('Player POV starts by default, follows the active side, and holds still through a pull', t => {
  const {camera, rig} = setup(t);
  rig.track(match, 0);
  rig.frame(0);
  assert.ok(camera.position.x < match.pens[0].p.x, 'starts behind Player 1');

  rig.hold(true);
  const held = camera.position.clone();
  rig.track(match, 1);
  rig.frame(16);
  assert.deepEqual(camera.position.toArray(), held.toArray());

  rig.hold(false);
  rig.frame(32);
  assert.ok(camera.position.x > match.pens[1].p.x, 'switches behind Player 2');

  rig.select('wide');
  rig.frame(48);
  rig.reset();
  rig.track(match, 0);
  rig.frame(64);
  assert.ok(camera.position.x < match.pens[0].p.x, 'resets to Player POV in the next match');
});

test('phone views keep both pens visible and Wide opens up the classroom', t => {
  const {camera, wall, rig} = setup(t, true);
  rig.track(match, 0);
  const views = ['table', 'top', 'pov', 'close', 'wide'];
  const heights = new Map();
  for (const [index, view] of views.entries()) {
    rig.select(view);
    rig.frame(index * 16);
    heights.set(view, camera.position.y);
    for (const {p} of match.pens) {
      const projected = new Vector3().copy(p).project(camera);
      assert.ok(Math.abs(projected.x) < 1 && Math.abs(projected.y) < 1, view + ' keeps both pens in frame');
    }
  }
  assert.ok(heights.get('wide') > heights.get('close'));
  assert.equal(wall.visible, true);
});
