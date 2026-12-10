import assert from 'node:assert/strict';
import test from 'node:test';
import {PerspectiveCamera, Vector3} from 'three';
import {createCameraRig, DEFAULT_CAMERA_VIEW, phonePortraitQuery} from '../public/cameras.js';
import {arenas} from '../public/arena-config.js';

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

test('Player POV follows the selected seat and holds still through a pull', t => {
  const {camera, rig} = setup(t);
  rig.select('pov');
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
  assert.equal(DEFAULT_CAMERA_VIEW, 'pov');
  rig.track(match, 0);
  rig.frame(64);
  assert.ok(camera.position.x < -1.45, 'returns to Player POV behind Player 1');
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

test('the wider views frame the whole playable surface across arena and viewport sizes', t => {
  const {camera, rig} = setup(t);
  for (const aspect of [.42, .65, .9, 1, 1.77, 2.4]) {
    camera.aspect = aspect;
    camera.updateProjectionMatrix();
    for (const [arena, {width, depth}] of Object.entries(arenas)) {
      rig.track({...match, config: {arena}}, 1);
      for (const view of ['table', 'top', 'close', 'wide']) {
        rig.select(view);
        rig.frame(80);
        for (const x of [-width / 2, width / 2]) {
          for (const z of [-depth / 2, depth / 2]) {
            const p = new Vector3(x, 0, z).project(camera);
            assert.ok(Math.max(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z)) < 1, [aspect, arena, view].join(' / '));
          }
        }
      }
    }
  }
});

test('Player POV stays low and keeps its angle as pens land and change sides', t => {
  const {camera, rig} = setup(t, true);
  rig.track({...match, phase: 'drop'}, 0);
  rig.frame(0);
  const initial = camera.getWorldDirection(new Vector3());
  assert.ok(initial.x > .7 && Math.abs(initial.y) < .67);
  const poses = [{p: {x: 2.8, y: .08, z: -1.9}}, {p: {x: -2.7, y: .08, z: 1.95}}];
  rig.track({...match, pens: poses}, 0);
  rig.frame(16);
  assert.ok(camera.getWorldDirection(new Vector3()).distanceTo(initial) < .00001);
  for (const {p} of poses) {
    const projected = new Vector3().copy(p).project(camera);
    assert.ok(Math.abs(projected.x) < .9 && Math.abs(projected.y) < .9);
  }
  const cameraPosition = camera.position.clone();
  rig.track({...match, phase: 'drop'}, 0);
  rig.frame(32);
  assert.ok(camera.position.distanceTo(cameraPosition) < .00001);
});
