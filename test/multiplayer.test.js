import assert from 'node:assert/strict';
import test from 'node:test';
import {DT, Match} from '../physics.js';

const pens = ['classic', 'slim', 'heavy', 'grip'];

test('four pens descend to separated positions and stay locked until the drop finishes', t => {
  const match = new Match(3, pens, {scatter: true});
  t.after(() => match.dispose());
  const release = match.state();
  assert.equal(release.phase, 'drop');
  assert.ok(release.pens.every(pen => pen.p.y > 1));
  assert.equal(match.shot(0, {dx: .4, dz: 0, offset: 0}), false);
  for (let frame = 0; frame < 1 / DT; frame++) match.tick();
  const landed = match.state();
  assert.equal(landed.phase, 'aim');
  assert.ok(landed.pens.every(pen => pen.p.y < .2));
  for (const [index, pen] of landed.pens.entries()) {
    for (const other of landed.pens.slice(index + 1)) {
      assert.ok(Math.hypot(pen.p.x - other.p.x, pen.p.z - other.p.z) > 1.4);
    }
  }
});

test('restoring a checkpoint keeps eliminated pens out and skips their turn', t => {
  const before = new Match(3, pens);
  t.after(() => before.dispose());
  const checkpoint = before.checkpoint();
  checkpoint.fallen[1] = true;
  checkpoint.pens[1].p.y = -3;
  checkpoint.score[3] = 2;
  const restored = new Match(3, pens);
  t.after(() => restored.dispose());
  restored.restore(checkpoint);
  assert.ok(restored.shot(0, {dx: .05, dz: 0, offset: 0}));
  for (let frame = 0; frame < 2 / DT && restored.phase === 'moving'; frame++) restored.tick();
  const result = restored.state();
  assert.equal(result.phase, 'aim');
  assert.equal(result.turn, 2);
  assert.deepEqual(result.fallen, [false, true, false, false]);
  assert.deepEqual(result.score, [0, 0, 0, 2]);
});

test('the shooter scores per rival knocked off and all pens return', t => {
  const match = new Match(5, pens, {scatter: true});
  t.after(() => match.dispose());
  for (let step = 0; step < 1 / DT; step++) match.tick();
  assert.ok(match.shot(0, {dx: .05, dz: 0, offset: 0}));
  match.pens[0].setTranslation({x: -6, y: -1, z: 4}, true);
  match.pens[1].setTranslation({x: 6, y: -1, z: 4}, true);
  match.pens[3].setTranslation({x: 8, y: -1, z: 4}, true);
  for (let step = 0; step < 3 / DT && match.phase === 'moving'; step++) match.tick();
  assert.equal(match.phase, 'round');
  assert.deepEqual(match.state().score, [2, 0, 0, 0]);
  assert.ok(match.next());
  assert.equal(match.phase, 'drop');
  assert.deepEqual(match.state().fallen, [false, false, false, false]);
});
