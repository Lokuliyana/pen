import assert from 'node:assert/strict';
import test from 'node:test';
import {renderFrames} from '../public/render-frames.js';

globalThis.requestAnimationFrame ??= () => {};

test('rendering coalesces changes, respects the frame cap, and sleeps when idle', t => {
  let scheduled;
  let drawing = true;
  let visible = true;
  const renders = [];
  t.mock.method(globalThis, 'requestAnimationFrame', callback => {
    assert.equal(scheduled, undefined);
    scheduled = callback;
    return 1;
  });
  const paint = renderFrames(now => {
    renders.push(now);
    return drawing;
  }, {maxHz: 30, visible: () => visible});

  function frame(now) {
    const callback = scheduled;
    scheduled = undefined;
    callback(now);
  }

  paint();
  paint();
  frame(0);
  frame(17);
  drawing = false;
  frame(34);
  assert.deepEqual(renders, [0, 34]);
  assert.equal(scheduled, undefined);

  visible = false;
  paint();
  frame(70);
  assert.deepEqual(renders, [0, 34]);
  assert.equal(scheduled, undefined);
});
