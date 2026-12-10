import express from 'express';
import {createServer} from 'node:http';
import {randomBytes, randomInt} from 'node:crypto';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Server} from 'socket.io';
import {DT, Match} from './physics.js';
import {MAX_PULL, ROUND_RESULT_MS, TURN_MS} from './public/arena-config.js';
import {validPen} from './public/profiles.js';
import {durableRooms, loadRoomRecord, ROOM_LIFETIME, RoomConflict, saveRoomRecord} from './room-store.js';

const app = express();
const http = createServer(app);
const browserOrigins = new Set((process.env.PEN_ALLOWED_ORIGINS ?? '').split(',')
  .map(origin => origin.trim()).filter(Boolean));
const io = new Server({
  maxHttpBufferSize: 4096,
  cors: {origin: [...browserOrigins]},
  allowRequest({headers}, callback) {
    const {origin, host} = headers;
    const sameOrigin = origin === 'https://' + host || origin === 'http://' + host;
    callback(null, !origin || sameOrigin || browserOrigins.has(origin));
  },
});
const rooms = new Map();
const roomQueues = new Map();
const CONNECTION_LEASE = 310_000;
const REFRESH_INTERVAL = 4000;
const MATCH_REFRESH_INTERVAL = 2000;
let gameLoop;

app.use(express.static('public'));
app.use('/vendor/three', express.static('node_modules/three/build'));
app.use('/vendor/addons', express.static('node_modules/three/examples/jsm'));
app.use('/vendor/rapier', express.static('node_modules/@dimforge/rapier3d-compat'));
app.get('/health', (_, response) => response.json({ok: true}));

function playerName(value) {
  return typeof value === 'string' ? value.trim().slice(0, 18) : '';
}

function ready(room) {
  return room.record.seats.length === room.record.count;
}

function connected(seat) {
  return Boolean(seat.id && (io.sockets.sockets.has(seat.id) || seat.onlineUntil > Date.now()));
}

function canPlay(room) {
  return ready(room) && room.record.seats.every(connected);
}

function turnDeadline(room) {
  const {record, game} = room;
  const elapsed = record.flick ? game.elapsed : game.dropElapsed;
  return record.turnDue ?? (record.playAt ?? record.savedAt) + elapsed * 1000 + TURN_MS;
}

function emitState(room, recipients = io.to(room.record.code)) {
  const {record, game} = room;
  const now = Date.now();
  if (game.phase === 'round') room.roundDue ??= now + ROUND_RESULT_MS;
  recipients.emit('state', {
    ...game.state(),
    action: record.action,
    roundRemainingMs: game.phase === 'round' ? Math.max(0, room.roundDue - now) : undefined,
    turnRemainingMs: ready(room) && game.phase === 'aim' ? Math.min(TURN_MS, Math.max(0, turnDeadline(room) - now)) : undefined,
    nextPens: game.phase === 'round' ? record.nextPens : undefined,
    roundReady: game.phase === 'round' ? record.roundReady : undefined,
    ready: ready(room),
    names: Array.from({length: record.count}, (_, index) => record.seats[index]?.name ?? ''),
    connected: record.seats.map(connected),
    away: record.seats.map(seat => Boolean(io.sockets.sockets.get(seat.id)?.data.away)),
  });
}

function matchFrom(checkpoint) {
  const game = new Match(checkpoint.target, checkpoint.types, {scatter: true});
  game.restore(checkpoint);
  return game;
}

function newCheckpoint(target, types) {
  const game = new Match(target, types, {scatter: true});
  return openingCheckpoint(game);
}

function openingCheckpoint(game) {
  try {
    const checkpoint = game.checkpoint();
    // Use one simulated landing for all instances that replay this round.
    while (game.phase === 'drop') game.tick();
    return {...checkpoint, landing: game.state().pens};
  } finally {
    game.dispose();
  }
}

function restoreRoom(record, etag, previous) {
  if (record.closed || Date.now() - record.savedAt > ROOM_LIFETIME) {
    if (previous) removeRoom(previous, 'This room has closed.');
    return;
  }
  const sameAction = previous?.record.action === record.action;
  if (previous && !sameAction) previous.game.dispose();
  const game = sameAction ? previous.game : matchFrom(record.checkpoint);
  if (!sameAction && record.playAt) {
    if (record.flick) game.shot(record.flick.turn, record.flick);
    const age = Date.now() - record.playAt;
    const animateDrop = previous && game.phase === 'drop' && age < REFRESH_INTERVAL + 1200;
    // Viewers who already had the room see the accepted action from its start.
    // A fresh instance catches up to the saved match time when it opens a room.
    const animateFlick = previous && record.flick;
    const steps = animateFlick || animateDrop ? 0 : Math.min(Math.floor(Math.max(0, age) / (DT * 1000)), 1200);
    for (let step = 0; step < steps && ['drop', 'moving'].includes(game.phase); step++) game.tick();
  }
  const room = {
    record, etag, game, nextRefresh: Date.now() + refreshInterval(record), idleSince: 0,
    roundDue: sameAction ? previous.roundDue : undefined,
    nextAdvanceAttempt: sameAction ? previous.nextAdvanceAttempt : undefined,
  };
  rooms.set(record.code, room);
  gameLoop ??= setInterval(tickRooms, 1000 / 120);
  return room;
}

function removeRoom(room, message, leavingId) {
  const {code} = room.record;
  room.game.dispose();
  rooms.delete(code);
  if (!message) return;
  for (const id of io.sockets.adapter.rooms.get(code) ?? []) {
    const socket = io.sockets.sockets.get(id);
    if (!socket) continue;
    socket.data.code = null;
    socket.leave(code);
    if (id !== leavingId) socket.emit('ended', message);
  }
}

async function findRoom(code, refresh = false) {
  const previous = rooms.get(code);
  if (previous && !refresh && Date.now() - previous.record.savedAt <= ROOM_LIFETIME) return previous;
  if (!durableRooms) return previous;
  const result = await loadRoomRecord(code, previous?.etag);
  if (!result) {
    if (previous) removeRoom(previous, 'This room has closed.');
    return;
  }
  if (result.unchanged && Date.now() - previous.record.savedAt <= ROOM_LIFETIME) return previous;
  if (result.unchanged) {
    removeRoom(previous, 'This room has expired.');
    return;
  }
  return restoreRoom(result.record, result.etag, previous);
}

function enqueue(code, operation) {
  const prior = roomQueues.get(code) ?? Promise.resolve();
  const result = prior.catch(() => {}).then(operation);
  roomQueues.set(code, result);
  return result.finally(() => {
    if (roomQueues.get(code) === result) roomQueues.delete(code);
  });
}

function withRoom(code, operation) {
  return enqueue(code, async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const room = await findRoom(code, attempt > 0);
      if (!room) return {error: 'Room unavailable. Check the invite link.'};
      try {
        return await operation(room);
      } catch (error) {
        if (!(error instanceof RoomConflict) || attempt === 2) throw error;
      }
    }
  });
}

async function commit(room, changes) {
  const record = {...room.record, ...changes, savedAt: Date.now()};
  const etag = await saveRoomRecord(record, room.etag);
  return restoreRoom(record, etag, room);
}

function makeSeat(socket, data, index) {
  return {
    id: socket.id,
    token: randomBytes(24).toString('base64url'),
    name: playerName(data.name) || 'Player ' + (index + 1),
    pen: validPen(data.pen),
    onlineUntil: Date.now() + CONNECTION_LEASE,
  };
}

function attach(socket, room, player, spectator) {
  const {code, seats} = room.record;
  socket.data.code = code;
  socket.data.away = false;
  socket.join(code);
  return {code, player, spectator, durable: durableRooms, token: spectator ? undefined : seats[player].token};
}

function roomCode(data) {
  const code = typeof data?.code === 'string' ? data.code.trim().toUpperCase() : '';
  return /^(?:[A-F0-9]{6}|[A-F0-9]{12})$/.test(code) ? code : undefined;
}

async function createRoom(socket, data) {
  if (rooms.size >= 200) return {error: 'Server busy. Try again in a moment.'};
  await depart(socket, true);
  const count = [2, 3, 4].includes(data.count) ? data.count : 2;
  const target = [3, 5, 7].includes(data.target) ? data.target : 5;
  const seats = [makeSeat(socket, data, 0)];
  const types = [seats[0].pen, ...Array(count - 1).fill('classic')];
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = String(randomInt(1_000_000)).padStart(6, '0');
    if (rooms.has(code)) continue;
    const record = {
      code, count, seats, checkpoint: newCheckpoint(target, types),
      action: 0, playAt: null, flick: null, savedAt: Date.now(),
    };
    try {
      const etag = await saveRoomRecord(record);
      return attach(socket, restoreRoom(record, etag), 0, false);
    } catch (error) {
      if (!(error instanceof RoomConflict)) throw error;
    }
  }
  return {error: 'Could not open the room. Try again.'};
}

async function joinRoom(socket, data) {
  const code = roomCode(data);
  if (!code) return {error: 'Enter a valid room code.'};
  if (socket.data.code && socket.data.code !== code) await depart(socket, true);
  return withRoom(code, async room => {
    const {record} = room;
    if (record.seats.some(seat => seat.id === socket.id)) return {error: 'You are already in this room.'};
    if (data.watch || ready(room)) {
      const viewers = io.sockets.adapter.rooms.get(code)?.size ?? 0;
      if (viewers >= 32) return {error: 'This room has reached its spectator limit.'};
      return attach(socket, room, null, true);
    }
    const index = record.seats.length;
    const seats = [...record.seats, makeSeat(socket, data, index)];
    const types = record.checkpoint.types.slice();
    types[index] = seats[index].pen;
    const checkpoint = newCheckpoint(record.checkpoint.target, types);
    const updated = await commit(room, {
      seats, checkpoint, action: record.action + 1, playAt: seats.length === record.count ? Date.now() + 150 : null,
    });
    return attach(socket, updated, index, false);
  });
}

async function resumeRoom(socket, data) {
  const code = roomCode(data);
  if (!code || typeof data.token !== 'string') return {error: 'This room is no longer available.'};
  if (socket.data.code && socket.data.code !== code) await depart(socket, true);
  return withRoom(code, async room => {
    const {record} = room;
    const player = record.seats.findIndex(seat => seat.token === data.token);
    if (player < 0) return {error: 'This seat belongs to another player.'};
    if (record.seats.some((seat, index) => index !== player && seat.id === socket.id)) {
      return {error: 'This tab already has a seat in the room.'};
    }
    const replaced = io.sockets.sockets.get(record.seats[player].id);
    const seats = record.seats.map((seat, index) => index === player ?
      {...seat, id: socket.id, onlineUntil: Date.now() + CONNECTION_LEASE} : seat);
    const updated = await commit(room, {seats});
    if (replaced && replaced !== socket) {
      replaced.leave(code);
      replaced.data.code = null;
      replaced.emit('ended', 'This room was reopened in another tab.');
    }
    return attach(socket, updated, player, false);
  });
}

async function depart(socket, explicit) {
  const code = socket.data.code;
  if (!code) return;
  socket.data.code = null;
  socket.leave(code);
  if (!rooms.get(code)?.record.seats.some(seat => seat.id === socket.id)) return;
  await withRoom(code, async room => {
    const {record} = room;
    if (!record.seats.some(seat => seat.id === socket.id)) return;
    if (explicit) {
      const closed = {code, closed: true, savedAt: Date.now()};
      await saveRoomRecord(closed, room.etag);
      removeRoom(room, 'A player left and closed the room.', socket.id);
    } else {
      const seats = record.seats.map(seat => seat.id === socket.id ? {...seat, id: null, onlineUntil: 0} : seat);
      emitState(await commit(room, {seats}));
    }
  });
}

function currentPlayer(socket, room) {
  return room.record.seats.findIndex(seat => seat.id === socket.id);
}

async function submitShot(socket, data) {
  if (!socket.data.code) return false;
  const code = socket.data.code;
  let preview;
  let accepted = false;
  try {
    accepted = await withRoom(code, async room => {
      const {game, record} = room;
      const player = currentPlayer(socket, room);
      const expectedAction = preview?.action ?? data?.action;
      if ((expectedAction !== undefined && expectedAction !== record.action) ||
          !ready(room) || Date.now() >= turnDeadline(room) || !game.canShoot(player, data)) return false;
      const {dx, dz, offset} = data;
      const flick = {turn: player, dx, dz, offset};
      if (!preview) {
        // Viewers can animate while storage commits; only the saved shot can change the match.
        preview = {...flick, action: record.action, id: randomBytes(8).toString('hex')};
        socket.to(code).emit('flick', preview);
      }
      const checkpoint = game.checkpoint();
      const updated = await commit(room, {checkpoint, action: record.action + 1, playAt: Date.now(), flick, turnDue: undefined});
      emitState(updated);
      return true;
    });
    return accepted;
  } finally {
    if (preview && accepted !== true) socket.to(code).emit('flick-cancel', preview.id);
  }
}

async function advanceRound(room) {
  const {record, game} = room;
  const nextGame = matchFrom(game.checkpoint());
  nextGame.next(record.nextPens);
  const checkpoint = openingCheckpoint(nextGame);
  emitState(await commit(room, {
    checkpoint, action: record.action + 1, playAt: Date.now() + 150, flick: null,
    nextPens: undefined, roundReady: undefined, turnDue: undefined,
  }));
}

async function saveTurnChange(room, change, turnDue) {
  const game = matchFrom(room.game.checkpoint());
  let checkpoint;
  try {
    if (!change(game)) return false;
    checkpoint = game.checkpoint();
  } finally {
    game.dispose();
  }
  emitState(await commit(room, {
    checkpoint, action: room.record.action + 1, playAt: Date.now(), flick: null, turnDue,
  }));
  return true;
}

async function placePen(socket, data) {
  if (!socket.data.code) return false;
  return withRoom(socket.data.code, async room => {
    const due = turnDeadline(room);
    const player = currentPlayer(socket, room);
    if (player < 0 || !room.game.canPlace || data.action !== room.record.action || Date.now() >= due) return false;
    return saveTurnChange(room, game => game.placePen(player, data), due);
  });
}

async function updateRoundChoice(socket, data) {
  if (!socket.data.code || typeof data.pen !== 'string' || validPen(data.pen) !== data.pen) return false;
  return withRoom(socket.data.code, async room => {
    const {record, game} = room;
    const player = currentPlayer(socket, room);
    if (player < 0 || game.phase !== 'round' || data.action !== record.action || Date.now() >= room.roundDue) return false;
    const roundReady = (record.roundReady ?? record.seats.map(() => false)).slice();
    if (roundReady[player]) return false;
    const pens = (record.nextPens ?? game.types).slice();
    const ready = data.ready === true;
    if (!ready && pens[player] === data.pen) return true;
    pens[player] = data.pen;
    roundReady[player] = ready;
    emitState(await commit(room, {nextPens: pens, roundReady}));
    return true;
  });
}

async function nextRound(socket, data) {
  if (!socket.data.code) return false;
  return withRoom(socket.data.code, async room => {
    if ((data.action !== undefined && data.action !== room.record.action) ||
        currentPlayer(socket, room) < 0 || !canPlay(room) || room.game.phase !== 'won') return false;
    await advanceRound(room);
    return true;
  });
}

function reportRoomError(error, acknowledge) {
  console.error('Pen Fight room operation failed:', error.name);
  acknowledge?.({error: 'Room storage is temporarily unavailable. Please try again.'});
}

function handleGameRequest(socket, event, handle, {roomSetup = false} = {}) {
  let previous;
  socket.on(event, (data, acknowledge) => {
    if (roomSetup && typeof acknowledge !== 'function') return;
    const id = data?.request;
    const tracked = Number.isSafeInteger(id);
    const retry = tracked && previous?.id === id;
    const response = retry ? previous.response : handle(socket, data ?? {});
    if (tracked && !retry) previous = {id, response};

    void response.then(result => {
      if (typeof acknowledge === 'function') acknowledge(roomSetup ? result : result === true);
      const room = rooms.get(socket.data.code);
      if (!room || (roomSetup ? result?.code !== room.record.code : !retry || result !== true)) return;
      // A retrying tab may have missed the state sent after its original acknowledgement.
      emitState(room, retry ? socket : undefined);
    }).catch(error => {
      reportRoomError(error, roomSetup ? acknowledge : undefined);
      if (!roomSetup && typeof acknowledge === 'function') acknowledge(false);
    });
  });
}

io.on('connection', socket => {
  for (const [event, handle] of [['create', createRoom], ['join', joinRoom], ['resume', resumeRoom]]) {
    handleGameRequest(socket, event, handle, {roomSetup: true});
  }
  socket.on('presence', (data, acknowledge) => {
    const away = typeof data === 'boolean' ? data : data?.away;
    const room = rooms.get(socket.data.code);
    if (room && currentPlayer(socket, room) >= 0 && typeof away === 'boolean' && socket.data.away !== away) {
      socket.data.away = away;
      if (away) socket.to(room.record.code).emit('aim', null);
      emitState(room);
    }
    if (typeof acknowledge === 'function') acknowledge();
  });
  socket.on('aim', data => {
    const room = rooms.get(socket.data.code);
    if (!room || !ready(room) || socket.data.away || currentPlayer(socket, room) !== room.game.turn || room.game.phase !== 'aim') return;
    if (data === null) {
      socket.data.lastAim = undefined;
      return socket.to(room.record.code).emit('aim', null);
    }
    const {dx, dz, grab} = data ?? {};
    if (![dx, dz].every(Number.isFinite) || Math.hypot(dx, dz) > MAX_PULL + .001) return;
    const now = performance.now();
    if (now - (socket.data.lastAim ?? -Infinity) < 30) return;
    const recipients = socket.to(room.record.code);
    const first = socket.data.lastAim === undefined;
    socket.data.lastAim = now;
    const point = [grab?.x, grab?.z].every(Number.isFinite) && Math.hypot(grab.x, grab.z) <= MAX_PULL
      ? {x: grab.x, z: grab.z} : undefined;
    (first ? recipients : recipients.volatile).emit('aim', {dx, dz, grab: point});
  });
  handleGameRequest(socket, 'shot', submitShot);
  handleGameRequest(socket, 'place-pen', placePen);
  handleGameRequest(socket, 'next', nextRound);
  handleGameRequest(socket, 'round-pen', updateRoundChoice);
  socket.on('leave', () => { void depart(socket, true).catch(reportRoomError); });
  socket.on('disconnect', () => { void depart(socket, false).catch(reportRoomError); });
});

function needsRefresh(room) {
  return !ready(room) || room.record.seats.some(seat => !io.sockets.sockets.has(seat.id));
}

function refreshInterval(record) {
  return record.seats.length === record.count ? MATCH_REFRESH_INTERVAL : REFRESH_INTERVAL;
}

function refreshRoom(room) {
  const {code} = room.record;
  room.nextRefresh = Date.now() + refreshInterval(room.record);
  void enqueue(code, async () => {
    const previous = rooms.get(code);
    const updated = await findRoom(code, true);
    if (updated && updated !== previous) emitState(updated);
  }).catch(reportRoomError);
}

let ticks = 0;
function tickRooms() {
  ticks++;
  const now = Date.now();
  for (const room of rooms.values()) {
    const {record, game} = room;
    if (!io.sockets.adapter.rooms.has(record.code)) {
      room.idleSince ||= now;
      if (durableRooms && now - room.idleSince > 10_000 && !roomQueues.has(record.code)) removeRoom(room);
      continue;
    }
    room.idleSince = 0;
    if (durableRooms && now >= room.nextRefresh && needsRefresh(room) && !roomQueues.has(record.code)) refreshRoom(room);
    if (game.phase === 'aim' && ready(room)) {
      if (now >= Math.max(turnDeadline(room), room.timeoutRetryAt ?? 0) &&
          record.seats.some(connected) && !roomQueues.has(record.code)) {
        room.timeoutRetryAt = now + 1000;
        void withRoom(record.code, current => {
          if (current.record.action !== record.action || current.game.phase !== 'aim' || Date.now() < turnDeadline(current)) return;
          return saveTurnChange(current, match => match.expireTurn(), Date.now() + TURN_MS);
        }).catch(reportRoomError);
      }
      continue;
    }
    if (game.phase === 'round') {
      room.roundDue ??= now + ROUND_RESULT_MS;
      const allReady = record.roundReady?.every(Boolean);
      if (now >= (room.nextAdvanceAttempt ?? (allReady ? 0 : room.roundDue)) && record.seats.some(connected) && !roomQueues.has(record.code)) {
        room.nextAdvanceAttempt = now + ROUND_RESULT_MS;
        void withRoom(record.code, current => {
          if (current.record.action === record.action && current.game.phase === 'round' && current.record.seats.some(connected)) {
            return advanceRound(current);
          }
        }).catch(reportRoomError);
      }
      continue;
    }
    if (!ready(room) || now < record.playAt || !['drop', 'moving'].includes(game.phase)) continue;
    const previousPhase = game.phase;
    const sounds = game.tick();
    if (sounds?.length) io.to(record.code).emit('pen-sounds', sounds);
    if (game.phase !== previousPhase) emitState(room);
    else if (ticks % 4 === 0) emitState(room, io.to(record.code).volatile);
  }
  if (rooms.size === 0) {
    clearInterval(gameLoop);
    gameLoop = undefined;
  }
}

export function attachGameServer(options) {
  io.attach(http, options);
  return http;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  attachGameServer().listen(process.env.PORT || 3000, '0.0.0.0');
}
