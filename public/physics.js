import {profiles, validPen} from './profiles.js';
import {DESK_WIDTH, DESK_DEPTH, FLOOR_Y, MIN_PULL, MAX_PULL} from './arena-config.js';
import {deskParts, nearbyDesks, playingDesk} from './classroom-desks.js';
import {HULL_PADDING, penHulls} from './pen-hulls.js';
import R from '@dimforge/rapier3d-compat/rapier.es.js';

await R.init();

export const DT = 1 / 120;
export const WIDTH = DESK_WIDTH;
export const DEPTH = DESK_DEPTH;
export const LENGTH = 1.35;

const STOP = {x: 0, y: 0, z: 0};
const NO_ROTATION = {x: 0, y: 0, z: 0, w: 1};
const TABLE_HEIGHT = .11;
const QUIET_SECONDS = .28;
const MAX_SHOT_SECONDS = 4.5;
const HIT_FORCE_THRESHOLD = 8;
const MAX_DROP_SECONDS = 2.8;
// On-desk pens use forgiving horizontal contacts. Falling hulls interact with furniture instead.
const TABLETOP_PEN = 0x00010001;
const FALLING_PEN = 0x00020004;
const DROP_PEN = 0x0008000c;
const FURNITURE = 0x0004000a;

function isSettled(body) {
  if (body.isSleeping()) return true;
  const velocity = body.linvel();
  return Math.hypot(velocity.x, velocity.z) < .15 &&
    Math.abs(body.angvel().y) < .22;
}

function distanceToDeskEdge({x, z}, dx, dz) {
  return Math.min(
    dx ? (Math.sign(dx) * WIDTH / 2 - x) / dx : Infinity,
    dz ? (Math.sign(dz) * DEPTH / 2 - z) / dz : Infinity
  );
}

function penInertia({length, mass, radius}) {
  // Keep the original weight and spin as the collision surface changes.
  const r = .11 + radius * .3;
  const shaft = length - 2 * r;
  const shaftMass = mass * shaft / (shaft + 4 * r / 3);
  const tipsMass = mass - shaftMass;
  const radial = r * r;
  const along = shaftMass * radial / 2 + tipsMass * .4 * radial;
  const across = shaftMass * (shaft * shaft / 12 + radial / 4) +
    tipsMass * (.4 * radial + shaft * shaft / 4 + 3 * shaft * r / 8);
  return {x: along, y: across, z: across};
}

function addDesk(world, layout) {
  const {top, apron, legs, legHeight, legBaseRadius} = deskParts(layout);
  const desk = [top, apron].map(({size, position}) => world.createCollider(
    R.ColliderDesc.cuboid(...size.map(length => length / 2))
      .setTranslation(...position).setFriction(.43).setCollisionGroups(FURNITURE)
  ));
  for (const position of legs) {
    const leg = R.ColliderDesc.cylinder(legHeight / 2, legBaseRadius)
      .setTranslation(...position).setFriction(.34).setCollisionGroups(FURNITURE);
    desk.push(world.createCollider(leg));
  }
  return desk;
}

function startingPens(count) {
  if (count === 2) {
    return [{x: -1.45, z: 0, angle: -.28}, {x: 1.45, z: 0, angle: .58}];
  }
  const slots = count === 3 ?
    [[-1.6, -.85], [1.6, -.85], [0, .94]] : [[-1.61, -.92], [1.61, -.92], [-1.61, .92], [1.61, .92]];
  const shift = Math.floor(Math.random() * count);
  return slots.map((_, index) => {
    const [x, z] = slots[(index + shift) % count];
    return {x: x + (Math.random() - .5) * .52, z: z + (Math.random() - .5) * .42, angle: Math.random() * Math.PI * 2};
  });
}

function dropRelease(types) {
  const heading = Math.random() * 2 * Math.PI;
  const centerX = (Math.random() - .5) * .40;
  const centerZ = (Math.random() - .5) * .24;
  return types.map((type, index) => {
    // Uneven spacing, lean, and release heights vary the order and angle of impacts.
    const angle = heading + index * 2 * Math.PI / types.length + (Math.random() - .5) * .75;
    const x = Math.cos(angle);
    const z = Math.sin(angle);
    const spec = profiles[type];
    const halfLength = spec.length / 2;
    const tilt = .15 + .15 * Math.random();
    const lean = angle + (Math.random() - .5) * 1.18;
    const height = 1.96 + (Math.random() - .5) * .25;
    const radius = halfLength * tilt + .02 + spec.radius * .35;
    // Rotate the long axis toward the desk, with the upper ends leaning away from the bundle.
    const axisX = -Math.cos(lean) * tilt;
    const scale = 1 / Math.sqrt(2 * (1 + axisX));
    return {
      p: {x: centerX + x * radius, y: height + halfLength, z: centerZ + z * radius},
      q: {x: 0, y: Math.sin(lean) * tilt * scale, z: -Math.sqrt(1 - tilt * tilt) * scale, w: (1 + axisX) * scale},
    };
  });
}

export class Match {
  constructor(target = 5, types = ['classic', 'slim'], {scatter = false} = {}) {
    this.types = types.map(validPen);
    this.target = target;
    this.scatter = scatter;
    this.score = this.types.map(() => 0);
    this.round = 1;
    this.contactEvents = new R.EventQueue(true);
    this.reset();
  }

  reset(release = this.scatter ? dropRelease(this.types) : null) {
    this.world?.free();
    this.world = new R.World({x: 0, y: -9.81, z: 0});
    this.world.timestep = DT;
    [this.desk] = addDesk(this.world, playingDesk);
    this.nearbyFurniture = new Map(nearbyDesks.flatMap(desk => addDesk(this.world, desk))
      .map(collider => [collider.handle, collider]));
    this.floor = this.world.createCollider(R.ColliderDesc.cuboid(30, .1, 30)
      .setTranslation(0, FLOOR_Y - .1, 0)
      .setFriction(.62).setCollisionGroups(FURNITURE));
    const dropping = Boolean(release);
    const starts = dropping ? null : startingPens(this.types.length);
    this.pens = this.types.map((type, index) => {
      const {x, z, angle} = starts?.[index] ?? {x: 0, z: 0, angle: 0};
      const position = release?.[index].p ?? {x, y: TABLE_HEIGHT, z};
      const rotation = release?.[index].q ?? {x: 0, y: Math.sin(angle / 2), z: 0, w: Math.cos(angle / 2)};
      const spec = profiles[type];
      const {vertices, height} = penHulls[type];
      const tabletop = vertices
        ? R.ColliderDesc.convexHull(vertices).setTranslation(0, height - TABLE_HEIGHT, 0)
        : R.ColliderDesc.capsule(spec.length / 2 - spec.radius, spec.radius)
          .setRotation({x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2});
      const body = this.world.createRigidBody(
        R.RigidBodyDesc.dynamic()
          .setTranslation(position.x, position.y, position.z)
          .setRotation(rotation)
          .setAdditionalMassProperties(spec.mass, STOP, penInertia(spec), NO_ROTATION)
          .enabledTranslations(true, dropping, true)
          .enabledRotations(dropping, true, dropping)
          .setGravityScale(dropping ? 1 : 0)
          .setLinearDamping(dropping ? .42 : .66 + spec.damping)
          .setAngularDamping(dropping ? .90 : .9 + spec.spin)
          .setCcdEnabled(true)
      );
      this.world.createCollider(
        tabletop.setDensity(0)
          .setFriction(.15)
          .setCollisionGroups(dropping ? 0 : TABLETOP_PEN)
          .setActiveEvents(R.ActiveEvents.CONTACT_FORCE_EVENTS)
          .setContactForceEventThreshold(HIT_FORCE_THRESHOLD)
          .setRestitution(spec.bounce + .16),
        body
      );
      const fallbackRadius = spec.radius + HULL_PADDING;
      const hull = vertices
        ? R.ColliderDesc.roundConvexHull(vertices, HULL_PADDING)
        : R.ColliderDesc.capsule(spec.length / 2 - fallbackRadius, fallbackRadius)
          .setRotation({x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2});
      this.world.createCollider(
        hull.setDensity(0)
          .setCollisionGroups(dropping ? DROP_PEN : 0)
          .setFriction(dropping ? spec.friction * .45 : spec.friction)
          .setRestitution(dropping ? .54 : spec.bounce * .45)
          .setActiveEvents(R.ActiveEvents.CONTACT_FORCE_EVENTS)
          .setContactForceEventThreshold(1),
        body
      );
      body.recomputeMassPropertiesFromColliders();
      return body;
    });
    this.turn = (this.round - 1) % this.types.length;
    this.phase = dropping ? 'drop' : 'aim';
    this.dropElapsed = 0;
    this.elapsed = 0;
    this.quiet = 0;
    this.fallen = this.types.map(() => false);
    this.offDesk = this.types.map(() => false);
    this.nearbyContact = this.types.map(() => null);
    this.lastHit = -Infinity;
    this.botDue = 0;
    this.result = '';
    this.canPlace = false;
    this.release = release;
    this.dropLanding = null;
    if (!dropping) this.stopPens();
  }

  stopPens() {
    this.pens.forEach((body, index) => {
      if (this.fallen[index]) return;
      body.setLinvel(STOP, false);
      body.setAngvel(STOP, false);
      body.sleep();
    });
  }

  releaseAtEdge(body, index) {
    this.offDesk[index] = true;
    const position = body.translation();
    if (position.y >= 0) {
      body.setTranslation({...position, y: penHulls[this.types[index]].height}, false);
    }
    body.collider(0).setCollisionGroups(0);
    body.collider(1).setCollisionGroups(FALLING_PEN);
    body.setEnabledTranslations(true, true, true, true);
    body.setEnabledRotations(true, true, true, true);
    body.setGravityScale(1, true);
  }

  restoreTabletop(body, index) {
    const {x, z} = body.translation();
    const q = body.rotation();
    const yaw = Math.atan2(2 * (q.y * q.w - q.x * q.z), 1 - 2 * (q.y * q.y + q.z * q.z));
    const inset = (value, edge) => Math.max(-edge + .002, Math.min(value, edge - .002));
    body.setTranslation({x: inset(x, WIDTH / 2), y: TABLE_HEIGHT, z: inset(z, DEPTH / 2)}, false);
    body.setRotation({x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2)}, false);
    this.useTabletopMotion(body, index);
    this.offDesk[index] = false;
    this.nearbyContact[index] = null;
  }

  useTabletopMotion(body, index) {
    const spec = profiles[this.types[index]];
    body.setLinearDamping(.66 + spec.damping);
    body.setAngularDamping(.9 + spec.spin);
    body.setGravityScale(0, false);
    body.setEnabledTranslations(true, false, true, false);
    body.setEnabledRotations(false, true, false, false);
    body.collider(1).setCollisionGroups(0);
    body.collider(1).setFriction(spec.friction);
    body.collider(1).setRestitution(spec.bounce * .45);
    body.collider(0).setCollisionGroups(TABLETOP_PEN);
  }

  canShoot(player, data) {
    if (this.phase !== 'aim' || player !== this.turn || !data) return false;
    const {dx, dz, offset} = data;
    const length = Math.hypot(dx, dz);
    return [dx, dz, offset].every(Number.isFinite) && Math.abs(offset) <= profiles[this.types[player]].length / 2 + .001 &&
      Number.isFinite(length) && length >= MIN_PULL;
  }

  shot(player, data) {
    if (!this.canShoot(player, data)) return false;
    const {dx, dz, offset} = data;
    const length = Math.hypot(dx, dz);
    const body = this.pens[player];
    const {x, y, z} = body.translation();
    const q = body.rotation();
    const ax = 1 - 2 * (q.y * q.y + q.z * q.z);
    const az = 2 * (q.x * q.z - q.w * q.y);
    const spec = profiles[this.types[player]];
    const force = Math.min(length, MAX_PULL) * .81 * Math.sqrt(spec.mass / .12);
    const lever = offset * .43;
    body.applyImpulseAtPoint(
      {x: dx / length * force, y: 0, z: dz / length * force},
      {x: x + ax * lever, y, z: z + az * lever},
      true
    );
    this.phase = 'moving';
    this.canPlace = false;
    this.elapsed = 0;
    this.quiet = 0;
    this.lastHit = -Infinity;
    return true;
  }

  tickBot(now) {
    if (this.phase !== 'aim' || this.turn !== 1) {
      this.botDue = 0;
      return false;
    }
    this.botDue ||= now + 950;
    if (now < this.botDue) return false;

    const opponent = this.pens[0];
    const rival = opponent.translation();
    const pen = this.pens[1].translation();
    const q = opponent.rotation();
    const axisX = 1 - 2 * q.y * q.y;
    const axisZ = -2 * q.w * q.y;
    const reach = profiles[this.types[0]].length * .32;
    let best;
    // Aiming off-center can send the rival toward a nearer edge.
    for (const offset of [0, -reach, reach]) {
      const x = rival.x + axisX * offset - pen.x;
      const z = rival.z + axisZ * offset - pen.z;
      const distance = Math.hypot(x, z);
      if (distance < .01) continue;
      const dx = x / distance;
      const dz = z / distance;
      const ownEdge = distanceToDeskEdge(pen, dx, dz);
      const rivalEdge = distanceToDeskEdge(rival, dx, dz);
      const cost = rivalEdge + Math.abs(offset) * 1.15 + Math.max(0, distance + .4 - ownEdge) * 3;
      if (!best || cost < best.cost) best = {dx, dz, distance, ownEdge, rivalEdge, cost};
    }
    this.botDue = 0;
    if (!best) return false;
    const angle = Math.atan2(best.dz, best.dx) + (Math.random() - .5) * .10;
    const power = Math.min(MAX_PULL, .57 + best.distance * .26 + best.rivalEdge * .07,
      Math.max(.24, best.ownEdge * .45));
    const shot = {dx: Math.cos(angle) * power, dz: Math.sin(angle) * power, offset: 0};
    return this.shot(1, shot) ? shot : false;
  }

  nextTurn() {
    do this.turn = (this.turn + 1) % this.pens.length;
    while (this.fallen[this.turn]);
  }

  expireTurn() {
    if (this.phase !== 'aim') return false;
    this.nextTurn();
    this.canPlace = true;
    this.botDue = 0;
    return true;
  }

  placePen(player, {x, z}) {
    if (this.phase !== 'aim' || !this.canPlace || this.turn !== player ||
        ![x, z].every(Number.isFinite)) return false;
    const body = this.pens[player];
    const spec = profiles[this.types[player]];
    const {y, w} = body.rotation();
    const half = spec.length / 2;
    if (Math.abs(x) + Math.abs(1 - 2 * y * y) * half + spec.radius > WIDTH / 2 ||
        Math.abs(z) + Math.abs(2 * w * y) * half + spec.radius > DEPTH / 2) return false;

    this.world.propagateModifiedBodyPositionsToColliders();
    const collider = body.collider(0);
    const position = {x, y: collider.translation().y, z};
    const rotation = collider.rotation();
    for (const [index, rival] of this.pens.entries()) {
      if (index === player || this.fallen[index]) continue;
      const other = rival.collider(0);
      if (collider.shape.contactShape(position, rotation, other.shape, other.translation(), other.rotation(), .01)) return false;
    }
    body.setTranslation({x, y: TABLE_HEIGHT, z}, false);
    this.canPlace = false;
    return true;
  }

  restoreAim({pens, turn, fallen = pens.map(() => false)}) {
    this.turn = turn;
    this.phase = 'aim';
    for (const [index, {p, q}] of pens.entries()) {
      const body = this.pens[index];
      body.setTranslation({x: p.x, y: fallen[index] ? p.y : TABLE_HEIGHT, z: p.z}, false);
      body.setRotation(q, false);
      if (this.release) this.useTabletopMotion(body, index);
      if (fallen[index]) {
        body.collider(0).setCollisionGroups(0);
        body.collider(1).setCollisionGroups(0);
        this.fallen[index] = this.offDesk[index] = true;
      }
    }
    this.release = null;
    this.dropLanding = null;
    this.stopPens();
  }

  checkpoint() {
    const state = this.state();
    // The server replays from the saved release when reopening a room.
    if (state.phase === 'drop') state.release = this.release;
    return state;
  }

  restore(checkpoint) {
    if (checkpoint.phase === 'drop' && checkpoint.release) {
      this.reset(checkpoint.release);
      this.turn = checkpoint.turn;
      this.dropLanding = checkpoint.landing;
    } else {
      this.restoreAim(checkpoint);
      if (checkpoint.phase !== 'drop') this.phase = checkpoint.phase;
    }
    this.round = checkpoint.round;
    this.score = checkpoint.score.slice();
    this.result = checkpoint.result;
    this.canPlace = Boolean(checkpoint.canPlace);
  }

  tickDrop() {
    this.world.step(this.contactEvents);
    this.dropElapsed += DT;
    const sounds = [];
    this.contactEvents.drainContactForceEvents(event => {
      const force = event.totalForceMagnitude();
      if (force < 3 || this.dropElapsed - this.lastHit < .075) return;
      const first = event.collider1();
      const second = event.collider2();
      const pen = this.pens.find(body => {
        const handle = body.collider(1).handle;
        return handle === first || handle === second;
      });
      if (!pen) return;
      sounds.push({kind: 'hit', x: pen.translation().x, strength: Math.min(1, force / 45)});
      this.lastHit = this.dropElapsed;
    });
    const settled = this.pens.every(body => {
      const v = body.linvel();
      const w = body.angvel();
      return body.translation().y < .20 && Math.hypot(v.x, v.y, v.z) < .16 && Math.hypot(w.x, w.y, w.z) < .7;
    });
    this.quiet = settled ? this.quiet + DT : 0;
    if (this.quiet >= .14 || this.dropElapsed >= MAX_DROP_SECONDS) {
      if (this.dropLanding) {
        this.restoreAim({pens: this.dropLanding, turn: this.turn});
      } else {
        this.pens.forEach((body, index) => this.restoreTabletop(body, index));
        this.stopPens();
        this.release = null;
        this.phase = 'aim';
      }
    }
    return sounds;
  }

  tick() {
    if (this.phase === 'drop') {
      return this.tickDrop();
    }
    if (this.phase !== 'moving') return;
    this.world.step(this.contactEvents);
    this.elapsed += DT;
    const sounds = [];
    this.contactEvents.drainContactForceEvents(event => {
      const first = event.collider1();
      const second = event.collider2();
      if (first === this.floor.handle || second === this.floor.handle) {
        const pen = first === this.floor.handle ? second : first;
        const index = this.pens.findIndex(body => body.collider(1).handle === pen);
        if (index >= 0 && !this.fallen[index]) {
          this.fallen[index] = true;
          sounds.push({kind: 'fall', x: this.pens[index].translation().x, strength: 1});
        }
        return;
      }
      const furniture = this.nearbyFurniture.get(first) ?? this.nearbyFurniture.get(second);
      if (furniture) {
        const pen = furniture.handle === first ? second : first;
        const index = this.pens.findIndex(body => body.collider(1).handle === pen);
        if (index < 0 || this.fallen[index]) return;
        const strength = Math.min(1, event.totalForceMagnitude() / 65);
        if (!this.nearbyContact[index] && strength > .08) {
          sounds.push({kind: 'hit', x: this.pens[index].translation().x, strength});
        }
        this.nearbyContact[index] = furniture;
        return;
      }
      const collision = this.pens.filter(body => [first, second].includes(body.collider(0).handle));
      if (collision.length !== 2) return;
      if (this.elapsed - this.lastHit < .09) return;
      this.lastHit = this.elapsed;
      const x = (collision[0].translation().x + collision[1].translation().x) / 2;
      sounds.push({kind: 'hit', x, strength: Math.min(1, event.totalForceMagnitude() / 65)});
    });
    this.pens.forEach((body, index) => {
      const {x, y, z} = body.translation();
      if (this.fallen[index]) return;
      const outside = Math.abs(x) > WIDTH / 2 || Math.abs(z) > DEPTH / 2;
      if (this.offDesk[index]) {
        const velocity = body.linvel();
        const spin = body.angvel();
        const slow = Math.hypot(velocity.x, velocity.y, velocity.z) < .15 && Math.hypot(spin.x, spin.y, spin.z) < .22;
        const resting = body.isSleeping() || (this.elapsed >= MAX_SHOT_SECONDS && slow);
        const hull = body.collider(1);
        if (y > -.16 && resting && this.desk.contactCollider(hull, .035)) {
          this.restoreTabletop(body, index);
        } else if (body.isSleeping() || (slow && this.nearbyContact[index]?.contactCollider(hull, .015))) {
          this.fallen[index] = true;
        } else if (y < FLOOR_Y - .8) {
          this.fallen[index] = true;
          sounds.push({kind: 'fall', x, strength: 1});
        }
        return;
      }
      if (outside || y < -.55) {
        this.releaseAtEdge(body, index);
        return;
      }
      const velocity = body.linvel();
      const speed = Math.hypot(velocity.x, velocity.z);
      if (!speed) return;
      const deceleration = .55 + 2.2 * profiles[this.types[index]].friction;
      const retain = Math.max(0, 1 - deceleration * DT / speed);
      body.setLinvel({x: velocity.x * retain, y: 0, z: velocity.z * retain}, false);
    });
    const still = this.pens.every((body, index) => this.fallen[index] || (!this.offDesk[index] && isSettled(body)));
    this.quiet = still ? this.quiet + DT : 0;
    const falling = this.offDesk.some((off, index) => off && !this.fallen[index]);
    if (this.quiet < QUIET_SECONDS && (this.elapsed < MAX_SHOT_SECONDS || falling)) return sounds;
    this.stopPens();

    const survivors = this.fallen.reduce((count, fallen) => count + Number(!fallen), 0);
    if (survivors > 1) {
      this.nextTurn();
      this.phase = 'aim';
      return sounds;
    }
    if (survivors === 0) {
      this.result = this.pens.length === 2 ? 'Double fall — draw' : 'All pens fell — draw';
    } else {
      const winner = this.fallen.indexOf(false);
      this.score[winner]++;
      this.result = 'Player ' + (winner + 1) + ' scores';
    }
    this.phase = this.score.some(score => score >= this.target) ? 'won' : 'round';
    return sounds;
  }

  next(pens = []) {
    if (this.phase === 'round') this.round++;
    else if (this.phase === 'won') {
      this.score = this.types.map(() => 0);
      this.round = 1;
    } else return false;
    this.types = this.types.map((type, index) => validPen(pens[index] ?? type));
    this.reset();
    return true;
  }

  state() {
    return {
      types: this.types.slice(),
      pens: this.pens.map((body, index) => {
        const {x, y, z} = body.translation();
        const visibleY = this.phase === 'drop' || this.offDesk[index] ? y : y - TABLE_HEIGHT + penHulls[this.types[index]].height;
        return {p: {x, y: visibleY, z}, q: body.rotation()};
      }),
      fallen: this.fallen.slice(),
      score: this.score.slice(),
      turn: this.turn,
      canPlace: this.canPlace,
      phase: this.phase,
      round: this.round,
      target: this.target,
      result: this.result,
    };
  }

  dispose() {
    this.contactEvents.free();
    this.world.free();
  }
}
