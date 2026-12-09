import express from 'express';
import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Server} from 'socket.io';
import {Match} from './physics.js';
import {MAX_PULL} from './public/arena-config.js';
import {validPen} from './public/profiles.js';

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
const reconnectGrace = 120_000;
let gameLoop;

app.use(express.static('public'));
app.use('/vendor/three', express.static('node_modules/three/build'));
app.use('/vendor/addons', express.static('node_modules/three/examples/jsm'));
app.use('/vendor/rapier', express.static('node_modules/@dimforge/rapier3d-compat'));
app.get('/health', (_, response) => response.json({ok: true}));

function playerName(value) {
  return typeof value === 'string' ? value.trim().slice(0, 18) : '';
}

function isReady(room) {
  return room.local || room.solo || room.ids.length === 2;
}

function canPlay(room) {
  return isReady(room) && room.ids.every(Boolean);
}

function broadcast(room, transient = false) {
  const recipients = io.to(room.code);
  (transient ? recipients.volatile : recipients).emit('state', {
    ...room.game.state(),
    ready: isReady(room),
    names: room.names,
    solo: room.solo,
    connected: room.ids.map(Boolean),
    away: room.away,
  });
}

function leave(socket) {
  const room = rooms.get(socket.data.code);
  if (room) closeRoom(room, 'Your rival left the match.', socket.id);
}

function closeRoom(room, message, leavingId) {
  room.game.dispose();
  rooms.delete(room.code);
  room.expiry.forEach(clearTimeout);
  if (rooms.size === 0) {
    clearInterval(gameLoop);
    gameLoop = undefined;
  }
  for (const id of room.ids) {
    const player = io.sockets.sockets.get(id);
    if (!player) continue;
    player.leave(room.code);
    player.data.code = null;
    if (id !== leavingId) player.emit('ended', message);
  }
}

function disconnect(socket) {
  const room = rooms.get(socket.data.code);
  const player = room?.ids.indexOf(socket.id);
  if (!room || player < 0) return;
  if (room.local || room.solo) {
    closeRoom(room);
    return;
  }
  room.ids[player] = null;
  room.away[player] = false;
  room.expiry[player] = setTimeout(() => closeRoom(room, 'Your rival did not reconnect. The room expired.'), reconnectGrace);
  room.expiry[player].unref();
  broadcast(room);
}

function attachPlayer(room, socket, player, acknowledge) {
  socket.data.code = room.code;
  socket.join(room.code);
  acknowledge({code: room.code, player, local: room.local, solo: room.solo, token: room.tokens[player]});
  broadcast(room);
}

function resumeRoom(socket, data, acknowledge) {
  if (typeof acknowledge !== 'function') return;
  const room = rooms.get(data?.code);
  const player = typeof data?.token === 'string' ? room?.tokens.indexOf(data.token) : -1;
  if (!room || player < 0) return acknowledge({error: 'This room has expired. Create a new room and copy a new invite.'});
  if (room.ids.includes(socket.id) && room.ids[player] !== socket.id) {
    return acknowledge({error: 'This tab already has a seat in the room.'});
  }
  if (socket.data.code && socket.data.code !== room.code) leave(socket);
  const previous = io.sockets.sockets.get(room.ids[player]);
  if (previous && previous !== socket) {
    previous.leave(room.code);
    previous.data.code = null;
    previous.emit('ended', 'This room was reopened in another tab.');
  }
  clearTimeout(room.expiry[player]);
  room.ids[player] = socket.id;
  room.away[player] = false;
  attachPlayer(room, socket, player, acknowledge);
}

function createRoom(socket, data, acknowledge) {
  if (typeof acknowledge !== 'function') return;
  leave(socket);
  if (rooms.size >= 200) return acknowledge({error: 'Server busy. Try again in a moment.'});
  let code;
  do {
    code = randomBytes(3).toString('hex').toUpperCase();
  } while (rooms.has(code));

  const solo = data.solo === true;
  const local = !solo && data.local === true;
  const target = [3, 5, 7].includes(data.target) ? data.target : 5;
  let opponent = 'Waiting…';
  if (solo) opponent = 'Desk Rook';
  else if (local) opponent = playerName(data.other) || 'Player 2';
  const room = {
    code,
    local,
    solo,
    ids: [socket.id],
    tokens: [randomBytes(24).toString('base64url')],
    expiry: [],
    away: [false],
    names: [playerName(data.name) || 'Player 1', opponent],
    game: new Match(target, [validPen(data.pen), validPen(data.otherPen)]),
  };

  rooms.set(code, room);
  gameLoop ??= setInterval(tickRooms, 1000 / 120);
  attachPlayer(room, socket, 0, acknowledge);
}

function joinRoom(socket, data, acknowledge) {
  if (typeof acknowledge !== 'function') return;
  const code = typeof data.code === 'string' ? data.code.trim().toUpperCase() : '';
  const room = rooms.get(code);
  if (!room || isReady(room) || room.ids.includes(socket.id)) {
    return acknowledge({error: 'Room unavailable. Check the code or ask for a new invite.'});
  }

  leave(socket);
  room.game.types[1] = validPen(data.pen);
  room.game.reset();
  room.ids.push(socket.id);
  room.tokens.push(randomBytes(24).toString('base64url'));
  room.away.push(false);
  room.names[1] = playerName(data.name) || 'Player 2';
  attachPlayer(room, socket, 1, acknowledge);
}

io.on('connection', socket => {
  socket.on('create', (data, acknowledge) => createRoom(socket, data || {}, acknowledge));
  socket.on('join', (data, acknowledge) => joinRoom(socket, data || {}, acknowledge));
  socket.on('resume', (data, acknowledge) => resumeRoom(socket, data, acknowledge));
  socket.on('presence', (away, acknowledge) => {
    const room = rooms.get(socket.data.code);
    const player = room?.ids.indexOf(socket.id);
    if (room && player >= 0 && typeof away === 'boolean' && room.away[player] !== away) {
      room.away[player] = away;
      if (away) socket.to(room.code).emit('aim', null);
      broadcast(room);
    }
    if (typeof acknowledge === 'function') acknowledge();
  });
  socket.on('aim', data => {
    const room = rooms.get(socket.data.code);
    const player = room?.ids.indexOf(socket.id);
    if (!room || !canPlay(room) || room.away[player] || room.game.turn !== player || room.game.phase !== 'aim') return;
    if (data === null) return socket.to(room.code).emit('aim', null);
    const {dx, dz} = data ?? {};
    if (![dx, dz].every(Number.isFinite) || Math.hypot(dx, dz) > MAX_PULL + .001) return;
    const now = performance.now();
    if (now - (socket.data.lastAim ?? -Infinity) < 45) return;
    socket.data.lastAim = now;
    socket.to(room.code).volatile.emit('aim', {dx, dz});
  });
  socket.on('shot', (data, acknowledge) => {
    const room = rooms.get(socket.data.code);
    const accepted = Boolean(room && canPlay(room) &&
      room.game.shot(room.local ? room.game.turn : room.ids.indexOf(socket.id), data));
    if (accepted) {
      socket.to(room.code).emit('flick', {turn: room.game.turn, dx: data.dx, dz: data.dz, offset: data.offset});
      broadcast(room);
    }
    if (typeof acknowledge === 'function') acknowledge(accepted);
  });
  socket.on('next', () => {
    const room = rooms.get(socket.data.code);
    if (room && canPlay(room) && room.game.next()) broadcast(room);
  });
  socket.on('leave', () => leave(socket));
  socket.on('disconnect', () => disconnect(socket));
});

let ticks = 0;
function tickRooms() {
  ticks++;
  for (const room of rooms.values()) {
    if (!isReady(room)) continue;
    const previousPhase = room.game.phase;
    if (room.solo) room.game.tickBot(performance.now());
    const sounds = room.game.tick();
    if (sounds?.length) io.to(room.code).emit('pen-sounds', sounds);
    if (room.game.phase !== previousPhase) broadcast(room);
    else if (room.game.phase === 'moving' && ticks % 4 === 0) broadcast(room, true);
  }
}

export function attachGameServer(options) {
  io.attach(http, options);
  return http;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  attachGameServer().listen(process.env.PORT || 3000, '0.0.0.0');
}
