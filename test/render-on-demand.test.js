import assert from 'node:assert/strict';
import test from 'node:test';
import {renderOnDemand} from '../public/render-on-demand.js';

globalThis.requestAnimationFrame ??= () => {};

test('render requests coalesce, sleep when idle, and skip hidden scenes', t => {
  const frames = [];
  const drawn = [];
  let visible = true;
  let animated = true;
  t.mock.method(globalThis, 'requestAnimationFrame', callback => frames.push(callback));
  const paint = renderOnDemand(now => {
    drawn.push(now);
    return animated;
  }, () => visible);

  paint();
  paint();
  assert.equal(frames.length, 1);
  frames.shift()(100);
  assert.equal(frames.length, 1);
  animated = false;
  frames.shift()(116);
  assert.deepEqual(drawn, [100, 116]);
  assert.equal(frames.length, 0);

  visible = false;
  paint();
  frames.shift()(132);
  assert.deepEqual(drawn, [100, 116]);
  visible = true;
  paint();
  frames.shift()(148);
  assert.deepEqual(drawn, [100, 116, 148]);
  assert.equal(frames.length, 0);
});
