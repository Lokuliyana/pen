import assert from 'node:assert/strict';
import test from 'node:test';
import {aimGuideEnd} from '../public/aim-guide.js';
import {DESK_WIDTH} from '../public/arena-config.js';

function pose(x, z, angle = 0) {
  return {p: {x, z}, q: {y: Math.sin(angle / 2), w: Math.cos(angle / 2)}};
}

test('the aim guide stops at the first pen across the sight line', () => {
  const state = {pens: [pose(-2, 0), pose(1, 0), pose(0, .2, Math.PI / 2)], types: ['classic', 'heavy', 'slim']};
  const hit = aimGuideEnd(state, 0, 1, 0);
  assert.equal(hit.contact, true);
  assert.ok(hit.distance < 2 && hit.distance > 1.8);
});

test('a sight line with no target runs to the desk edge', () => {
  const state = {
    pens: [pose(-2, 0), pose(0, .24), pose(0, 0)],
    types: ['classic', 'slim', 'heavy'],
    fallen: [false, false, true],
  };
  assert.deepEqual(aimGuideEnd(state, 0, 1, 0), {distance: DESK_WIDTH / 2 + 2 - .06, contact: false});
});

test('aiming from a grab point traces that line instead of the center of the pen', () => {
  const state = {pens: [pose(-2, 0), pose(0, 0)], types: ['classic', 'slim']};
  assert.equal(aimGuideEnd(state, 0, 1, 0).contact, true);
  assert.deepEqual(aimGuideEnd(state, 0, 1, 0, {x: -1.5, z: .24}), {
    distance: DESK_WIDTH / 2 + 1.5 - .06, contact: false,
  });
});
