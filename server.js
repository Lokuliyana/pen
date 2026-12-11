import express from 'express';
import {createServer} from 'node:http';
import {randomBytes, randomInt} from 'node:crypto';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Server} from 'socket.io';
import {DT, Match} from './physics.js';
import {arenas, matchConfig, MAX_PULL, ROUND_RESULT_MS, surfaces, TURN_MS} from './public/arena-config.js';
import {validPen} from './public/profiles.js';
import {durableRooms, loadRoomRecord, ROOM_LIFETIME, RoomConflict, RoomStorageError, saveRoomRecord} from './room-store.js';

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
const missingRoom = {error: 'Room unavailable. Check the invite link.', terminal: true};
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
  const deadline = record.turnDue ?? (record.playAt ?? record.savedAt) + elapsed * 1000 + TURN_MS;
  return deadline + Math.max(0, Date.now() - Math.max(record.pausedAt ?? Infinity, deadline - TURN_MS));
}

function emitState(room, recipients = io.to(room.record.code), motionOnly = false) {
  const {record, game} = room;
  const now = Date.now();
  if (game.phase === 'round') room.roundDue ??= now + ROUND_RESULT_MS;
  const snapshot = game.state();
  if (motionOnly) delete snapshot.config;
  recipients.emit('state', {
    ...snapshot,
    code: record.code,
    action: record.action,
    roundRemainingMs: game.phase === 'round' ? Math.max(0, room.roundDue - now) : undefined,
    turnRemainingMs: ready(room) && game.phase === 'aim' ? Math.min(TURN_MS, Math.max(0, turnDeadline(room) - now)) : undefined,
    nextPens: game.phase === 'round' ? record.nextPens : undefined,
    roundReady: game.phase === 'round' ? record.roundReady : undefined,
    rematch: game.phase === 'won' ? record.rematch : undefined,
    ready: ready(room),
    names: Array.from({length: record.count}, (_, index) => record.seats[index]?.name ?? ''),
    connected: record.seats.map(connected),
    away: record.seats.map(seat => Boolean(io.sockets.sockets.get(seat.id)?.data.away)),
  });
}

function matchFrom(checkpoint) {
  const game = new Match(checkpoint.target, checkpoint.types, {scatter: true, ...checkpoint.config});
  game.restore(checkpoint);
  return game;
}

function newCheckpoint(target, types, config) {
  const game = new Match(target, types, {scatter: true, ...config});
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
    // Live drops play from the release; a saved flick resumes at its original match time.
    const steps = animateDrop ? 0 : Math.min(Math.floor(Math.max(0, age) / (DT * 1000)), 1200);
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

async function findRoom(code, {refresh = false, forceRead = false} = {}) {
  const previous = rooms.get(code);
  const active = previous && Date.now() - previous.record.savedAt <= ROOM_LIFETIME;
  if (active && !refresh && !forceRead) return previous;
  if (!durableRooms) return previous;
  const result = await loadRoomRecord(code, forceRead ? undefined : previous?.etag);
  if (!result) {
    // Only a saved closing record or expiry ends a live room. A missing response
    // during a refresh can be temporary and is not evidence that a player left.
    if (active) return previous;
    if (previous) removeRoom(previous, 'This room has expired.');
    return undefined;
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

function withRoom(code, operation, {retrySave = false} = {}) {
  return enqueue(code, async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const room = await findRoom(code, {forceRead: attempt > 0});
      if (!room) return missingRoom;
      try {
        return await operation(room, attempt > 0);
      } catch (error) {
        if (retrySave && attempt === 0 && error instanceof RoomStorageError) continue;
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
  if (process.env.VERCEL === '1' && !durableRooms) {
    return {error: 'Online rooms need a private storage connection. Solo and local play are available.'};
  }
  if (rooms.size >= 200) return {error: 'Server busy. Try again in a moment.'};
  for (const [key, options] of [['arena', arenas], ['surface', surfaces]]) {
    if (data[key] !== undefined && (typeof data[key] !== 'string' || !Object.hasOwn(options, data[key]))) {
      return {error: 'Choose a valid arena and tabletop surface.'};
    }
  }
  const config = matchConfig(data);
  await depart(socket, true);
  const count = [2, 3, 4].includes(data.count) ? data.count : 2;
  const target = [3, 5, 7].includes(data.target) ? data.target : 5;
  const seats = [makeSeat(socket, data, 0)];
  const types = [seats[0].pen, ...Array(count - 1).fill('classic')];
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = String(randomInt(1_000_000)).padStart(6, '0');
    if (rooms.has(code)) continue;
    const record = {
      code, count, seats, checkpoint: newCheckpoint(target, types, config),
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

function validDesk(data) {
  return typeof data?.arena === 'string' && Object.hasOwn(arenas, data.arena) &&
    typeof data?.surface === 'string' && Object.hasOwn(surfaces, data.surface);
}

async function joinRoom(socket, data) {
  const code = roomCode(data);
  if (!code) return {error: 'Enter a valid room code.'};
  if (socket.data.code && socket.data.code !== code) await depart(socket, true);
  return withRoom(code, async (room, retried) => {
    const {record} = room;
    const existingSeat = record.seats.findIndex(seat => seat.id === socket.id);
    if (existingSeat >= 0) {
      return retried ? attach(socket, room, existingSeat, false) : {error: 'You are already in this room.'};
    }
    if (data.watch || ready(room)) {
      const viewers = io.sockets.adapter.rooms.get(code)?.size ?? 0;
      if (viewers >= 32) return {error: 'This room has reached its spectator limit.'};
      return attach(socket, room, null, true);
    }
    const index = record.seats.length;
    const seats = [...record.seats, makeSeat(socket, data, index)];
    const types = record.checkpoint.types.slice();
    types[index] = seats[index].pen;
    const checkpoint = newCheckpoint(record.checkpoint.target, types, record.checkpoint.config);
    const updated = await commit(room, {
      seats, checkpoint, action: record.action + 1, playAt: seats.length === record.count ? Date.now() + 150 : null,
    });
    return attach(socket, updated, index, false);
  }, {retrySave: true});
}

async function resumeRoom(socket, data) {
  const code = roomCode(data);
  if (!code || typeof data.token !== 'string') return missingRoom;
  if (socket.data.code && socket.data.code !== code) await depart(socket, true);
  return withRoom(code, async room => {
    const {record} = room;
    const player = record.seats.findIndex(seat => seat.token === data.token);
    if (player < 0) return {error: 'This seat belongs to another player.', terminal: true};
    if (record.seats.some((seat, index) => index !== player && seat.id === socket.id)) {
      return {error: 'This tab already has a seat in the room.'};
    }
    if (record.seats[player].id === socket.id && record.pausedAt === undefined) return attach(socket, room, player, false);
    const replaced = io.sockets.sockets.get(record.seats[player].id);
    const seats = record.seats.map((seat, index) => index === player ?
      {...seat, id: socket.id, onlineUntil: Date.now() + CONNECTION_LEASE} : seat);
    const allConnected = seats.length === record.count && seats.every(connected);
    const turnDue = allConnected && record.pausedAt !== undefined && room.game.phase === 'aim'
      ? turnDeadline(room) : record.turnDue;
    const updated = await commit(room, {seats, turnDue, pausedAt: allConnected ? undefined : record.pausedAt});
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
      const pausedAt = ready(room) ? record.pausedAt ?? Date.now() : undefined;
      emitState(await commit(room, {seats, pausedAt}));
    }
  });
}

function currentPlayer(socket, room) {
  return room.record.seats.findIndex(seat => seat.id === socket.id);
}

async function submitShot(socket, data) {
  if (!socket.data.code || data.code !== socket.data.code || !Number.isSafeInteger(data.action)) return false;
  const code = socket.data.code;
  const now = performance.now();
  if (now - (socket.data.lastShotAttempt ?? -Infinity) < 100) return false;
  socket.data.lastShotAttempt = now;
  let preview;
  let accepted = false;
  try {
    accepted = await withRoom(code, async room => {
      const {game, record} = room;
      const player = currentPlayer(socket, room);
      const expectedAction = preview?.action ?? data?.action;
      if (socket.data.code !== code || expectedAction !== record.action ||
          !canPlay(room) || Date.now() >= turnDeadline(room) || !game.canShoot(player, data)) return false;
      const {dx, dz, offset} = data;
      const scale = Math.max(1, Math.hypot(dx, dz) / MAX_PULL);
      const flick = {turn: player, dx: dx / scale, dz: dz / scale, offset};
      const playAt = Date.now();
      if (!preview) {
        // Viewers can animate while storage commits; only the saved shot can change the match.
        preview = {...flick, code, action: record.action, id: randomBytes(8).toString('hex')};
        socket.to(code).emit('flick', preview);
      }
      const checkpoint = game.checkpoint();
      const updated = await commit(room, {checkpoint, action: record.action + 1, playAt, flick, turnDue: undefined});
      emitState(updated);
      return true;
    });
    return accepted;
  } finally {
    if (preview && accepted !== true) socket.to(code).emit('flick-cancel', preview.id);
  }
}

async function advanceRound(room, rematch) {
  const {record, game} = room;
  const nextGame = matchFrom(game.checkpoint());
  nextGame.next(rematch?.pens ?? record.nextPens, rematch?.config);
  const checkpoint = openingCheckpoint(nextGame);
  emitState(await commit(room, {
    checkpoint, action: record.action + 1, playAt: Date.now() + 150, flick: null,
    nextPens: undefined, roundReady: undefined, rematch: undefined, turnDue: undefined,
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
    if (player < 0 || !canPlay(room) || !room.game.canPlace || data.action !== room.record.action || Date.now() >= due) return false;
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

async function prepareRematch(socket, data) {
  const code = socket.data.code;
  if (!code || data.code !== code || validPen(data.pen) !== data.pen || typeof data.pen !== 'string') return false;
  return withRoom(code, async room => {
    const {record, game} = room;
    const player = currentPlayer(socket, room);
    if (socket.data.code !== code || data.action !== record.action || player < 0 ||
        !canPlay(room) || game.phase !== 'won' || record.rematch?.ready[player]) return false;
    if (player === 0 && !validDesk(data.config)) return false;
    if (player !== 0 && (!record.rematch || data.config !== undefined)) return false;
    const rematch = {
      config: player === 0 ? matchConfig(data.config) : record.rematch.config,
      pens: (record.rematch?.pens ?? game.types).slice(),
      ready: record.rematch?.ready.slice() ?? game.types.map(() => false),
    };
    rematch.pens[player] = data.pen;
    rematch.ready[player] = true;
    if (rematch.ready.every(Boolean)) await advanceRound(room, rematch);
    else emitState(await commit(room, {rematch}));
    return true;
  });
}

function reportRoomError(error, acknowledge) {
  const cause = error?.cause ?? error;
  const status = /Failed to fetch blob: (\d{3})\b/.exec(cause?.message)?.[1];
  console.error('Pen Fight room operation failed:', cause?.constructor?.name, status ?? cause?.cause?.code ?? '');
  const storage = error instanceof RoomStorageError || error instanceof RoomConflict;
  const reason = error instanceof RoomConflict ? error.message : error instanceof RoomStorageError
    ? error.message === 'Room lookup failed' ? 'storage-read' : 'storage-write' : undefined;
  acknowledge?.({error: storage ? 'Room storage is temporarily unavailable. Please try again.' :
    'The room could not be updated. Please try again.', reason});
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
  handleGameRequest(socket, 'room-settings', async (socket, data) => {
    const now = performance.now();
    if (now - (socket.data.lastRoomLookup ?? -Infinity) < 250) return {error: 'Try again in a moment.'};
    socket.data.lastRoomLookup = now;
    const code = roomCode(data);
    const room = code && await enqueue(code, () => findRoom(code));
    return room ? {config: room.game.config, target: room.game.target, count: room.record.count} :
      {error: 'This room is unavailable.'};
  }, {roomSetup: true});
  socket.on('presence', (data, acknowledge) => {
    const away = typeof data === 'boolean' ? data : data?.away;
    const room = rooms.get(socket.data.code);
    if (room && currentPlayer(socket, room) >= 0 && typeof away === 'boolean' && socket.data.away !== away) {
      socket.data.away = away;
      if (away) socket.to(room.record.code).emit('aim', null);
      emitState(room);
    }
    if (typeof acknowledge === 'function') acknowledge(Boolean(room && currentPlayer(socket, room) >= 0));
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
  handleGameRequest(socket, 'rematch', prepareRematch);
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
    const updated = await findRoom(code, {refresh: true});
    if (updated) updated.refreshFailures = 0;
    if (updated && updated !== previous) emitState(updated);
  }).catch(error => {
    room.refreshFailures = (room.refreshFailures ?? 0) + 1;
    room.nextRefresh = Date.now() + Math.min(12_000, refreshInterval(room.record) * 2 ** room.refreshFailures);
    reportRoomError(error);
  });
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
          canPlay(room) && !roomQueues.has(record.code)) {
        room.timeoutRetryAt = now + 1000;
        void withRoom(record.code, current => {
          if (current.record.action !== record.action || current.game.phase !== 'aim' ||
              !canPlay(current) || Date.now() < turnDeadline(current)) return;
          return saveTurnChange(current, match => match.expireTurn(), Date.now() + TURN_MS);
        }).catch(reportRoomError);
      }
      continue;
    }
    if (game.phase === 'round') {
      room.roundDue ??= now + ROUND_RESULT_MS;
      const allReady = record.roundReady?.every(Boolean);
      if (now >= (room.nextAdvanceAttempt ?? (allReady ? 0 : room.roundDue)) && canPlay(room) && !roomQueues.has(record.code)) {
        room.nextAdvanceAttempt = now + ROUND_RESULT_MS;
        void withRoom(record.code, current => {
          if (current.record.action === record.action && current.game.phase === 'round' && canPlay(current)) {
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
    else if (ticks % 4 === 0) emitState(room, io.to(record.code).volatile, true);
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
