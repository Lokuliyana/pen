import assert from 'node:assert/strict';
import test from 'node:test';
import {DEPTH, DT, Match, WIDTH} from '../physics.js';

const pens = ['classic', 'slim', 'heavy', 'grip'];

function useDropSeed(t, seed) {
  t.mock.method(Math, 'random', () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  });
}

test('a vertical release scatters through desk and pen contacts before players can flick', t => {
  useDropSeed(t, 119);
  const match = new Match(3, pens, {scatter: true});
  t.after(() => match.dispose());
  const release = match.state();
  assert.equal(release.phase, 'drop');
  assert.ok(release.pens.every(({p, q}) => p.y > 2 &&
    Math.hypot(p.x, p.z) < .45 && 2 * (q.x * q.y + q.z * q.w) < -.95));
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

test('consecutive rounds spread the pens on the desk in different layouts', t => {
  useDropSeed(t, 119);
  const match = new Match(3, pens, {scatter: true});
  t.after(() => match.dispose());

  function distancesAfterDrop() {
    for (let frame = 0; frame < 3 / DT && match.phase === 'drop'; frame++) match.tick();
    assert.equal(match.phase, 'aim');
    const {pens: poses} = match.state();
    assert.ok(poses.every(({p}) => Math.abs(p.x) < WIDTH / 2 && Math.abs(p.z) < DEPTH / 2));
    return poses.flatMap(({p}, index) =>
      poses.slice(index + 1).map(({p: other}) => Math.hypot(p.x - other.x, p.z - other.z)));
  }

  const first = distancesAfterDrop();
  match.restore({...match.checkpoint(), phase: 'round'});
  assert.ok(match.next());
  const second = distancesAfterDrop();
  assert.equal(match.round, 2);
  assert.ok(first.some((distance, index) => Math.abs(distance - second[index]) > .25));
  assert.ok(Math.max(...first, ...second) > 1.9);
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

test('a valid overhanging pen does not reset the opening scatter to fixed slots', t => {
  const match = new Match(3, ['classic', 'slim'], {scatter: true, arena: 'small'});
  t.after(() => match.dispose());
  const places = [{x: .32, z: -1.1}, {x: 2.55, z: .65}];
  const q = {x: 0, y: 0, z: 0, w: 1};
  match.pens.forEach((body, index) => {
    body.setTranslation({...places[index], y: .12}, false);
    body.setRotation(q, false);
  });
  match.landOpeningPens();
  assert.equal(match.phase, 'aim');
  for (const [index, {p}] of match.state().pens.entries()) {
    assert.ok(Math.hypot(p.x - places[index].x, p.z - places[index].z) < .00001);
  }
});

test('landing correction separates an overlapping pair and leaves other pens in place', t => {
  const match = new Match(3, ['classic', 'classic', 'grip'], {scatter: true});
  t.after(() => match.dispose());
  const places = [{x: 0, z: 0}, {x: .02, z: .035}, {x: -2, z: .82}];
  match.pens.forEach((body, index) => {
    body.setTranslation({...places[index], y: .11}, false);
    body.setRotation({x: 0, y: 0, z: 0, w: 1}, false);
  });
  const [first, second] = match.pens;
  match.world.propagateModifiedBodyPositionsToColliders();
  assert.ok(first.collider(0).contactCollider(second.collider(0), 0).distance < -.05);
  match.landOpeningPens();
  match.world.propagateModifiedBodyPositionsToColliders();
  const contact = first.collider(0).contactCollider(second.collider(0), 0);
  assert.ok(!contact || contact.distance > -.009);
  const {x, z} = match.pens[2].translation();
  assert.ok(Math.hypot(x - places[2].x, z - places[2].z) < .00001);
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
