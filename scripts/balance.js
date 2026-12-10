import {Match, DT} from '../physics.js';
import {profiles} from '../public/profiles.js';
import {MAX_PULL} from '../public/arena-config.js';

// Both policies look ahead through the same simulation. The sweep policy always
// hits an end at maximum power. The mixed policy considers center and end hits.
const combos = process.argv.slice(2);
const desks = combos.length ? combos : ['classic:plastic', 'narrow:plastic', 'classic:polished', 'classic:laminate', 'classic:classic'];
const penTypes = Object.keys(profiles);
const seeds = process.env.PEN_BALANCE_SEEDS?.split(',').map(Number) ?? [119, 2531, 8904];
if (seeds.some(seed => !Number.isSafeInteger(seed))) throw new Error('Use comma-separated integer seeds');

function playShot(game, shot) {
  if (!game.shot(game.turn, shot)) throw new Error('Invalid test shot');
  for (let step = 0; step < 16 / DT && game.phase === 'moving'; step++) game.tick();
  if (game.phase === 'moving') {
    const motion = game.pens.map(body => ({p: body.translation(), v: body.linvel(), w: body.angvel()}));
    throw new Error('Shot failed to settle ' + JSON.stringify({config: game.config,
      types: game.types, shot, motion, offDesk: game.offDesk, fallen: game.fallen, quiet: game.quiet}));
  }
}

function choose(game, trial, sweep, random) {
  const checkpoint = game.checkpoint();
  const player = game.turn;
  const rival = 1 - player;
  const {p: origin} = checkpoint.pens[player];
  const {p: target, q} = checkpoint.pens[rival];
  const reach = profiles[checkpoint.types[rival]].length * .31;
  const half = profiles[checkpoint.types[player]].length / 2;
  const targetAngle = Math.atan2(target.z - origin.z, target.x - origin.x);
  const targetSide = random() < .5 ? -1 : 1;
  const sideAngle = Math.atan2(target.z - 2 * q.w * q.y * reach * targetSide - origin.z,
    target.x + (1 - 2 * q.y * q.y) * reach * targetSide - origin.x);
  const distance = Math.hypot(target.x - origin.x, target.z - origin.z);
  const candidates = sweep ?
    [[targetAngle, MAX_PULL, half], [targetAngle, MAX_PULL, -half],
      [sideAngle, MAX_PULL, half], [sideAngle, MAX_PULL, -half]] :
    [[targetAngle, MAX_PULL, 0], [sideAngle, Math.min(1.15, .26 + distance * .34), 0],
      [targetAngle, Math.min(.87, .22 + distance * .28), half * targetSide],
      [targetAngle, .26, 0], [targetAngle, .52, 0], [sideAngle, .65, -half * targetSide],
      [Math.atan2(-origin.z, -origin.x), .47, 0]];
  const margin = p => Math.min(game.arena.width / 2 - Math.abs(p.x), game.arena.depth / 2 - Math.abs(p.z));

  let best;
  for (const [angle, power, offset] of candidates) {
    trial.reset(null);
    trial.restore(checkpoint);
    const shot = {dx: Math.cos(angle) * power, dz: Math.sin(angle) * power, offset};
    playShot(trial, shot);
    const [own, other] = [trial.pens[player].translation(), trial.pens[rival].translation()];
    const score = trial.fallen[player] || trial.fallen[rival]
      ? 25 * (Number(trial.fallen[rival]) - Number(trial.fallen[player]))
      : .65 * margin(own) - .8 * margin(other) - .16 * Math.hypot(own.x - other.x, own.z - other.z) - 2;
    if (!best || score > best.score) best = {shot, score};
  }
  return best.shot;
}

function seeded(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

function series(arena, surface, types, sweepSeat, seed) {
  // Use identical drop seeds for seat-swapped strategies.
  const random = Math.random;
  Math.random = seeded(seed);
  const game = new Match(3, types, {arena, surface, scatter: true});
  const trials = [new Match(3, types, {arena, surface}), new Match(3, types, {arena, surface})];
  const aimRandom = seeded(seed + 615);
  let shots = 0;
  let rounds = 0;
  try {
    while (game.phase !== 'won' && rounds < 10 && shots < 48) {
      if (game.phase === 'drop') {
        while (game.phase === 'drop') game.tick();
      } else if (game.phase === 'round') {
        rounds++;
        game.next();
      } else {
        // Fresh turn state also clears eliminated and off-desk flags from trial shots.
        const trial = trials[game.turn];
        const shot = choose(game, trial, game.turn === sweepSeat, aimRandom);
        playShot(game, shot);
        shots++;
      }
    }
    const capped = game.phase !== 'won';
    const result = capped ? 0 : Math.sign(game.score[sweepSeat] - game.score[1 - sweepSeat]);
    return {result, capped, shots, points: game.score[sweepSeat], against: game.score[1 - sweepSeat]};
  } finally {
    game.dispose();
    for (const trial of trials) trial.dispose();
    Math.random = random;
  }
}

for (const desk of desks) {
  const [arena, surface] = desk.split(':');
  const counts = {};
  for (const [index, sweepPen] of penTypes.entries()) {
    const total = counts[sweepPen] = {wins: 0, losses: 0, capped: 0, points: 0, against: 0, shots: 0};
    for (const [other, mixedPen] of penTypes.entries()) {
      for (const sweepSeat of [0, 1]) {
        const types = sweepSeat === 0 ? [sweepPen, mixedPen] : [mixedPen, sweepPen];
        for (const seed of seeds) {
          const {result, capped, points, against, shots} = series(arena, surface, types, sweepSeat, seed + index * 70 + other * 11);
          total[capped ? 'capped' : result > 0 ? 'wins' : 'losses']++;
          total.points += points;
          total.against += against;
          total.shots += shots;
        }
      }
    }
  }
  console.log(desk);
  console.table(counts);
}
