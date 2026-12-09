import express from 'express';
import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Server} from 'socket.io';
import {Match} from './physics.js';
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
let gameLoop;

app.use(express.static('public'));
app.use('/vendor/three', express.static('node_modules/three/build'));
app.use('/vendor/addons', express.static('node_modules/three/examples/jsm'));
app.get('/health', (_, response) => response.json({ok: true}));

function playerName(value) {
  return typeof value === 'string' ? value.trim().slice(0, 18) : '';
}

function isReady(room) {
  return room.local || room.solo || room.ids.length === 2;
}

function broadcast(room) {
  io.to(room.code).emit('state', {
    ...room.game.state(),
    ready: isReady(room),
    names: room.names,
    solo: room.solo,
  });
}

function leave(socket) {
  const code = socket.data.code;
  const room = rooms.get(code);
  if (!room) return;
  room.game.dispose();
  rooms.delete(code);
  if (rooms.size === 0) {
    clearInterval(gameLoop);
    gameLoop = undefined;
  }
  for (const id of room.ids) {
    const player = io.sockets.sockets.get(id);
    if (!player) continue;
    player.leave(code);
    player.data.code = null;
    if (player !== socket) player.emit('ended', 'Your rival left the match.');
  }
  socket.data.code = null;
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
    names: [playerName(data.name) || 'Player 1', opponent],
    game: new Match(target, [validPen(data.pen), validPen(data.otherPen)]),
    botDue: 0,
  };

  rooms.set(code, room);
  gameLoop ??= setInterval(tickRooms, 1000 / 120);
  socket.data.code = code;
  socket.join(code);
  acknowledge({code, player: 0, local, solo});
  broadcast(room);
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
  room.names[1] = playerName(data.name) || 'Player 2';
  socket.data.code = code;
  socket.join(code);
  acknowledge({code, player: 1, local: false, solo: false});
  broadcast(room);
}

function shootAsBot(room) {
  const game = room.game;
  if (!room.solo || game.phase !== 'aim' || game.turn !== 1) {
    room.botDue = 0;
    return;
  }
  const now = Date.now();
  if (!room.botDue) {
    room.botDue = now + 950;
    return;
  }
  if (now < room.botDue) return;

  const rival = game.pens[0].translation();
  const pen = game.pens[1].translation();
  const dx = rival.x - pen.x;
  const dz = rival.z - pen.z;
  const distance = Math.hypot(dx, dz);
  const angle = Math.atan2(dz, dx) + (Math.random() - .5) * .11;
  const power = Math.min(1.5, .46 + distance * .25);
  game.shot(1, {dx: Math.cos(angle) * power, dz: Math.sin(angle) * power, offset: 0});
  room.botDue = 0;
}

io.on('connection', socket => {
  socket.on('create', (data, acknowledge) => createRoom(socket, data || {}, acknowledge));
  socket.on('join', (data, acknowledge) => joinRoom(socket, data || {}, acknowledge));
  socket.on('shot', data => {
    const room = rooms.get(socket.data.code);
    if (!room || !isReady(room)) return;
    const player = room.local ? room.game.turn : room.ids.indexOf(socket.id);
    room.game.shot(player, data);
  });
  socket.on('next', () => {
    const room = rooms.get(socket.data.code);
    if (room && isReady(room) && room.game.next()) broadcast(room);
  });
  socket.on('leave', () => leave(socket));
  socket.on('disconnect', () => leave(socket));
});

let ticks = 0;
function tickRooms() {
  ticks++;
  for (const room of rooms.values()) {
    if (!isReady(room)) continue;
    shootAsBot(room);
    const sounds = room.game.tick();
    if (sounds?.length) io.to(room.code).emit('pen-sounds', sounds);
    if (ticks % 4 === 0) broadcast(room);
  }
}

export function attachGameServer(options) {
  io.attach(http, options);
  return http;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  attachGameServer().listen(process.env.PORT || 3000, '0.0.0.0');
}
