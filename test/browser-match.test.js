import assert from 'node:assert/strict';
import test from 'node:test';
import {createBrowserMatch, previewFlick} from '../public/browser-match.js';
import {Match} from '../physics.js';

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
