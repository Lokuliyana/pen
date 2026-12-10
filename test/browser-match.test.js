import assert from 'node:assert/strict';
import test from 'node:test';
import {createBrowserMatch, previewFlick} from '../public/browser-match.js';
import {Match} from '../physics.js';
import {ROUND_RESULT_MS} from '../public/arena-config.js';

const shot = {dx: 1, dz: 0, offset: 0};

function withFrames(t) {
  const frames = new Map();
  let id = 0;
  t.mock.method(globalThis, 'requestAnimationFrame', callback => {
    frames.set(++id, callback);
    return id;
  });
  t.mock.method(globalThis, 'cancelAnimationFrame', id => frames.delete(id));
  return frames;
}

globalThis.requestAnimationFrame ??= () => {};
globalThis.cancelAnimationFrame ??= () => {};

test('a local flick moves the pen before the next animation frame', t => {
  const frames = withFrames(t);
  const states = [];
  const local = createBrowserMatch({pen: 'classic', otherPen: 'slim'}, state => states.push(state), () => {});
  t.after(() => local.dispose());

  local.start();
  assert.equal(frames.size, 0);
  local.shot(shot);
  assert.equal(states.at(-1).phase, 'moving');
  assert.ok(states.at(-1).pens[0].p.x > states[0].pens[0].p.x);
  assert.equal(frames.size, 1);
});

test('an online shot preview advances the pen without changing the authoritative state', t => {
  const frames = withFrames(t);
  const match = new Match();
  t.after(() => match.dispose());
  const state = match.state();
  const snapshots = [];
  const stop = previewFlick(state, shot, next => snapshots.push(next));

  assert.equal(state.phase, 'aim');
  assert.equal(snapshots[0].phase, 'moving');
  assert.ok(snapshots[0].pens[0].p.x > state.pens[0].p.x);
  stop();
  assert.equal(frames.size, 0);
});

test('a local pen swap takes effect when the next round starts automatically', t => {
  const frames = withFrames(t);
  t.mock.timers.enable({apis: ['setTimeout']});
  const states = [];
  const local = createBrowserMatch({target: 3, pen: 'classic', otherPen: 'slim'}, state => states.push(state), () => {});
  t.after(() => local.dispose());

  local.start();
  local.shot({dx: 0, dz: 1.5, offset: 0});
  let now = performance.now();
  for (let step = 0; step < 300 && frames.size; step++) {
    const [id, draw] = frames.entries().next().value;
    frames.delete(id);
    draw(now += 1000 / 60);
  }

  assert.equal(states.at(-1).phase, 'round');
  assert.deepEqual(states.at(-1).score, [0, 1]);
  local.selectPen(1, 'heavy');
  assert.deepEqual(states.at(-1).types, ['classic', 'slim']);
  t.mock.timers.tick(ROUND_RESULT_MS - 1);
  assert.equal(states.at(-1).round, 1);
  t.mock.timers.tick(1);
  assert.equal(states.at(-1).round, 2);
  assert.deepEqual(states.at(-1).score, [0, 1]);
  assert.deepEqual(states.at(-1).types, ['classic', 'heavy']);
});
