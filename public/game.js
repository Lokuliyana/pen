import {profiles} from './profiles.js';
import {DESK_WIDTH, MIN_PULL, MAX_PULL} from './arena-config.js';
import {classroomSounds} from './sounds.js';
import {GAME_SERVER_URL, GAME_SOCKET_OPTIONS} from './deployment.js';
import {DEFAULT_CAMERA_VIEW} from './cameras.js';

const get = id => document.getElementById(id);
const roomInputBoxes = [...get('room-input-boxes').children];
const socket = io(GAME_SERVER_URL, {...GAME_SOCKET_OPTIONS, autoConnect: false});
const controls = get('instructions');
const cameraPicker = get('camera-views');
const cameraButtons = [...cameraPicker.querySelectorAll('[data-camera-view]')];
const defaultCameraButton = cameraButtons.find(button => button.dataset.cameraView === DEFAULT_CAMERA_VIEW);
const screens = ['title', 'online', 'garage', 'game'];
const roster = {
  classic: {name: 'Classic', style: 'All-rounder', color: '#254f97', description: 'A balanced flick with predictable movement.'},
  heavy: {name: 'Heavy', style: 'Power class', color: '#a43731', description: 'Slower to launch and harder for rivals to knock away.'},
  grip: {name: 'Grip', style: 'Control class', color: '#366b5b', description: 'Stops quickly for short, deliberate flicks.'},
  slim: {name: 'Slim', style: 'Speed class', color: '#674a86', description: 'Flicks fast and slides far, but is easier to knock off.'},
};
const types = Object.keys(roster);
const names = ['', '', '', ''];
const chosen = ['classic', 'slim', 'grip', 'heavy'];
const teamInk = ['var(--blue)', 'var(--red)', '#35674d', '#78528b'];
const gameModes = {solo: 'Solo versus CPU', local: 'Local versus', create: 'Host private room', join: 'Join private room'};
let currentScreen = 'title';
let mode = 'solo';
let seat = 0;
const selectedPlayerCount = () => Number(document.querySelector('[name=players]:checked').value);
let preview;
let previewUnavailable = false;
let graphics;
let arena;
let session;
let state;
let browserMatch;
let browserSimulation;
let onlineFlick;
let savedRoom;
let reconnecting = false;
let roomResume;
let roomToJoin = '';
let resumeFailures = 0;
let sentAimAt = -Infinity;
let sharedAim = false;
let queuedAim;
let aimSendTimer;
let rivalAim;
const roomStorageKey = 'pen-fight-room';
const roomCodePattern = /^(?:[a-f0-9]{6}|[a-f0-9]{12})$/i;
const shortRoomCode = /^[0-9]{6}$/;
let drag;
let keyboardAim;
let pending = false;
let requestId = 0;
let readyMarkup = '';
let notificationTimer;
let rematchPending = false;
const sound = classroomSounds();

function updateSoundButton() {
  get('sound').textContent = sound.enabled ? 'Sound on' : 'Sound off';
  get('sound').setAttribute('aria-pressed', String(sound.enabled));
}

function unlockSound() {
  return sound.unlock().catch(() => {
    sound.setEnabled(false);
    updateSoundButton();
    notify('Audio is unavailable in this browser.');
  });
}

function show(screen, focus = true) {
  currentScreen = screen;
  get('app').dataset.screen = screen;
  for (const id of screens) get(id).hidden = id !== screen;
  if (screen === 'online') socket.connect();
  window.scrollTo(0, 0);
  if (focus && screen === 'title') get('title').querySelector('button').focus({preventScroll: true});
}

function notify(message) {
  clearTimeout(notificationTimer);
  const notice = get('notification');
  notice.textContent = message;
  notice.hidden = false;
  notificationTimer = setTimeout(() => { notice.hidden = true; }, 5000);
}

function setupError(message = '') {
  get('setup-error').textContent = message;
  get('setup-error').hidden = !message;
}

function setReadyLabel(label) {
  const arrow = get('ready').querySelector('span');
  get('ready').replaceChildren(document.createTextNode(label + ' '), arrow);
}

function stat(label, score) {
  const item = document.createElement('div');
  item.className = 'stat';
  const meter = document.createElement('span');
  meter.className = 'stat-track';
  const fill = document.createElement('span');
  fill.style.width = score * 10 + '%';
  fill.style.setProperty('--segment', 100 / score + '%');
  meter.append(fill);
  item.append(label, meter, String(score).padStart(2, '0'));
  return item;
}

function loadGraphics() {
  const lightweight = matchMedia('(max-width: 700px), (pointer: coarse)').matches || !window.WebGL2RenderingContext;
  graphics ??= lightweight ? import('./light-stage.js') : import('./stage.js');
  return graphics;
}

function loadSimulation() {
  browserSimulation ??= import('./browser-match.js').catch(() => {
    browserSimulation = undefined;
    return null;
  });
  return browserSimulation;
}

async function prepareArena() {
  if (arena) return true;
  const input = {
    pointerdown: startDrag,
    pointermove: moveDrag,
    pointerup: finishDrag,
    pointercancel: clearAim,
    lostpointercapture: clearAim,
  };
  try {
    const {createArena} = await loadGraphics();
    arena ??= createArena(get('arena'), input);
  } catch {
    try {
      graphics = import('./light-stage.js');
      const {createArena} = await graphics;
      arena ??= createArena(get('arena'), input);
    } catch {
      graphics = undefined;
      return false;
    }
  }
  return true;
}

function waitForConnection() {
  if (socket.connected) return Promise.resolve(true);
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      socket.off('connect', online);
      resolve(false);
    }, 5500);
    function online() {
      clearTimeout(timer);
      resolve(true);
    }
    socket.once('connect', online);
    socket.connect();
  });
}

function select(type, feedback = true) {
  const pen = roster[type];
  const spec = profiles[type];
  chosen[seat] = type;
  get('garage').style.setProperty('--pen-color', pen.color);
  get('pen-class').textContent = pen.style;
  get('pen-title').textContent = pen.name;
  get('pen-description').textContent = pen.description;
  get('model-index').textContent = String(types.indexOf(type) + 1).padStart(2, '0') + ' / 04';
  get('pen-stats').replaceChildren(
    stat('Mass', Math.round(spec.mass / .021)),
    stat('Grip', Math.round(spec.friction / .078)),
    stat('Rebound', Math.round(spec.bounce / .032))
  );
  for (const button of get('pen-roster').children) button.setAttribute('aria-pressed', String(button.dataset.pen === type));
  const previewHost = get('preview');
  previewHost.setAttribute('aria-label', pen.name + ' pen 3D preview');
  if (!previewUnavailable) {
    void loadGraphics().then(({createPreview}) => {
      if (currentScreen !== 'garage' || chosen[seat] !== type) return;
      preview ??= createPreview(previewHost);
      return preview.select(type, pen.color);
    }).catch(() => {
      previewUnavailable = true;
      get('preview-hint').textContent = '3D preview unavailable';
    });
  }
  if (feedback) void sound.play('tap');
}

function openGarage(nextMode, nextSeat = 0) {
  if (nextMode === 'create' || nextMode === 'join') socket.connect();
  mode = nextMode;
  seat = nextSeat;
  show('garage');
  get('mode-label').textContent = gameModes[mode] + (mode === 'local' ? ' / Player ' + (seat + 1) : '');
  get('garage-back').textContent = seat ? '← Player ' + seat : mode === 'create' || mode === 'join' ? '← Online room' : '← Main menu';
  get('player-name').value = names[seat];
  get('player-name').placeholder = 'Player ' + (mode === 'join' ? 2 : seat + 1);
  get('name-label').textContent = mode === 'local' ? 'Player ' + (seat + 1) + ' name' : 'Player name';
  get('match-length').hidden = mode === 'join' || seat > 0;
  get('player-count').hidden = !(mode === 'create' || (mode === 'local' && seat === 0));
  get('watch').hidden = mode !== 'join';
  setGarageAction();
  setupError();
  select(chosen[seat], false);
  get('pen-roster').querySelector('[aria-pressed=true]').focus({preventScroll: true});
}

function setGarageAction() {
  const nextSeat = mode === 'local' && seat + 1 < selectedPlayerCount();
  setReadyLabel(nextSeat ? 'Lock in / Player ' + (seat + 2) :
    mode === 'join' ? 'Join match' : mode === 'create' ? 'Open room' : 'Enter arena');
}

get('player-count').addEventListener('change', setGarageAction);

for (const [type, pen] of Object.entries(roster)) {
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.pen = type;
  button.style.setProperty('--choice', pen.color);
  const silhouette = document.createElement('span');
  silhouette.className = 'pen-icon';
  silhouette.setAttribute('aria-hidden', 'true');
  const content = document.createElement('span');
  const name = document.createElement('strong');
  name.textContent = pen.name;
  const style = document.createElement('small');
  style.textContent = pen.style;
  content.append(name, style);
  button.append(silhouette, content);
  button.onclick = () => select(type);
  get('pen-roster').append(button);
}
get('pen-roster').addEventListener('keydown', event => {
  if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  event.preventDefault();
  const next = (types.indexOf(chosen[seat]) + (event.key === 'ArrowRight' ? 1 : -1) + types.length) % types.length;
  select(types[next]);
  get('pen-roster').children[next].focus();
});

function cancelSetup() {
  if (!pending) return;
  requestId++;
  pending = false;
  get('ready').disabled = false;
}

async function enterMatch(watch = false) {
  if (pending) return;
  void unlockSound();
  names[seat] = get('player-name').value.trim();
  const count = ['create', 'local'].includes(mode) ? selectedPlayerCount() : 2;
  if (mode === 'local' && seat + 1 < count) {
    openGarage('local', seat + 1);
    return;
  }
  const inBrowser = mode === 'solo' || mode === 'local';
  const joining = mode === 'join';
  const opponent = mode === 'solo' ? types[(types.indexOf(chosen[0]) + 1) % types.length] : chosen[1];
  const data = {
    name: names[0],
    pen: chosen[0],
    other: names[1],
    otherPen: opponent,
    names: names.slice(0, count),
    pens: mode === 'solo' ? [chosen[0], opponent] : chosen.slice(0, count),
    count,
    scatter: true,
    watch,
    target: Number(document.querySelector('[name=target]:checked').value),
    local: mode === 'local',
    solo: mode === 'solo',
    code: roomToJoin,
  };
  setupError();
  pending = true;
  get('ready').disabled = true;
  const attempt = ++requestId;
  const [arenaReady, simulation, connected] = await Promise.all([
    prepareArena(),
    inBrowser ? loadSimulation() : null,
    inBrowser || waitForConnection(),
  ]);
  if (attempt !== requestId) return;
  if (!arenaReady || !connected) {
    cancelSetup();
    setupError(arenaReady ? 'Could not connect. Try again.' : 'Graphics could not start. Try again.');
    return;
  }
  if (inBrowser) {
    cancelSetup();
    if (!simulation) {
      setupError('Could not load the match. Return to the menu and try again.');
      return;
    }
    startMatch({player: 0, local: data.local, solo: data.solo});
    browserMatch = simulation.createBrowserMatch(data, receiveState, playPenSounds);
    browserMatch.start();
    return;
  }
  socket.timeout(7500).emit(joining ? 'join' : 'create', data, (error, response) => {
    if (attempt !== requestId) {
      if (!error && response?.code) socket.emit('leave');
      return;
    }
    pending = false;
    get('ready').disabled = false;
    if (error || response?.error) {
      setupError(error ? 'The server took too long to respond. Try again.' : response.error);
      return;
    }
    startMatch(response);
    if (response.spectator && !watch) notify('All player seats are filled. You joined as a spectator.');
  });
}

function startMatch(response) {
  session = response;
  get('view-mode').hidden = !response.spectator;
  if (response.token) storeRoom(response);
  show('game', false);
  if (response.code) void loadSimulation();
  if (response.token) sendPresence();
}

function leaveMatch(destination = 'title', message) {
  sound.clear();
  if (session?.code && socket.connected) socket.emit('leave');
  if (session?.code || reconnecting) storeRoom();
  roomResume = undefined;
  resumeFailures = 0;
  reconnecting = false;
  get('reconnecting').hidden = true;
  browserMatch?.dispose();
  browserMatch = undefined;
  clearOnlineFlick();
  clearRivalAim();
  cancelSetup();
  session = undefined;
  state = undefined;
  readyMarkup = '';
  rematchPending = false;
  if (cameraPicker.open) cameraPicker.close();
  arena?.resetView();
  selectCamera(defaultCameraButton);
  if (document.fullscreenElement === get('app')) void document.exitFullscreen().catch(() => {});
  for (const id of ['lobby', 'result']) get(id).hidden = true;
  clearAim();
  show(destination);
  if (message) notify(message);
}

function setPower(value) {
  const power = Math.min(1, value);
  const meter = get('power');
  meter.value = power;
  get('power-text').value = Math.round(power * 100) + '%';
  const panel = meter.closest('.power');
  panel.style.setProperty('--player-ink', teamInk[state?.turn] ?? teamInk[0]);
  panel.dataset.maxed = String(power === 1);
}

function clearAim() {
  drag = undefined;
  keyboardAim = undefined;
  arena?.clearAim();
  setPower(0);
  clearTimeout(aimSendTimer);
  aimSendTimer = undefined;
  queuedAim = undefined;
  if (sharedAim && socket.connected) socket.emit('aim', null);
  sentAimAt = -Infinity;
  sharedAim = false;
}

function canAim() {
  return session && !session.spectator && !onlineFlick && state?.ready && state.phase === 'aim' &&
    playersConnected() &&
    !controls.open && !cameraPicker.open && (session.local || state.turn === session.player);
}

function playersConnected() {
  return !session?.code || (socket.connected && !reconnecting && !state?.connected?.includes(false));
}

function shareAim(dx, dz) {
  if (!session?.code || !socket.connected) return;
  const scale = Math.max(1, Math.hypot(dx, dz) / MAX_PULL);
  queuedAim = {dx: dx / scale, dz: dz / scale};
  if (aimSendTimer !== undefined) return;
  const delay = 55 - (performance.now() - sentAimAt);
  if (delay <= 0) flushAim();
  else aimSendTimer = setTimeout(flushAim, Math.ceil(delay));
}

function flushAim() {
  aimSendTimer = undefined;
  if (!queuedAim || !socket.connected) return;
  sentAimAt = performance.now();
  sharedAim = true;
  socket.volatile.emit('aim', queuedAim);
  queuedAim = undefined;
}

function clearRivalAim() {
  if (!rivalAim) return;
  rivalAim = undefined;
  arena?.clearAim();
  setPower(0);
}

function startDrag(event) {
  if (event.button !== 0 || drag || !canAim()) return;
  const point = arena.point(event);
  if (!point) return;
  const pose = state.pens[state.turn];
  const {x, y, z, w} = pose.q;
  const ax = 1 - 2 * (y * y + z * z);
  const ay = 2 * (x * y + w * z);
  const az = 2 * (x * z - w * y);
  const dx = point.x - pose.p.x;
  const dy = point.y - pose.p.y;
  const dz = point.z - pose.p.z;
  const half = profiles[state.types[state.turn]].length / 2;
  const offset = Math.max(-half, Math.min(half, dx * ax + dy * ay + dz * az));
  const grabRadius = event.pointerType === 'touch' ? .46 : .34;
  if (Math.hypot(dx - ax * offset, dy - ay * offset, dz - az * offset) > grabRadius) return;
  clearAim();
  drag = {point, offset, pointer: event.pointerId};
  arena.holdAim();
  shareAim(0, 0);
  arena.canvas.setPointerCapture(event.pointerId);
}

function moveDrag(event) {
  if (drag?.pointer !== event.pointerId) return;
  const point = arena.point(event);
  if (!point) return;
  const dx = drag.point.x - point.x;
  const dz = drag.point.z - point.z;
  setPower(Math.hypot(dx, dz) / MAX_PULL);
  arena.aim(drag.point, dx, dz, state.turn);
  shareAim(dx, dz);
}

function shoot(dx, dz, offset) {
  const valid = canAim() && Math.hypot(dx, dz) >= MIN_PULL;
  clearAim();
  if (!valid) return;
  const shot = {dx, dz, offset};
  if (browserMatch) browserMatch.shot(shot);
  else shootOnline(shot);
}

function clearOnlineFlick() {
  onlineFlick?.stop?.();
  onlineFlick = undefined;
}

function shootOnline(shot) {
  const flick = onlineFlick = {turn: state.turn};
  const player = session.player;
  socket.timeout(2500).emit('shot', shot, (error, accepted) => {
    if (onlineFlick !== flick || (!error && accepted) || state.phase === 'moving') return;
    clearOnlineFlick();
    arena.update(state, player);
    refreshHud(state);
    notify(error ? 'The server did not respond. Try the flick again.' : 'The flick was not accepted. Try again.');
  });
  showFlickPreview(flick, shot);
}

function showFlickPreview(flick, shot) {
  const initialState = state;
  const player = session.spectator ? state.turn : session.player;
  void browserSimulation?.then(simulation => {
    if (onlineFlick !== flick || state.turn !== flick.turn) return;
    flick.stop = simulation?.previewFlick(initialState, shot, next => {
      arena.update(next, player);
      refreshHud(next);
    });
  });
}

function finishDrag(event) {
  if (drag?.pointer !== event.pointerId) return;
  const point = arena.point(event);
  if (point) shoot(drag.point.x - point.x, drag.point.z - point.z, drag.offset);
  else clearAim();
}

function showResult(next, previous) {
  const done = next.phase === 'won';
  let winner = next.score.findIndex((score, index) => score > previous.score[index]);
  if (winner < 0 && next.result?.endsWith('scores')) winner = Number(next.result[7]) - 1;
  if (done) winner = next.score.findIndex(score => score >= next.target);
  const winnerName = next.names[winner];
  const wonHere = session.local || session.player === winner;
  get('result-label').textContent = done ? 'Match complete' : 'Round ' + next.round + ' complete';
  get('result-title').textContent = done ?
    (session.local || session.spectator ? winnerName + ' wins' : wonHere ? 'Victory' : 'Defeat') :
    (winnerName ? winnerName + ' scores' : 'No points');
  get('result-description').textContent = done ? winnerName + ' takes the duel.' :
    (winnerName ? (next.points || 1) + ((next.points || 1) === 1 ? ' point. ' : ' points. ') : '') +
    'All pens return for the next round.';
  get('result-score').textContent = next.score.join('  /  ');
  get('result').style.setProperty('--winner', teamInk[winner] ?? teamInk[0]);
  get('next').firstChild.textContent = done ? 'Rematch ' : 'Next round ';
  get('next').hidden = Boolean(session.spectator);
  get('next').disabled = false;
  rematchPending = false;
  get('result').hidden = false;
  (session.spectator ? get('result-exit') : get('next')).focus({preventScroll: true});
}

function refreshHud(next) {
  const markup = JSON.stringify([next.phase, next.turn, next.round, next.score, next.target, next.names,
    next.types, next.ready, next.connected, next.away, next.fallen, Boolean(rivalAim)]);
  if (markup === readyMarkup) return;
  readyMarkup = markup;
  get('game').dataset.players = next.types.length;
  for (const [index, id] of ['left', 'right', 'third', 'fourth'].entries()) {
    const tile = get(id);
    tile.hidden = index >= next.types.length;
    if (tile.hidden) continue;
    tile.dataset.active = String(next.phase === 'aim' && next.ready && next.turn === index);
    tile.dataset.fallen = String(Boolean(next.fallen?.[index]));
    tile.querySelector('strong').textContent = next.names[index] || 'Open seat';
    const penName = roster[next.types[index]].name;
    tile.querySelector('.loadout').textContent = next.fallen?.[index] ? 'Out this round' : next.solo && index === 1 ? penName + ' / CPU' : penName;
    tile.querySelector('b').textContent = next.score[index];
  }
  get('round').textContent = 'ROUND ' + String(next.round).padStart(2, '0');
  get('goal').textContent = 'FIRST TO ' + next.target;
  const status = get('status');
  status.style.setProperty('--turn-color', teamInk[next.turn]);
  let label = 'Pens in motion';
  let hint = 'Watch the desk edge.';
  if (!next.ready) {
    label = 'Waiting for players';
    hint = session.spectator ? 'Watching this room.' : 'Share your private room to start.';
  } else if (next.phase === 'drop') {
    label = 'Pens dropping';
    hint = 'Get ready to flick.';
  } else if (next.connected?.includes(false)) {
    label = 'Rival reconnecting';
    hint = 'Your match will resume when they return.';
  } else if (next.phase === 'aim') {
    const yourTurn = session.local || session.player === next.turn;
    const rivalAway = yourTurn ? next.away?.some((away, index) => index !== session.player && away) : next.away?.[next.turn];
    label = session.local ? next.names[next.turn] + ' to flick' : yourTurn ? 'Your turn' :
      next.names[next.turn] + (rivalAim ? ' is aiming' : rivalAway ? ' is away' : ' to flick');
    hint = rivalAim ? 'Watch your rival line up the shot.' : yourTurn ?
      (rivalAway ? 'Your rival switched away from the game.' : 'Drag back and release. Use the ends for spin.') :
      'Wait for your rival to flick.';
  } else if (next.phase === 'round' || next.phase === 'won') {
    label = next.phase === 'won' ? 'Match complete' : 'Round complete';
    hint = 'Check the result to continue.';
  }
  status.textContent = label;
  get('shot-hint').textContent = hint;
}

function receiveState(next) {
  if (!session || !arena) return;
  const previous = state;
  state = next;
  if (next.phase !== 'aim' || previous?.turn !== next.turn || !playersConnected() || next.away?.[next.turn]) {
    clearRivalAim();
  }
  if (onlineFlick && (next.turn !== onlineFlick.turn || next.phase === 'round' || next.phase === 'won')) {
    clearOnlineFlick();
  }
  if (!onlineFlick?.stop) arena.update(next, session.local || session.spectator ? next.turn : session.player);
  refreshHud(next);
  get('lobby').hidden = next.ready || Boolean(session.spectator);
  if (!next.ready && !session.spectator) {
    showLobbyCode(session.code);
    get('lobby-seats').textContent = next.names.filter(Boolean).length + ' of ' + next.types.length + ' seats filled. Share the invite to start.';
  }
  if (next.ready && next.phase === 'drop' && (!previous?.ready || previous.phase !== 'drop')) void sound.play('bell');
  if (previous?.phase !== next.phase || previous.turn !== next.turn || !playersConnected()) {
    clearAim();
  }
  if (['round', 'won'].includes(next.phase)) {
    if (previous?.phase !== next.phase) showResult(next, previous ?? next);
    get('next').disabled = rematchPending || !playersConnected();
  } else {
    get('result').hidden = true;
    rematchPending = false;
  }
}

function showLobbyCode(code) {
  const output = get('lobby-code');
  if (output.textContent === code) return;
  const boxed = shortRoomCode.test(code);
  output.classList.toggle('code-boxes', boxed);
  if (!boxed) {
    output.textContent = code;
    return;
  }
  output.replaceChildren(...Array.from(code, digit => {
    const box = document.createElement('span');
    box.textContent = digit;
    return box;
  }));
}

function playPenSounds(cues) {
  if (!session) return;
  for (const {kind, x, strength} of cues) {
    const pan = Math.max(-.45, Math.min(.45, x / DESK_WIDTH));
    void sound.play(kind, {strength, pan});
  }
}

socket.on('state', next => { if (session?.code) receiveState(next); });
socket.on('aim', aim => {
  if (!session?.code || !state?.ready || state.phase !== 'aim' ||
      state.turn === session.player || !playersConnected() || onlineFlick) return;
  if (aim) {
    rivalAim = aim;
    const origin = state.pens[state.turn].p;
    arena.rivalAim(origin, aim.dx, aim.dz, state.turn);
    setPower(Math.hypot(aim.dx, aim.dz) / MAX_PULL);
  } else clearRivalAim();
  refreshHud(state);
});
socket.on('flick', shot => {
  if (!session?.code || !state?.ready || state.phase !== 'aim' ||
      state.turn !== shot.turn || session.player === shot.turn || onlineFlick) return;
  const flick = onlineFlick = {turn: shot.turn};
  clearRivalAim();
  showFlickPreview(flick, shot);
});
socket.on('pen-sounds', cues => { if (session?.code) playPenSounds(cues); });
socket.on('ended', message => { if (session?.code) leaveMatch('online', message); });
socket.on('disconnect', () => {
  if (!session?.code) return;
  roomResume = undefined;
  clearOnlineFlick();
  clearRivalAim();
  clearAim();
  reconnecting = true;
  rematchPending = false;
  get('reconnecting').hidden = false;
});

function storeRoom(room) {
  savedRoom = room && {code: room.code, token: room.token};
  try {
    if (savedRoom) sessionStorage.setItem(roomStorageKey, JSON.stringify(savedRoom));
    else sessionStorage.removeItem(roomStorageKey);
  } catch {
    // The current tab can still reconnect if browser storage is unavailable.
  }
}

async function resumeRoom() {
  const watching = session?.spectator;
  if (!socket.connected || document.hidden || (!savedRoom && !watching) || roomResume) return;
  reconnecting = true;
  get('reconnecting').hidden = false;
  const attempt = roomResume = {};
  const arenaReady = await prepareArena();
  if (roomResume !== attempt) return;
  if (!arenaReady) {
    leaveMatch('online', 'Could not open the arena. Try again.');
    return;
  }
  const credentials = watching ? {code: session.code, watch: true} : savedRoom;
  socket.timeout(7500).emit(watching ? 'join' : 'resume', credentials, (error, response) => {
    if (roomResume !== attempt) return;
    roomResume = undefined;
    if (error && !socket.connected) return;
    if (error || response?.error) {
      if (++resumeFailures < 3) {
        socket.disconnect().connect();
        return;
      }
      leaveMatch('online', response?.error || 'Could not reconnect to the room. Create a new invite.');
      return;
    }
    resumeFailures = 0;
    reconnecting = false;
    get('reconnecting').hidden = true;
    if (!session) startMatch(response);
    else sendPresence();
  });
}

function sendPresence(checkConnection = false) {
  if (!session?.token || !socket.connected || reconnecting) return;
  if (!checkConnection) {
    socket.emit('presence', document.hidden);
    return;
  }
  const id = socket.id;
  socket.timeout(2500).emit('presence', false, error => {
    if (error && session?.token && socket.connected && socket.id === id && !document.hidden) {
      socket.disconnect().connect();
    }
  });
}

function handleVisibility() {
  if (document.hidden) {
    clearAim();
    sendPresence();
  } else if (reconnecting || (!session && savedRoom)) resumeRoom();
  else sendPresence(true);
}

socket.on('connect', resumeRoom);
document.addEventListener('visibilitychange', handleVisibility);
window.addEventListener('pageshow', handleVisibility);

for (const button of document.querySelectorAll('[data-mode]')) {
  button.onclick = () => {
    const target = button.dataset.mode;
    void unlockSound().then(() => sound.play('tap'));
    if (target === 'online') show('online');
    else openGarage(target);
  };
}
for (const button of document.querySelectorAll('[data-back]')) button.onclick = () => show(button.dataset.back);
get('home').onclick = () => leaveMatch();
get('create-room').onclick = () => openGarage('create');

function enterRoomCode() {
  const code = roomInputBoxes.map(box => box.value).join('');
  if (currentScreen !== 'online' || !shortRoomCode.test(code)) return;
  roomToJoin = code;
  openGarage('join');
}

function putRoomDigits(value, index) {
  const digits = value.replace(/[^0-9]/g, '').slice(0, 6);
  if (!digits) return;
  const start = digits.length === 6 ? 0 : index;
  for (let offset = 0; offset < digits.length && start + offset < 6; offset++) {
    roomInputBoxes[start + offset].value = digits[offset];
  }
  enterRoomCode();
  if (currentScreen === 'online') roomInputBoxes[Math.min(start + digits.length, 5)].focus();
}

roomInputBoxes.forEach((box, index) => {
  box.addEventListener('focus', () => box.select());
  box.addEventListener('click', () => box.select());
  box.addEventListener('beforeinput', event => {
    if (!event.cancelable || event.inputType !== 'insertText' || event.data === null) return;
    event.preventDefault();
    putRoomDigits(event.data, index);
  });
  box.addEventListener('input', event => {
    if (/^delete/.test(event.inputType ?? '')) return;
    const value = event.data ?? box.value;
    box.value = '';
    putRoomDigits(value, index);
  });
  box.addEventListener('paste', event => {
    event.preventDefault();
    putRoomDigits(event.clipboardData.getData('text'), index);
  });
  box.addEventListener('keydown', event => {
    if (event.key === 'Backspace' && !box.value && index > 0) {
      event.preventDefault();
      const previous = roomInputBoxes[index - 1];
      previous.value = '';
      previous.focus();
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const adjacent = roomInputBoxes[index + (event.key === 'ArrowLeft' ? -1 : 1)];
      if (!adjacent) return;
      event.preventDefault();
      adjacent.focus();
    }
  });
});
get('join-form').onsubmit = event => {
  event.preventDefault();
  enterRoomCode();
};
get('garage-back').onclick = () => {
  if (pending) return;
  names[seat] = get('player-name').value.trim();
  if (seat) openGarage('local', seat - 1);
  else show(mode === 'join' || mode === 'create' ? 'online' : 'title');
};
get('ready').onclick = () => enterMatch();
get('watch').onclick = () => enterMatch(true);
get('player-name').addEventListener('keydown', event => {
  if (event.key === 'Enter') enterMatch();
});
get('help').onclick = () => {
  clearAim();
  controls.showModal();
};
get('close-help').onclick = get('got-it').onclick = () => controls.close();
updateSoundButton();
get('sound').onclick = async () => {
  sound.setEnabled(!sound.enabled);
  updateSoundButton();
  if (sound.enabled) {
    await unlockSound();
    void sound.play('tap');
  }
};
get('exit').onclick = get('result-exit').onclick = () => leaveMatch();
get('next').onclick = () => {
  if (!session || session.spectator || rematchPending || !playersConnected()) return;
  rematchPending = true;
  get('next').disabled = true;
  if (browserMatch) browserMatch.next();
  else socket.emit('next');
};
function selectCamera(button) {
  arena?.setView(button.dataset.cameraView);
  get('camera-label').textContent = button.textContent;
  for (const choice of cameraButtons) choice.setAttribute('aria-pressed', String(choice === button));
}

get('camera').onclick = () => {
  clearAim();
  get('camera-hint').hidden = !session?.local;
  get('camera').setAttribute('aria-expanded', 'true');
  cameraPicker.showModal();
  cameraButtons.find(button => button.getAttribute('aria-pressed') === 'true').focus();
};
cameraPicker.addEventListener('close', () => get('camera').setAttribute('aria-expanded', 'false'));
for (const button of cameraButtons) {
  button.onclick = () => {
    selectCamera(button);
    cameraPicker.close();
  };
}
const fullscreen = get('fullscreen');
fullscreen.hidden = !document.fullscreenEnabled;
fullscreen.onclick = async () => {
  try {
    if (document.fullscreenElement === get('app')) await document.exitFullscreen();
    else await get('app').requestFullscreen();
    cameraPicker.close();
  } catch {
    cameraPicker.close();
    notify('Full screen is unavailable in this browser.');
  }
};
document.addEventListener('fullscreenchange', () => {
  fullscreen.textContent = document.fullscreenElement === get('app') ? 'Exit full screen' : 'Full screen';
});
get('copy').onclick = async () => {
  const url = new URL(location.href);
  url.searchParams.set('room', session.code);
  try {
    await navigator.clipboard.writeText(url.href);
    notify('Invite link copied.');
  } catch {
    prompt('Copy this invite link', url.href);
  }
};

document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !controls.open && !cameraPicker.open && !document.fullscreenElement && currentScreen === 'game') {
    leaveMatch();
    return;
  }
  if (!canAim() || drag || event.target.closest('input, dialog') ||
      (event.target.closest('button') && event.code === 'Space') ||
      !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space'].includes(event.code)) return;

  event.preventDefault();
  const pen = state.pens[state.turn].p;
  const rival = state.pens.reduce((nearest, pose, index) => {
    if (index === state.turn || state.fallen?.[index]) return nearest;
    const distance = Math.hypot(pose.p.x - pen.x, pose.p.z - pen.z);
    return !nearest || distance < nearest.distance ? {p: pose.p, distance} : nearest;
  }, null)?.p ?? {x: -pen.x, z: -pen.z};
  keyboardAim ??= {angle: Math.atan2(rival.z - pen.z, rival.x - pen.x), power: .5};
  if (event.code === 'ArrowLeft') keyboardAim.angle -= .085;
  if (event.code === 'ArrowRight') keyboardAim.angle += .085;
  if (event.code === 'ArrowUp') keyboardAim.power = Math.min(1, keyboardAim.power + .07);
  if (event.code === 'ArrowDown') keyboardAim.power = Math.max(.07, keyboardAim.power - .07);
  const dx = Math.cos(keyboardAim.angle) * keyboardAim.power * MAX_PULL;
  const dz = Math.sin(keyboardAim.angle) * keyboardAim.power * MAX_PULL;
  if (event.code === 'Space') {
    if (!event.repeat) shoot(dx, dz, 0);
    return;
  }
  setPower(keyboardAim.power);
  arena.aim(pen, dx, dz, state.turn);
  shareAim(dx, dz);
});

const inviteCode = new URLSearchParams(location.search).get('room');
try {
  const stored = JSON.parse(sessionStorage.getItem(roomStorageKey));
  if (stored?.token && roomCodePattern.test(stored.code) && (!inviteCode || stored.code === inviteCode.toUpperCase())) {
    savedRoom = stored;
    reconnecting = true;
    get('reconnecting').hidden = false;
    socket.connect();
  }
} catch {
  // A room invite still works when this browser cannot read saved state.
}
if (!savedRoom && inviteCode && roomCodePattern.test(inviteCode)) {
  roomToJoin = inviteCode.toUpperCase();
  if (shortRoomCode.test(roomToJoin)) {
    roomInputBoxes.forEach((box, index) => { box.value = roomToJoin[index]; });
  }
  openGarage('join');
}
