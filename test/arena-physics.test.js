import assert from 'node:assert/strict';
import test from 'node:test';
import {arenas, MAX_PULL, surfaces} from '../public/arena-config.js';
import {DT, Match} from '../physics.js';
import {profiles} from '../public/profiles.js';

const straight = {x: 0, y: 0, z: 0, w: 1};
const types = Object.keys(profiles);

function measure(type, config, shot) {
  const match = new Match(3, [type, 'heavy'], config);
  try {
    const [pen, rival] = match.pens;
    pen.setTranslation({...pen.translation(), x: 0, z: 0}, false);
    rival.setTranslation({...rival.translation(), x: -match.arena.width / 2 + 1, z: 1}, false);
    pen.setRotation(straight, false);
    assert.ok(match.shot(0, shot));
    let previous = pen.translation();
    const initial = pen.linvel();
    const spin = pen.angvel().y;
    let peakSpin = Math.abs(spin);
    let distance = 0;
    let rotation = 0;
    let settledAt = 0;
    for (; settledAt < 8 && match.phase === 'moving'; settledAt += DT) {
      match.tick();
      const p = pen.translation();
      const w = pen.angvel();
      assert.ok([p.x, p.y, p.z, w.x, w.y, w.z].every(Number.isFinite));
      distance += Math.hypot(p.x - previous.x, p.z - previous.z);
      rotation += Math.abs(w.y) * DT;
      peakSpin = Math.max(peakSpin, Math.hypot(w.x, w.y, w.z));
      previous = p;
    }
    assert.notEqual(match.phase, 'moving');
    return {distance, rotation, settledAt, peakSpin, spin, initial, fallen: match.fallen[0]};
  } finally {
    match.dispose();
  }
}

test('each surface delivers a distinct slide and spin response in grip order', () => {
  const shot = {dx: .24, dz: .36, offset: .55};
  const samples = Object.entries(surfaces).sort((a, b) => a[1].friction - b[1].friction)
    .map(([surface]) => measure('classic', {surface, arena: 'large'}, shot));
  for (let i = 1; i < samples.length; i++) {
    assert.ok(samples[i - 1].distance > samples[i].distance);
    assert.ok(samples[i - 1].rotation > samples[i].rotation);
    assert.equal(samples[i].fallen, false);
  }
  assert.ok(samples[0].distance > samples.at(-1).distance * 1.2);
  assert.ok(samples[0].rotation > samples.at(-1).rotation * 1.3);
  assert.ok(samples[0].settledAt > samples.at(-1).settledAt);
});

test('arena collider sizes, safe starts and saved settings agree for every preset', () => {
  for (const [arena, {width, depth}] of Object.entries(arenas)) {
    const original = new Match(3, types, {arena, surface: 'polished'});
    const copy = new Match(3, types);
    try {
      copy.restore(JSON.parse(JSON.stringify(original.checkpoint())));
      assert.deepEqual(copy.state(), original.state());
      assert.ok(Math.abs(copy.desk.shape.halfExtents.x * 2 - width) < .00001);
      assert.ok(Math.abs(copy.desk.shape.halfExtents.z * 2 - depth) < .00001);
      copy.world.propagateModifiedBodyPositionsToColliders();
      for (const [i, pen] of copy.pens.entries()) {
        const {x, z} = pen.translation();
        assert.ok(Math.abs(x) + profiles[types[i]].length / 2 < width / 2);
        assert.ok(Math.abs(z) + profiles[types[i]].radius < depth / 2);
        for (const other of copy.pens.slice(0, i)) {
          assert.equal(pen.collider(0).contactCollider(other.collider(0), .01), null);
        }
      }
      assert.equal(copy.placePen(0, {x: width / 2 + 1, z: 0}), false);
      assert.ok(copy.expireTurn());
      assert.ok(copy.placePen(1, {x: 0, z: 0}));
    } finally {
      original.dispose();
      copy.dispose();
    }
  }
});

test('center, parallel and perpendicular flicks allocate energy according to contact offset', () => {
  for (const [type, {mass, length}] of Object.entries(profiles)) {
    const offset = length / 2;
    const center = measure(type, {arena: 'large'}, {dx: 0, dz: .44, offset: 0});
    const parallel = measure(type, {arena: 'large'}, {dx: .44, dz: 0, offset});
    const tip = measure(type, {arena: 'large'}, {dx: 0, dz: .44, offset});
    const cap = measure(type, {arena: 'large'}, {dx: 0, dz: .44, offset: -offset});
    assert.ok(Math.abs(center.spin) < .001 && Math.abs(parallel.spin) < .001);
    assert.ok(tip.spin < -1 && cap.spin > 1);
    assert.ok(Math.abs(tip.spin + cap.spin) < .001);
    assert.ok(tip.initial.z < center.initial.z * .75);
    // For a perpendicular hit, J times the signed lever yields the angular impulse.
    const penInertia = mass * tip.initial.z * offset / Math.abs(tip.spin);
    const centerEnergy = mass * center.initial.z ** 2 / 2;
    const tipEnergy = (mass * tip.initial.z ** 2 + penInertia * tip.spin ** 2) / 2;
    assert.ok(Math.abs(centerEnergy - tipEnergy) < .0001);
  }
});

test('harder end pulls stay monotonic while center hits keep their full power', () => {
  for (const [type, spec] of Object.entries(profiles)) {
    const match = new Match(3, [type, 'classic'], {surface: 'plastic'});
    try {
      const checkpoint = match.checkpoint();
      const pen = match.pens[0];
      let previous = 0;
      for (const dz of [.55, .75, 1, 1.25, MAX_PULL]) {
        match.restore(checkpoint);
        pen.setRotation(straight, false);
        assert.ok(match.shot(0, {dx: 0, dz, offset: spec.length / 2}));
        const yaw = Math.abs(pen.angvel().y);
        assert.ok(yaw > previous);
        previous = yaw;
      }
      match.restore(checkpoint);
      pen.setRotation(straight, false);
      assert.ok(match.shot(0, {dx: 0, dz: MAX_PULL, offset: 0}));
      const expected = MAX_PULL * .81 * Math.sqrt(spec.mass / .12) / spec.mass;
      assert.ok(Math.abs(pen.linvel().z - expected) < .0001);
    } finally {
      match.dispose();
    }
  }
});

test('representative maximum, medium and low flicks stay bounded across the pen and desk lineup', () => {
  const arenaIds = Object.keys(arenas);
  for (const [index, surface] of Object.keys(surfaces).entries()) {
    for (const [slot, type] of types.entries()) {
      const arena = arenaIds[(index + slot) % arenaIds.length];
      const power = [.08, .55, MAX_PULL][(index + slot) % 3];
      const angle = [0, Math.PI / 4, Math.PI / 2][(2 * index + slot) % 3];
      const offset = profiles[type].length / 2 * [0, -.54, 1, -1][(index + slot) % 4];
      const result = measure(type, {arena, surface}, {dx: Math.cos(angle) * power, dz: Math.sin(angle) * power, offset});
      assert.ok(result.peakSpin < 85.01);
    }
  }
  const strong = measure('slim', {arena: 'narrow', surface: 'plastic'}, {dx: 0, dz: MAX_PULL, offset: .79});
  const controlled = measure('slim', {arena: 'narrow', surface: 'plastic'}, {dx: 0, dz: .32, offset: .79});
  assert.equal(strong.fallen, true);
  assert.equal(controlled.fallen, false);
});

test('shot timeout does not advance a moving turn, and extreme spin is capped', t => {
  const match = new Match();
  t.after(() => match.dispose());
  assert.ok(match.shot(0, {dx: .06, dz: 0, offset: 0}));
  match.elapsed = 5;
  const pen = match.pens[0];
  pen.setAngvel({x: 0, y: 120, z: 0}, true);
  pen.setLinvel({x: 3, y: 0, z: 0}, true);
  match.tick();
  assert.ok(Math.abs(pen.angvel().y) <= 85);
  assert.equal(match.phase, 'moving');
  assert.equal(match.turn, 0);
  for (let tick = 0; tick < 6 / DT && match.phase === 'moving'; tick++) match.tick();
  assert.notEqual(match.phase, 'moving');
});

test('a barely moving pen that reaches the floor still scores exactly once', t => {
  const match = new Match(3, ['classic', 'slim'], {arena: 'narrow', surface: 'plastic'});
  t.after(() => match.dispose());
  assert.ok(match.shot(0, {dx: .04, dz: 0, offset: 0}));
  const pen = match.pens[0];
  match.releaseAtEdge(pen, 0);
  pen.setRotation(straight, true);
  pen.setTranslation({x: 4.3, y: -2.89, z: 0}, true);
  pen.setLinvel({x: 0, y: -.02, z: 0}, true);
  const sounds = [];
  for (let tick = 0; tick < 4 / DT; tick++) sounds.push(...(match.tick() ?? []));
  assert.equal(match.phase, 'round');
  assert.deepEqual(match.score, [0, 1]);
  assert.equal(sounds.filter(cue => cue.kind === 'fall').length, 1);
});

test('a double fall resolves once without a point', t => {
  const match = new Match(3, ['classic', 'slim'], {arena: 'narrow', surface: 'plastic'});
  t.after(() => match.dispose());
  assert.ok(match.shot(0, {dx: .06, dz: 0, offset: 0}));
  for (const [index, pen] of match.pens.entries()) {
    pen.setTranslation({...pen.translation(), z: (index ? 1 : -1) * (match.arena.depth / 2 + .03)}, true);
    pen.setLinvel({x: 0, y: 0, z: index ? 2 : -2}, true);
  }
  for (let tick = 0; tick < 4 / DT; tick++) match.tick();
  assert.equal(match.phase, 'round');
  assert.deepEqual(match.fallen, [true, true]);
  assert.deepEqual(match.score, [0, 0]);
  assert.match(match.result, /draw/);
});
