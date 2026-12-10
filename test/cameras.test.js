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
  turn: 0,
  pens: [{p: {x: -1.45, y: .075, z: 0}}, {p: {x: 1.45, y: .075, z: 0}}],
};

test('same-device Player POV switches behind the active pen and holds still through a pull', t => {
  const {camera, rig} = setup(t);
  rig.select('pov');
  rig.track(match);
  rig.frame(0);
  assert.ok(camera.position.x < match.pens[0].p.x, 'starts behind Player 1');

  rig.hold(true);
  const held = camera.position.clone();
  rig.track({...match, turn: 1});
  rig.frame(16);
  assert.deepEqual(camera.position.toArray(), held.toArray());

  rig.hold(false);
  rig.frame(32);
  assert.ok(camera.position.x > match.pens[1].p.x, 'switches behind Player 2');

  rig.select('wide');
  rig.frame(48);
  rig.reset();
  assert.equal(DEFAULT_CAMERA_VIEW, 'pov');
  rig.track(match);
  rig.frame(64);
  assert.ok(camera.position.x < -1.45, 'returns to Player POV behind Player 1');
});

test('each player keeps their own POV when the other player takes a turn', t => {
  const {camera, rig} = setup(t, true);
  camera.aspect = .48;
  for (const seat of [0, 1]) {
    rig.reset();
    rig.track(match, seat);
    rig.frame(0);
    const before = camera.position.clone();
    rig.track({...match, turn: 1}, seat);
    rig.frame(16);
    assert.ok(camera.position.distanceTo(before) < .00001);
    assert.ok(seat === 0 ? before.x < -1.45 : before.x > 1.45);
  }
});

test('Follow turn sweeps behind the active pen with both pens visible in portrait', t => {
  const {camera} = setup(t, true);
  t.mock.method(globalThis, 'matchMedia', query => ({matches: query === phonePortraitQuery}));
  camera.aspect = .46;
  const smooth = createCameraRig(camera, {visible: false});
  const pens = [{p: {x: -2.85, y: .08, z: 1.7}}, {p: {x: 2.85, y: .08, z: -1.7}}];
  smooth.select('follow');
  smooth.track({...match, pens}, 0);
  smooth.frame(0);
  const first = camera.position.clone();
  smooth.track({...match, pens, turn: 1}, 0);
  smooth.frame(16);
  assert.ok(camera.position.distanceTo(first) > .1);
  assert.ok(camera.position.x < pens[1].p.x);
  for (let now = 32; now <= 720; now += 16) {
    smooth.frame(now);
    for (const {p} of pens) {
      const ndc = new Vector3().copy(p).project(camera);
      assert.ok(Math.abs(ndc.x) < 1 && Math.abs(ndc.y) < 1, `Both pens fit at ${now}ms`);
    }
  }
  assert.ok(camera.position.x > pens[1].p.x);
});

test('phone views keep both pens visible and Wide opens up the classroom', t => {
  const {camera, wall, rig} = setup(t, true);
  rig.track(match);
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
      rig.track({...match, turn: 1, config: {arena}});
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

test('Player POV reframes the settled positions and holds its view while pens are moving', t => {
  const {camera, rig} = setup(t, true);
  rig.track({...match, phase: 'drop'});
  rig.frame(0);
  const initial = camera.getWorldDirection(new Vector3());
  assert.ok(initial.x > .7 && Math.abs(initial.y) < .67);
  const poses = [{p: {x: 2.8, y: .08, z: -1.9}}, {p: {x: -2.7, y: .08, z: 1.95}}];
  rig.track({...match, phase: 'moving', pens: poses});
  rig.frame(16);
  assert.ok(camera.getWorldDirection(new Vector3()).distanceTo(initial) < .00001);
  rig.track({...match, pens: poses});
  rig.frame(32);
  assert.ok(camera.position.x > poses[0].p.x && camera.position.z < poses[0].p.z);
  const direction = camera.getWorldDirection(new Vector3());
  assert.ok(direction.x < -.5 && direction.z > .3);
  for (const {p} of poses) {
    const projected = new Vector3().copy(p).project(camera);
    assert.ok(Math.abs(projected.x) < .9 && Math.abs(projected.y) < .9);
  }
  const cameraPosition = camera.position.clone();
  rig.track({...match, phase: 'drop'});
  rig.frame(48);
  assert.ok(camera.position.distanceTo(cameraPosition) < .00001);
});

test('Player POV keeps the active pen and the survivors visible in a four-seat game', t => {
  const {camera, rig} = setup(t, true);
  const pens = [{p: {x: -1.0, y: .08, z: 1.7}}, {p: {x: 2.5, y: .08, z: 1.1}},
    {p: {x: -1.2, y: .08, z: -1.6}}, {p: {x: 100, y: -4, z: -100}}];
  rig.track({...match, turn: 2, pens, fallen: [false, false, false, true]});
  rig.frame(0);
  assert.ok(camera.position.z < pens[2].p.z, 'frames the play from behind Player 3');
  assert.ok(camera.position.z >= -6.55 - .001, 'stays in front of the back wall');
  for (const {p} of pens.slice(0, 3)) {
    const projected = new Vector3().copy(p).project(camera);
    assert.ok(Math.abs(projected.x) < 1 && Math.abs(projected.y) < 1);
  }
});
