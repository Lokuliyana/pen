import {DT, Match} from './physics.js';
import {ROUND_RESULT_MS, TURN_MS} from './arena-config.js';

const rookCounters = {
  heavy: ['heavy', 'grip'],
  slim: ['classic', 'heavy'],
  grip: ['slim', 'classic'],
  classic: ['heavy', 'grip'],
};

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
    stop() {
      cancelAnimationFrame(frame);
      frame = undefined;
    },
  };
}

export function createBrowserMatch(data, publish, playSounds, {saved, save} = {}) {
  const game = new Match(data.target, data.pens ?? [data.pen, data.otherPen], {
    scatter: data.scatter === true, ...data.config,
  });
  let motion = saved?.motion;
  if (saved?.checkpoint) {
    game.restore(saved.checkpoint);
    if (motion) {
      game.shot(game.turn, motion.shot);
      const steps = Math.min(1200, Math.floor(Math.max(0, Date.now() - motion.at) / (DT * 1000)));
      for (let step = 0; step < steps && game.phase === 'moving'; step++) game.tick();
    }
  }
  const names = (data.names ?? [data.name, data.other]).map((name, index) => name || 'Player ' + (index + 1));
  if (data.solo) names[1] = 'Desk Rook';
  let dirty = true;
  let nextRoundTimer;
  let roundDeadline = saved?.roundDeadline;
  let nextPens = saved?.nextPens ?? [];
  let roundReady = saved?.roundReady ?? [];
  let turnDeadline = saved?.turnDeadline;
  let turnTimer;
  let persistedPhase;
  let persistedTurn;
  let aimCheckpoint;

  function persist() {
    save?.({
      checkpoint: motion?.checkpoint ?? game.checkpoint(), motion, turnDeadline, roundDeadline, nextPens, roundReady,
    });
  }

  function publishState() {
    if (game.phase !== 'moving') motion = undefined;
    if (game.phase === 'aim') {
      if (turnTimer === undefined) {
        turnDeadline ??= Date.now() + TURN_MS;
        turnTimer = setTimeout(() => {
          turnTimer = turnDeadline = undefined;
          if (game.expireTurn()) {
            dirty = true;
            frames.start();
          }
        }, Math.max(0, turnDeadline - Date.now()));
      }
      aimCheckpoint = game.checkpoint();
    } else {
      clearTimeout(turnTimer);
      turnTimer = turnDeadline = undefined;
    }
    const snapshot = {...game.state(), ready: true, solo: data.solo, names};
    if (game.phase === 'aim') snapshot.turnRemainingMs = Math.max(0, turnDeadline - Date.now());
    if (game.phase === 'round') {
      if (nextRoundTimer === undefined) {
        roundDeadline ??= Date.now() + ROUND_RESULT_MS;
        if (!roundReady.length) roundReady = names.map((_, index) => Boolean(data.solo && index === 1));
        nextRoundTimer = setTimeout(advance, Math.max(0, roundDeadline - Date.now()));
      }
      Object.assign(snapshot, {
        nextPens: nextPens.slice(),
        roundReady: roundReady.slice(),
        roundRemainingMs: Math.max(0, roundDeadline - Date.now()),
      });
    }
    if (persistedPhase !== game.phase || persistedTurn !== game.turn) {
      persistedPhase = game.phase;
      persistedTurn = game.turn;
      persist();
    }
    publish(snapshot);
  }

  const frames = physicsFrames(now => {
    if (data.solo && (turnDeadline === undefined || Date.now() < turnDeadline)) {
      const shot = game.tickBot(now);
      if (shot) motion = {shot, checkpoint: aimCheckpoint, at: Date.now()};
    }
    if (!['moving', 'drop'].includes(game.phase)) return;
    dirty = true;
    const sounds = game.tick();
    if (sounds?.length) playSounds(sounds);
  }, () => {
    if (dirty) publishState();
    dirty = false;
    return ['moving', 'drop'].includes(game.phase) || (data.solo && game.phase === 'aim' && game.turn === 1);
  });

  function advance(pens = nextPens, config) {
    if (data.solo && game.phase === 'round') {
      const rival = nextPens[0] ?? game.types[0];
      nextPens[1] = rookCounters[rival].find(type => type !== game.types[1]);
    }
    if (!game.next(pens, config)) return;
    clearTimeout(nextRoundTimer);
    nextRoundTimer = roundDeadline = undefined;
    nextPens = [];
    roundReady = [];
    dirty = true;
    frames.start();
  }

  return {
    start: frames.start,
    shot(data) {
      if (Date.now() >= turnDeadline || !game.shot(game.turn, data)) return;
      motion = {shot: data, checkpoint: aimCheckpoint, at: Date.now()};
      frames.start();
    },
    placePen(data) {
      if (Date.now() >= turnDeadline || !game.placePen(game.turn, data)) return false;
      persist();
      publishState();
      return true;
    },
    chooseRoundPen(player, type, ready = false) {
      if (game.phase !== 'round' || roundReady[player] !== false || Date.now() >= roundDeadline) return;
      nextPens[player] = type;
      roundReady[player] = ready;
      if (roundReady.every(Boolean)) advance();
      else {
        persist();
        publishState();
      }
    },
    next({pens, config} = {}) {
      if (game.phase === 'won') advance(pens, config);
    },
    dispose() {
      clearTimeout(nextRoundTimer);
      clearTimeout(turnTimer);
      frames.stop();
      game.dispose();
    },
  };
}

export function previewFlick(state, data, render) {
  const game = new Match(state.target, state.types, state.config);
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
