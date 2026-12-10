import {DT, Match} from './physics.js';
import {ROUND_RESULT_MS} from './arena-config.js';

function physicsFrames(step, render) {
  let frame;
  let previousTime;
  let remaining = 0;

  function update(now) {
    frame = undefined;
    remaining += Math.min(.1, (now - previousTime) / 1000);
    previousTime = now;
    while (remaining >= DT) {
      remaining -= DT;
      step(now);
    }
    if (render()) frame = requestAnimationFrame(update);
  }

  return {
    start() {
      if (frame !== undefined) return;
      previousTime = performance.now();
      remaining = 0;
      step(previousTime);
      if (render()) frame = requestAnimationFrame(update);
    },
    stop() { cancelAnimationFrame(frame); },
  };
}

export function createBrowserMatch(data, publish, playSounds) {
  const game = new Match(data.target, data.pens ?? [data.pen, data.otherPen], {scatter: data.scatter === true});
  const names = (data.names ?? [data.name, data.other]).map((name, index) => name || 'Player ' + (index + 1));
  if (data.solo) names[1] = 'Desk Rook';
  let dirty = true;
  let nextRoundTimer;
  let nextPens = [];

  function publishState() {
    const roundRemainingMs = game.phase === 'round' ? ROUND_RESULT_MS : undefined;
    publish({...game.state(), ready: true, solo: data.solo, names, roundRemainingMs});
    if (game.phase === 'round') nextRoundTimer = setTimeout(advance, ROUND_RESULT_MS);
  }

  const frames = physicsFrames(now => {
    if (data.solo) game.tickBot(now);
    if (!['moving', 'drop'].includes(game.phase)) return;
    dirty = true;
    const sounds = game.tick();
    if (sounds?.length) playSounds(sounds);
  }, () => {
    if (dirty) publishState();
    dirty = false;
    return ['moving', 'drop'].includes(game.phase) || (data.solo && game.phase === 'aim' && game.turn === 1);
  });

  function advance() {
    if (!game.next(nextPens)) return;
    nextPens = [];
    dirty = true;
    frames.start();
  }

  return {
    start: frames.start,
    shot(data) {
      if (game.shot(game.turn, data)) frames.start();
    },
    selectPen(player, type) {
      if (game.phase === 'round' && player < (data.solo ? 1 : names.length)) nextPens[player] = type;
    },
    next() {
      if (game.phase === 'won') advance();
    },
    dispose() {
      clearTimeout(nextRoundTimer);
      frames.stop();
      game.dispose();
    },
  };
}

export function previewFlick(state, data, render) {
  const game = new Match(state.target, state.types);
  game.restoreAim(state);
  if (!game.shot(state.turn, data)) {
    game.dispose();
    return;
  }

  const frames = physicsFrames(() => game.tick(), () => {
    render({...state, pens: game.state().pens, phase: 'moving'});
    return game.phase === 'moving';
  });
  frames.start();
  return () => {
    frames.stop();
    game.dispose();
  };
}
