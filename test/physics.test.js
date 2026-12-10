import test from 'node:test';import assert from 'node:assert/strict';import {Match} from '../physics.js';
import R from '@dimforge/rapier3d-compat/rapier.es.js';
import {FLOOR_Y, DESK_WIDTH} from '../public/arena-config.js';
import {penHulls} from '../pen-hulls.js';
test('turn validation and shot lifecycle',()=>{let m=new Match(3);try{assert.equal(m.shot(1,{dx:1,dz:0,offset:0}),false);assert.equal(m.shot(0,{dx:NaN,dz:0,offset:0}),false);assert.equal(m.shot(0,{dx:.1,dz:0,offset:0}),true);assert.equal(m.shot(0,{dx:1,dz:0,offset:0}),false);for(let i=0;i<1900;i++)m.tick();assert.equal(m.phase,'aim');assert.equal(m.turn,1);}finally{m.dispose()}});
test('fall awards opponent point',()=>{let m=new Match(3);try{m.phase='moving';m.pens[0].setTranslation({x:5,y:-1,z:0},true);for(let i=0;i<1900;i++)m.tick();assert.equal(m.score[1],1);assert.equal(m.phase,'round');assert.equal(m.next(),true);assert.equal(m.round,2);}finally{m.dispose()}});
test('different pens have different masses and respond differently to equal impulse',()=>{let a=new Match(3,['heavy','slim']),b=new Match(3,['slim','heavy']);try{assert.ok(a.pens[0].mass()>b.pens[0].mass());a.shot(0,{dx:.2,dz:0,offset:0});b.shot(0,{dx:.2,dz:0,offset:0});assert.ok(b.pens[0].linvel().x>a.pens[0].linvel().x);}finally{a.dispose();b.dispose()}});

test('a pen falling off the desk scores promptly when its rival stays put', () => {
  const match = new Match(3, ['classic', 'slim']);
  try {
    assert.equal(match.shot(0, {dx: 0, dz: 1.5, offset: 0}), true);
    for (let tick = 0; tick < 240 && match.phase === 'moving'; tick++) match.tick();
    assert.equal(match.phase, 'round');
    assert.deepEqual(match.score, [0, 1]);
  } finally {
    match.dispose();
  }
});

test('a clean flick pushes a lighter pen off the desk without hopping over it', () => {
  const match = new Match(3, ['classic', 'slim']);
  try {
    const acrossDesk = {x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2};
    for (const [index, pen] of match.pens.entries()) {
      pen.setTranslation({...pen.translation(), x: index ? 2 : -.5, z: 0}, false);
      pen.setRotation(acrossDesk, false);
    }
    const startingHeights = match.pens.map(pen => pen.translation().y);
    const soundEvents = [];
    assert.equal(match.shot(0, {dx: 1.5, dz: 0, offset: 0}), true);
    for (let tick = 0; tick < 360 && match.phase === 'moving'; tick++) {
      soundEvents.push(...match.tick());
      match.pens.forEach((pen, index) => {
        const {x, z} = pen.rotation();
        const height = pen.translation().y;
        assert.ok(height <= startingHeights[index] + .001);
        if (height >= startingHeights[index]) assert.ok(Math.abs(x) + Math.abs(z) < .001);
      });
    }
    assert.equal(match.phase, 'round');
    assert.deepEqual(match.score, [1, 0]);
    assert.equal(soundEvents[0]?.kind, 'hit');
    assert.ok(soundEvents[0].strength > 0 && soundEvents[0].strength <= 1);
    assert.equal(soundEvents.at(-1)?.kind, 'fall');
    assert.equal(soundEvents.filter(event => event.kind === 'fall').length, 1);
  } finally {
    match.dispose();
  }
});

test('a flick that passes with a visible gap leaves the other pen still', t => {
  const match = new Match(3, ['classic', 'slim']);
  t.after(() => match.dispose());
  const straight = {x: 0, y: 0, z: 0, w: 1};
  const [shooter, rival] = match.pens;
  shooter.setTranslation({...shooter.translation(), x: -2, z: 0}, false);
  rival.setTranslation({...rival.translation(), x: 0, z: .21}, false);
  shooter.setRotation(straight, false);
  rival.setRotation(straight, false);
  const original = rival.translation();
  assert.ok(match.shot(0, {dx: 1.3, dz: 0, offset: 0}));
  let passed = false;
  for (let tick = 0; tick < 360 && match.phase === 'moving'; tick++) {
    match.tick();
    passed ||= shooter.translation().x > original.x;
    assert.deepEqual(rival.translation(), original);
  }
  assert.ok(passed);
});

test('the heavy pen holds its ground under the same flick that knocks slim off', () => {
  const match = new Match(3, ['classic', 'heavy']);
  try {
    const rivalStart = match.pens[1].translation().x;
    assert.equal(match.shot(0, {dx: 1.5, dz: 0, offset: 0}), true);
    for (let tick = 0; tick < 360 && match.phase === 'moving'; tick++) match.tick();
    assert.equal(match.phase, 'aim');
    assert.ok(match.pens[1].translation().x > rivalStart + .3);
    assert.deepEqual(match.score, [0, 0]);
  } finally {
    match.dispose();
  }
});

test('each pen pivots on the desk edge without its model clipping through', () => {
  for (const [type, {vertices}] of Object.entries(penHulls)) {
    const match = new Match(3, [type, 'slim']);
    try {
      const pen = match.pens[0];
      const modelHull = new R.ConvexPolyhedron(vertices);
      pen.setTranslation({...pen.translation(), x: DESK_WIDTH / 2 - .18}, true);
      pen.setRotation({x: 0, y: 0, z: 0, w: 1}, true);
      match.shot(0, {dx: .22, dz: 0, offset: 0});

      let pivoted = false;
      let floorImpact = false;
      for (let tick = 0; tick < 360 && match.phase === 'moving'; tick++) {
        const sounds = match.tick();
        if (!match.offDesk[0]) continue;
        const pose = match.state().pens[0];
        const desk = match.desk;
        const contact = desk.shape.contactShape(desk.translation(), desk.rotation(), modelHull, pose.p, pose.q, .027);
        if (contact) {
          assert.ok(contact.distance >= -.001, type + ' penetrated the desktop');
          pivoted ||= Math.abs(pose.q.z) > .05;
        }
        if (sounds.some(cue => cue.kind === 'fall')) {
          assert.ok(pose.p.y < FLOOR_Y + .8);
          floorImpact = true;
        }
      }
      assert.ok(pivoted, type + ' skipped the desk edge');
      assert.ok(floorImpact);
      assert.deepEqual(match.score, [0, 1]);
    } finally {
      match.dispose();
    }
  }
});

test('a pen can land on a neighboring desk and still score a knockout', () => {
  const match = new Match(3, ['classic', 'slim']);
  try {
    const pen = match.pens[0];
    const modelHull = new R.ConvexPolyhedron(penHulls.classic.vertices);
    const tabletop = [...match.nearbyFurniture.values()].find(collider => {
      const {x, y, z} = collider.translation();
      return x > 5.4 && z > .8 && y > -.55;
    });
    pen.setTranslation({...pen.translation(), x: 3.43, z: .90}, true);
    pen.setRotation({x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2}, true);
    assert.equal(match.shot(0, {dx: .52, dz: 0, offset: 0}), true);

    const sounds = [];
    for (let tick = 0; tick < 360 && match.phase === 'moving'; tick++) {
      sounds.push(...match.tick().map(cue => cue.kind));
      const {p, q} = match.state().pens[0];
      const contact = tabletop.shape.contactShape(tabletop.translation(), tabletop.rotation(), modelHull, p, q, .02);
      if (contact) assert.ok(contact.distance >= -.001);
    }
    assert.equal(match.phase, 'round');
    assert.deepEqual(match.score, [0, 1]);
    assert.ok(pen.translation().y > -.40);
    assert.deepEqual(sounds, ['hit']);
  } finally {
    match.dispose();
  }
});
