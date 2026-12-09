import assert from 'node:assert/strict';
import test from 'node:test';
import {DT, Match} from '../physics.js';

const pens = ['classic', 'slim', 'heavy', 'grip'];

test('a vertical release scatters through desk and pen contacts before players can flick', t => {
  t.mock.method(Math, 'random', () => .82);
  const match = new Match(3, pens, {scatter: true});
  t.after(() => match.dispose());
  const release = match.state();
  assert.equal(release.phase, 'drop');
  assert.ok(release.pens.every(({p, q}) => p.y > 2 &&
    Math.hypot(p.x, p.z) < .25 && 2 * (q.x * q.y + q.z * q.w) < -.97));
  assert.equal(match.shot(0, {dx: .4, dz: 0, offset: 0}), false);
  for (let frame = 0; frame < .4 / DT; frame++) match.tick();
  assert.ok(match.state().pens.every(({p}, index) => {
    const start = release.pens[index].p;
    return p.y < start.y - .60 && Math.hypot(p.x - start.x, p.z - start.z) < .03;
  }));

  let deskContact = false;
  let penContact = false;
  let impact = false;
  for (let frame = 0; frame < 3 / DT && match.phase === 'drop'; frame++) {
    const sounds = match.tick();
    impact ||= Boolean(sounds?.some(cue => cue.kind === 'hit'));
    // Check the actual collision manifolds, not the visual positions alone.
    for (const [index, pen] of match.pens.entries()) {
      const hull = pen.collider(1);
      match.world.contactPair(match.desk, hull, contact => { deskContact ||= contact.numSolverContacts() > 0; });
      for (const other of match.pens.slice(0, index)) {
        match.world.contactPair(hull, other.collider(1), contact => { penContact ||= contact.numSolverContacts() > 0; });
      }
    }
  }
  assert.ok(deskContact && penContact && impact);
  const landed = match.state();
  assert.equal(landed.phase, 'aim');
  assert.ok(landed.pens.every(pen => pen.p.y < .2));
  for (const [index, pen] of landed.pens.entries()) {
    for (const other of landed.pens.slice(index + 1)) {
      assert.ok(Math.hypot(pen.p.x - other.p.x, pen.p.z - other.p.z) > .7);
    }
  }
});

test('a restored room replays the release and uses the saved physical landing', t => {
  const original = new Match(3, pens, {scatter: true});
  const opening = original.checkpoint();
  for (let frame = 0; frame < 3 / DT && original.phase === 'drop'; frame++) original.tick();
  assert.equal(original.phase, 'aim');
  const saved = JSON.parse(JSON.stringify({...opening, landing: original.state().pens}));
  const restored = new Match(3, pens, {scatter: true});
  t.after(() => { original.dispose(); restored.dispose(); });
  restored.restore(saved);
  assert.equal(restored.phase, 'drop');
  for (let frame = 0; frame < 3 / DT && restored.phase === 'drop'; frame++) restored.tick();
  assert.deepEqual(restored.state(), original.state());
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
