import * as THREE from 'three';
import {flickTransfer, profiles} from './profiles.js';
import {arenas, surfaces, matchConfig, MIN_PULL, MAX_PULL, TURN_MS} from './arena-config.js';
import {classroomSounds} from './sounds.js';
import {GAME_SERVER_URL, GAME_SOCKET_OPTIONS} from './deployment.js';
import {DEFAULT_CAMERA_VIEW} from './cameras.js';
import {paintDesktop} from './desk-textures.js';
import {createArena, createPreview, loadPens} from './stage.js';
import {gameRequests} from './game-requests.js';

const get = id => document.getElementById(id);
const roomInput = get('room-input');
const roomInputBoxes = [...get('room-input-boxes').children];
const socket = io(GAME_SERVER_URL, GAME_SOCKET_OPTIONS);
const requestGame = gameRequests(socket);
const controls = get('instructions');
const leaveConfirmation = get('leave-confirmation');
const cancelDrag = get('cancel-drag');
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
const playerTiles = ['left', 'right', 'third', 'fourth'].map(get);
const gameModes = {solo: 'Solo versus CPU', local: 'Local versus', create: 'Host private room',
  join: 'Join private room', rematch: 'Rematch'};
let currentScreen = 'title';
let mode = 'solo';
let seat = 0;
let deskStep = false;
const selectedPlayerCount = () => Number(document.querySelector('[name=players]:checked').value);
let preview;
let previewUnavailable = false;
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
let reviewedRoom;
let roomLookup;
let resumeFailures = 0;
let resumeTimer;
let pausedTurnMs;
let sentAimAt = -Infinity;
let sharedAim = false;
let queuedAim;
let aimSendTimer;
let rivalAim = false;
const roomStorageKey = 'pen-fight-room';
const localStorageKey = 'pen-fight-local-match';
const roomCodePattern = /^(?:[a-f0-9]{6}|[a-f0-9]{12})$/i;
const shortRoomCode = /^[0-9]{6}$/;
let drag;
let keyboardAim;
let pending = false;
let requestId = 0;
let readyMarkup = '';
let notificationTimer;
let rematchPending = false;
let roundTimer;
let roundDeadline;
let turnClock;
let turnDeadline;
let placementMode = false;
let placementPending = false;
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
  if (!preview && !previewUnavailable) {
    try {
      preview = createPreview(previewHost);
    } catch {
      previewUnavailable = true;
      get('preview-hint').textContent = '3D preview unavailable';
    }
  }
  if (preview) void preview.select(type, pen.color);
  if (feedback) void sound.play('tap');
}

const deskSelection = matchConfig();
let deskPickerReady = false;

function deskLabel(config) {
  const {arena, surface} = matchConfig(config);
  return arenas[arena].name + ' · ' + surfaces[surface].name;
}

function buildDeskPicker() {
  if (deskPickerReady) return;
  deskPickerReady = true;
  for (const [key, options, id] of [['arena', arenas, 'arena-preset'], ['surface', surfaces, 'table-surface']]) {
    const group = get(id);
    for (const [value, profile] of Object.entries(options)) {
      const label = document.createElement('label');
      label.className = 'desk-card';
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = id;
      input.value = value;
      const tile = document.createElement('span');
      tile.className = 'desk-tile';
      const visual = document.createElement('span');
      visual.className = 'desk-tile-visual';
      visual.setAttribute('aria-hidden', 'true');
      if (key === 'surface') {
        visual.append(paintDesktop(value, 7.2, 4.4, 32));
      } else {
        const diagram = document.createElement('span');
        diagram.style.width = profile.width * 5 + 'px';
        diagram.style.height = profile.depth * 5 + 'px';
        visual.append(diagram);
      }
      const name = document.createElement('strong');
      name.textContent = profile.name;
      tile.append(visual, name);
      label.append(input, tile);
      group.append(label);
      input.addEventListener('change', () => {
        deskSelection[key] = value;
        showDeskSelection();
        void sound.play('tap');
      });
    }
  }
}

function showDeskSelection() {
  if (!deskPickerReady) return;
  const arena = arenas[deskSelection.arena];
  const surface = surfaces[deskSelection.surface];
  get('desk-summary').textContent = surface.name;
  get('desk-grip').textContent = surface.friction < .50 ? 'Low grip · Longer slides' :
    surface.friction >= .74 ? 'High grip · Shorter slides' : 'Medium grip · Balanced slide';
  get('arena-description').textContent = arena.width + ' × ' + arena.depth + ' · ' + arena.description;
  get('surface-description').textContent = surface.tip;
  const shape = get('desk-shape');
  shape.style.width = 100 * arena.width / 9.6 + '%';
  shape.style.aspectRatio = arena.width + ' / ' + arena.depth;
  shape.style.setProperty('--desk-edge', surface.colors[2]);
  shape.replaceChildren(paintDesktop(deskSelection.surface, arena.width, arena.depth, 110));
  get('arena-preset').querySelector('[value="' + deskSelection.arena + '"]').checked = true;
  get('table-surface').querySelector('[value="' + deskSelection.surface + '"]').checked = true;
}

function reviewRoom() {
  const code = roomToJoin;
  const lookup = roomLookup = {};
  reviewedRoom = undefined;
  const status = get('room-settings');
  get('ready').disabled = get('watch').disabled = true;
  status.textContent = 'Checking the match desk…';
  requestGame('room-settings', {code}, 4000, (error, response) => {
    if (lookup !== roomLookup || currentScreen !== 'garage' || mode !== 'join') return;
    if (error || response?.error || !response?.config) {
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'utility';
      retry.textContent = 'Retry';
      retry.onclick = reviewRoom;
      status.replaceChildren((response?.error || 'Could not load the match settings.') + ' ', retry);
      return;
    }
    reviewedRoom = code;
    status.textContent = deskLabel(response.config) + ' · ' + response.count + ' players · First to ' + response.target;
    get('ready').disabled = get('watch').disabled = false;
  });
}

function openGarage(nextMode, nextSeat = 0, chooseDesk = nextMode !== 'join' && nextSeat === 0) {
  browserSimulation ??= import('./browser-match.js').catch(() => {
    browserSimulation = undefined;
    return null;
  });
  mode = nextMode;
  seat = nextSeat;
  deskStep = chooseDesk;
  const rematch = mode === 'rematch';
  const local = mode === 'local' || (rematch && session.local);
  show('garage');
  get('mode-label').textContent = gameModes[mode] + (local && !deskStep ? ' / Player ' + (seat + 1) : '');
  get('garage-heading').textContent = deskStep ? 'Choose the table' : 'Choose your pen';
  get('setup-hint').textContent = deskStep
    ? 'Use the selected table or change it before continuing.'
    : local ? 'Player ' + (seat + 1) + ', pick a pen or keep the one selected.' : 'Pick a pen or keep the one selected.';
  const back = local && seat ? 'Player ' + seat : !deskStep && mode !== 'join' && (!rematch || session.player === 0)
    ? 'Table' : rematch ? 'Results' : mode === 'create' || mode === 'join' ? 'Online room' : 'Main menu';
  get('garage-back').textContent = '← ' + back;
  get('player-name').value = names[seat];
  get('player-name').placeholder = 'Player ' + (mode === 'join' ? 2 : seat + 1);
  get('name-label').textContent = local ? 'Player ' + (seat + 1) + ' name' : 'Player name';
  get('player-config').hidden = deskStep || rematch;
  get('match-length').hidden = !deskStep || rematch;
  get('player-count').hidden = !deskStep || !(mode === 'create' || mode === 'local');
  get('watch').hidden = mode !== 'join';
  get('desk-setup').hidden = !deskStep;
  get('garage-stage').hidden = deskStep;
  get('pen-roster').hidden = deskStep;
  get('room-settings').hidden = deskStep;
  if (!deskStep && mode !== 'join') {
    const config = rematch && session.code && session.player !== 0 ? state.rematch.config : deskChoice();
    get('room-settings').textContent = deskLabel(config);
  }
  setGarageAction();
  setupError();
  if (mode === 'join') reviewRoom();
  else get('ready').disabled = false;
  if (deskStep) {
    buildDeskPicker();
    showDeskSelection();
    get('table-surface').querySelector(':checked').focus({preventScroll: true});
  }
  else {
    select(chosen[seat], false);
    get('pen-roster').querySelector('[aria-pressed=true]').focus({preventScroll: true});
  }
}

function setGarageAction() {
  if (deskStep) return setReadyLabel('Continue to pens');
  const nextSeat = (mode === 'local' && seat + 1 < selectedPlayerCount()) ||
    (mode === 'rematch' && session.local && seat + 1 < state.types.length);
  setReadyLabel(nextSeat ? 'Continue to Player ' + (seat + 2) :
    mode === 'join' ? 'Join match' : mode === 'create' ? 'Open room' :
      mode === 'rematch' ? 'Ready for rematch' : 'Start match');
}

function deskChoice() {
  return {...deskSelection};
}

get('player-count').addEventListener('change', setGarageAction);

function penThumbnail(type) {
  const thumbnail = document.createElement('img');
  thumbnail.className = 'pen-thumbnail';
  thumbnail.alt = '';
  thumbnail.width = 176;
  thumbnail.height = 64;
  thumbnail.decoding = 'async';
  thumbnail.loading = 'lazy';
  thumbnail.draggable = false;
  thumbnail.src = '/assets/' + type + '-card.webp';
  return thumbnail;
}

for (const [type, pen] of Object.entries(roster)) {
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.pen = type;
  button.style.setProperty('--choice', pen.color);
  const content = document.createElement('span');
  const name = document.createElement('strong');
  name.textContent = pen.name;
  const style = document.createElement('small');
  style.textContent = pen.style;
  content.append(name, style);
  button.append(penThumbnail(type), content);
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
  if (pending || (mode === 'join' && reviewedRoom !== roomToJoin)) return;
  void unlockSound();
  if (deskStep) {
    openGarage(mode, seat, false);
    return;
  }
  if (mode === 'rematch') {
    readyRematch();
    return;
  }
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
    config: deskChoice(),
  };
  setupError();
  pending = true;
  get('ready').disabled = true;
  const attempt = ++requestId;
  if (inBrowser) {
    const simulation = await browserSimulation;
    if (attempt !== requestId) return;
    cancelSetup();
    if (!simulation) {
      setupError('Could not load the match. Return to the menu and try again.');
      return;
    }
    startBrowserMatch(simulation, data);
    return;
  }
  const payload = joining ? {code: data.code, name: data.name, pen: data.pen, watch} : {...data, ...data.config};
  requestGame(joining ? 'join' : 'create', payload, 7500, (error, response) => {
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
  if (response.code) {
    storeRoom(response);
    saveLocalMatch();
    browserSimulation ??= import('./browser-match.js').catch(() => {
      browserSimulation = undefined;
      return null;
    });
  }
  show('game', false);
  try {
    arena ??= createArena(get('arena'), {
      pointerdown: startDrag,
      pointermove: moveDrag,
      pointerup: finishDrag,
      pointercancel: event => { if (drag?.pointer === event.pointerId) clearAim(); },
      lostpointercapture: event => { if (drag?.pointer === event.pointerId) clearAim(); },
      contextmenu: event => {
        if (!drag) return;
        event.preventDefault();
        clearAim();
      },
    }, {onCameraSettled: updateArenaPointer, onResize: clearAim});
    if (response.token) sendPresence();
    return true;
  } catch {
    leaveMatch();
    notify('The arena needs WebGL 2. Enable graphics acceleration to play.');
    return false;
  }
}

function saveLocalMatch(data, state) {
  try {
    if (data) sessionStorage.setItem(localStorageKey, JSON.stringify({data, state}));
    else sessionStorage.removeItem(localStorageKey);
  } catch {
    // A match can still be played when browser storage is unavailable.
  }
}

function startBrowserMatch(simulation, data, saved) {
  if (!startMatch({player: 0, local: data.local, solo: data.solo})) return;
  browserMatch = simulation.createBrowserMatch(data, receiveState, playPenSounds, {
    saved, save: state => saveLocalMatch(data, state),
  });
  browserMatch.start();
}

function leaveMatch(destination = 'title', message, {notifyRoom = true} = {}) {
  if (leaveConfirmation.open) leaveConfirmation.close();
  sound.clear();
  if (notifyRoom && session?.code && socket.connected) socket.emit('leave');
  if (session?.code || reconnecting) {
    storeRoom();
    const url = new URL(location.href);
    if (url.searchParams.has('room')) {
      url.searchParams.delete('room');
      history.replaceState(history.state, '', url);
    }
  }
  if (browserMatch) saveLocalMatch();
  roomResume = undefined;
  clearTimeout(resumeTimer);
  resumeTimer = undefined;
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
  clearRoundTimer();
  clearTurnClock();
  placementMode = placementPending = false;
  if (cameraPicker.open) cameraPicker.close();
  arena?.resetView();
  selectCamera(defaultCameraButton);
  if (document.fullscreenElement === get('app')) void document.exitFullscreen().catch(() => {});
  for (const id of ['lobby', 'result']) get(id).hidden = true;
  clearAim();
  show(destination);
  if (message) notify(message);
}

function confirmLeave() {
  if (!session) return leaveMatch();
  clearAim();
  get('leave-description').textContent = session.code && !session.spectator
    ? 'Leaving closes the room for everyone.' : session.spectator
      ? 'You’ll return to the main menu.' : 'Leaving ends this match.';
  leaveConfirmation.showModal();
}

function setPower(value, dx = 0, dz = 0, grab) {
  const pull = Math.hypot(dx, dz);
  const lever = grab && pull >= MIN_PULL ? (grab.z * dx - grab.x * dz) / pull : 0;
  const spec = state && profiles[state.types[state.turn]];
  const amount = Math.min(1, value);
  const power = spec ? amount * flickTransfer(spec, amount, lever) : amount;
  const meter = get('power');
  meter.value = power;
  get('power-text').value = Math.round(power * 100) + '%';
  const spinHint = get('spin-hint');
  spinHint.hidden = Math.abs(lever) < .12;
  spinHint.value = lever < 0 ? '↻' : '↺';
  spinHint.title = lever < 0 ? 'Clockwise spin' : 'Counterclockwise spin';
  spinHint.setAttribute('aria-label', spinHint.title);
  const panel = meter.closest('.power');
  panel.style.setProperty('--player-ink', teamInk[state?.turn] ?? teamInk[0]);
  panel.dataset.maxed = String(power === 1);
}

function clearAim() {
  const pointer = drag?.pointer;
  if (drag?.placing && arena && state && session) {
    updateArena(state, {keepCamera: true});
  }
  drag = undefined;
  if (pointer !== undefined && arena?.canvas.hasPointerCapture(pointer)) arena.canvas.releasePointerCapture(pointer);
  keyboardAim = undefined;
  rivalAim = false;
  arena?.clearAim();
  setPower(0);
  clearTimeout(aimSendTimer);
  aimSendTimer = undefined;
  queuedAim = undefined;
  if (sharedAim && socket.connected) socket.emit('aim', null);
  sentAimAt = -Infinity;
  sharedAim = false;
  updateArenaPointer();
}

function canAim() {
  return session && !session.spectator && !onlineFlick && !placementPending && state?.ready && state.phase === 'aim' &&
    (!session.code || playersConnected()) &&
    (turnDeadline === undefined || performance.now() < turnDeadline) &&
    !arena?.cameraMoving && !controls.open && !cameraPicker.open && !leaveConfirmation.open &&
    (session.local || state.turn === session.player);
}

function updateArenaPointer() {
  cancelDrag.hidden = !(drag || keyboardAim);
  get('help').hidden = !cancelDrag.hidden;
  const arenaControl = get('arena').dataset;
  const control = drag ? 'drag' :
    canAim() ? (placementMode ? 'place' : 'aim') : '';
  if (arenaControl.control !== control) arenaControl.control = control;
}

function playersConnected() {
  return !session?.code || (socket.connected && !reconnecting && !state?.connected?.includes(false));
}

function shareAim(dx, dz, grab) {
  if (!session?.code || !socket.connected) return;
  const scale = Math.max(1, Math.hypot(dx, dz) / MAX_PULL);
  queuedAim = {dx: dx / scale, dz: dz / scale, grab};
  if (aimSendTimer !== undefined) return;
  const delay = 40 - (performance.now() - sentAimAt);
  if (delay <= 0) flushAim();
  else aimSendTimer = setTimeout(flushAim, Math.ceil(delay));
}

function flushAim() {
  aimSendTimer = undefined;
  if (!queuedAim || !socket.connected) return;
  sentAimAt = performance.now();
  (sharedAim ? socket.volatile : socket).emit('aim', queuedAim);
  sharedAim = true;
  queuedAim = undefined;
}

function clearRivalAim() {
  if (!rivalAim) return;
  rivalAim = false;
  arena?.clearAim();
  setPower(0);
}

function startDrag(event) {
  if (event.button !== 0 || drag || !canAim()) return;
  const pose = state.pens[state.turn];
  const point = arena.point(event, pose.p.y);
  const contact = arena.grab(event, state.turn);
  if (!point || !contact) return;
  clearAim();
  const {offset, ...grab} = contact;
  drag = {point, offset, pointer: event.pointerId, placing: placementMode, origin: pose.p, grab};
  updateArenaPointer();
  arena.holdAim();
  if (!drag.placing) {
    arena.aim(0, 0, state.turn, grab);
    shareAim(0, 0, grab);
  }
  arena.canvas.setPointerCapture(event.pointerId);
}

function moveDrag(event) {
  if (drag?.pointer !== event.pointerId) return;
  const point = arena.point(event, drag.point.y);
  if (!point) return;
  const dx = drag.point.x - point.x;
  const dz = drag.point.z - point.z;
  if (drag.placing) {
    const pens = state.pens.slice();
    pens[state.turn] = {...pens[state.turn], p: {...drag.origin, x: drag.origin.x - dx, z: drag.origin.z - dz}};
    arena.update({...state, pens}, {keepCamera: true});
    return;
  }
  setPower(Math.hypot(dx, dz) / MAX_PULL, dx, dz, drag.grab);
  arena.aim(dx, dz, state.turn, drag.grab);
  shareAim(dx, dz, drag.grab);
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

function updateArena(next, options) {
  arena.update(next, {
    ...options,
    perspectivePlayer: session.local || session.spectator ? undefined : session.player,
  });
}

function shootOnline(shot) {
  const flick = onlineFlick = {action: state.action};
  requestGame('shot', {...shot, code: session.code, action: state.action}, 2500, (error, accepted) => {
    if (onlineFlick !== flick || (!error && accepted) || state.action !== flick.action) return;
    clearOnlineFlick();
    updateArena(state, {settleMotion: true});
    refreshHud(state);
    notify(error ? 'The server did not respond. Try the flick again.' : 'The flick was not accepted. Try again.');
  });
  showFlickPreview(flick, shot);
}

function showFlickPreview(flick, shot) {
  const initialState = state;
  void browserSimulation?.then(simulation => {
    if (onlineFlick !== flick || state.action !== flick.action || state.phase !== 'aim') return;
    flick.stop = simulation?.previewFlick(initialState, shot, next => {
      updateArena(next, {keepCamera: true, smoothMotion: false});
      refreshHud(next);
    });
  });
}

function finishDrag(event) {
  if (drag?.pointer !== event.pointerId) return;
  const cancel = cancelDrag.getBoundingClientRect();
  if (event.clientX >= cancel.left && event.clientX <= cancel.right &&
      event.clientY >= cancel.top && event.clientY <= cancel.bottom) {
    clearAim();
    return;
  }
  const point = arena.point(event, drag.point.y);
  if (drag.placing && point) {
    const position = {x: drag.origin.x + point.x - drag.point.x, z: drag.origin.z + point.z - drag.point.z};
    const tap = Math.hypot(point.x - drag.point.x, point.z - drag.point.z) < .075;
    clearAim();
    if (tap) {
      placementMode = false;
      refreshHud(state);
    } else if (canAim() && state.canPlace) placePen(position);
    return;
  }
  if (point) shoot(drag.point.x - point.x, drag.point.z - point.z, drag.offset);
  else clearAim();
}

function placePen(position) {
  placementMode = false;
  if (browserMatch) {
    if (!browserMatch.placePen(position)) {
      placementMode = state.canPlace;
      notify('Set the whole pen on a clear spot on the desk.');
    }
    refreshHud(state);
    return;
  }
  const match = session;
  placementPending = true;
  const action = state.action;
  requestGame('place-pen', {...position, action}, 2500, (error, accepted) => {
    if (session !== match) return;
    placementPending = false;
    if ((error || !accepted) && state.action === action) placementMode = state.canPlace;
    refreshHud(state);
    if (error || !accepted) notify('Set the whole pen on a clear spot on the desk before the timer ends.');
  });
  refreshHud(state);
}

function clearTurnClock() {
  clearInterval(turnClock);
  turnClock = turnDeadline = undefined;
  pausedTurnMs = undefined;
  get('turn-clock').hidden = true;
}

function updateTurnClock() {
  const clock = get('turn-clock');
  const remaining = pausedTurnMs ?? Math.max(0, Math.min(TURN_MS, turnDeadline - performance.now()));
  const seconds = Math.ceil(remaining / 1000);
  clock.style.setProperty('--time-left', remaining / TURN_MS);
  if (clock.getAttribute('aria-valuenow') !== String(seconds)) {
    clock.setAttribute('aria-valuenow', seconds);
    clock.setAttribute('aria-valuetext', seconds + (seconds === 1 ? ' second remaining' : ' seconds remaining'));
  }
  clock.dataset.urgent = String(seconds <= 5);
}

function clearRoundTimer() {
  clearInterval(roundTimer);
  roundTimer = undefined;
  roundDeadline = undefined;
}

function updateRoundCountdown() {
  const seconds = Math.max(0, Math.ceil((roundDeadline - performance.now()) / 1000));
  const countdown = get('round-countdown');
  const countText = seconds ? 'Next round in ' + seconds + 's' : 'Starting next round…';
  if (countdown.textContent !== countText) countdown.textContent = countText;
  for (const group of get('round-pens').children) {
    const player = Number(group.dataset.player);
    const ready = Boolean(state.roundReady?.[player]);
    const disabled = !seconds || ready || Boolean(group.dataset.pending) || (session.code && !socket.connected);
    for (const card of group.querySelectorAll('[data-pen]')) {
      card.disabled = disabled;
    }
    const button = group.querySelector('.round-ready');
    button.disabled = disabled;
    const text = ready ? '✓ Ready' : session.local ? 'Ready' : 'Ready for next round';
    if (button.textContent !== text) button.textContent = text;
  }
}

function syncRoundChoices() {
  const status = get('round-ready-status');
  const ready = state.roundReady?.filter(Boolean).length ?? 0;
  const readyText = state.solo ? 'Desk Rook is ready' : ready + ' of ' + state.types.length + ' ready';
  if (status.textContent !== readyText) status.textContent = readyText;
  for (const group of get('round-pens').children) {
    const player = Number(group.dataset.player);
    const selected = group.dataset.pending || state.nextPens?.[player] || state.types[player];
    for (const card of group.querySelectorAll('[data-pen]')) {
      card.setAttribute('aria-pressed', String(card.dataset.pen === selected));
    }
  }
  updateRoundCountdown();
}

function chooseRoundPen(group, type, ready) {
  if (state?.phase !== 'round' || performance.now() >= roundDeadline || group.dataset.pending) return;
  const player = Number(group.dataset.player);
  if (browserMatch) {
    browserMatch.chooseRoundPen(player, type, ready);
    return;
  }
  const action = state.action;
  const match = session;
  group.dataset.pending = type;
  syncRoundChoices();
  requestGame('round-pen', {action, pen: type, ready}, 2500, (error, accepted) => {
    if (session !== match || state?.phase !== 'round' || state.action !== action) return;
    delete group.dataset.pending;
    syncRoundChoices();
    if (error || !accepted) notify(ready ? 'Ready could not be saved.' : 'The pen change could not be saved.');
  });
}

function showRoundPens(next) {
  const options = get('round-pens');
  options.replaceChildren();
  options.hidden = Boolean(session.spectator);
  if (session.spectator) return;

  const players = session.local ? next.names.map((_, player) => player) : [session.player];
  for (const player of players) {
    const group = document.createElement('div');
    group.dataset.player = player;
    group.className = 'round-pen-group';
    const title = document.createElement('strong');
    title.textContent = session.local ? next.names[player] + '’s next pen' : 'Your next pen';
    const heading = document.createElement('div');
    heading.className = 'round-pen-heading';
    const ready = document.createElement('button');
    ready.type = 'button';
    ready.className = 'round-ready';
    ready.textContent = session.local ? 'Ready' : 'Ready for next round';
    if (session.local) ready.setAttribute('aria-label', next.names[player] + ' ready');
    ready.onclick = () => chooseRoundPen(group, state.nextPens?.[player] ?? state.types[player], true);
    heading.append(title);

    const cards = document.createElement('div');
    cards.className = 'round-pen-cards';
    cards.setAttribute('role', 'group');
    cards.setAttribute('aria-label', title.textContent);
    for (const [type, pen] of Object.entries(roster)) {
      const card = document.createElement('button');
      card.type = 'button';
      card.dataset.pen = type;
      card.style.setProperty('--choice', pen.color);
      card.append(penThumbnail(type), pen.name);
      card.onclick = () => chooseRoundPen(group, type, false);
      cards.append(card);
    }
    group.append(heading, cards, ready);
    options.append(group);
  }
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
    (winnerName ? winnerName + ' scores' : 'Round drawn');
  get('result-description').textContent = done ? winnerName + ' takes the duel.' :
    winnerName ? '' : 'All pens fell. No point awarded.';
  get('round-countdown').hidden = done;
  get('round-ready-status').hidden = done;
  if (done) get('round-pens').hidden = true;
  else showRoundPens(next);
  get('result-score').textContent = next.score.join('  /  ');
  get('result').style.setProperty('--winner', teamInk[winner] ?? teamInk[0]);
  get('next').hidden = !done || Boolean(session.spectator);
  get('result-exit').hidden = !done;
  get('rematch-status').hidden = !done || Boolean(session.spectator) || !session.code;
  get('next').disabled = false;
  rematchPending = false;
  get('result').hidden = false;
  if (done) {
    syncRematch();
    (session.spectator || get('next').disabled ? get('result-exit') : get('next')).focus({preventScroll: true});
  }
}

function syncRematch() {
  const ready = state.rematch?.ready;
  const locked = ready?.[session.player];
  const waitingForHost = session.code && session.player !== 0 && !state.rematch;
  get('next').disabled = rematchPending || !playersConnected() || Boolean(locked || waitingForHost);
  get('rematch-status').textContent = state.rematch ?
    deskLabel(state.rematch.config) + ' · ' + ready.filter(Boolean).length + ' of ' + state.types.length + ' ready' :
    waitingForHost ? 'Waiting for the host to choose the rematch table.' : '';
}

function readyRematch() {
  if (state?.phase !== 'won' || !playersConnected() || rematchPending) return;
  if (browserMatch) {
    if (session.local && seat + 1 < state.types.length) {
      openGarage('rematch', seat + 1, false);
      return;
    }
    show('game', false);
    browserMatch.next({pens: chosen.slice(0, state.types.length), config: deskChoice()});
    return;
  }
  const match = session;
  rematchPending = true;
  get('ready').disabled = true;
  requestGame('rematch', {
    code: session.code, action: state.action, pen: chosen[seat],
    config: session.player === 0 ? deskChoice() : undefined,
  }, 2500, (error, accepted) => {
    if (session !== match || state.phase !== 'won') return;
    rematchPending = false;
    get('ready').disabled = false;
    if (accepted || state.rematch?.ready[session.player]) {
      show('game', false);
      syncRematch();
    } else setupError(error ? 'The server did not respond. Try again.' : 'The rematch could not be saved. Try again.');
  });
}

function refreshHud(next) {
  updateArenaPointer();
  const markup = JSON.stringify([next.phase, next.turn, next.round, next.score, next.target, next.names,
    next.types, next.config, next.ready, next.connected, next.away, next.fallen, Boolean(rivalAim),
    next.canPlace, placementMode, placementPending, reconnecting]);
  if (markup === readyMarkup) return;
  readyMarkup = markup;
  get('game').dataset.players = next.types.length;
  for (const [index, tile] of playerTiles.entries()) {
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
  get('match-desk').textContent = deskLabel(next.config);
  const status = get('status');
  get('place-hand').hidden = !placementMode || reconnecting;
  status.style.setProperty('--turn-color', teamInk[next.turn]);
  let label = 'Pens in motion';
  let hint = 'Watch the desk edge.';
  if (!next.ready) {
    label = 'Waiting for players';
    hint = session.spectator ? 'Watching this room.' : 'Share your private room to start.';
  } else if (next.phase === 'drop') {
    label = 'Pens dropping';
    hint = 'Get ready to flick.';
  } else if (!playersConnected()) {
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
    if (placementMode) hint = 'Drag to place, or tap the pen to aim.';
  } else if (next.phase === 'round' || next.phase === 'won') {
    label = next.phase === 'won' ? 'Match complete' : 'Round complete';
    hint = next.phase === 'won' ? 'Check the final score.' : 'Next round starts shortly.';
  }
  status.textContent = label;
  get('shot-hint').textContent = hint;
}

function receiveState(next) {
  if (!session || !arena) return;
  const previous = state;
  if (previous && next.action < previous.action) return;
  next.config ??= previous?.config;
  state = next;
  if (mode === 'rematch' && currentScreen === 'garage' && (next.phase !== 'won' || next.rematch?.ready[session.player])) {
    show('game', false);
  }
  if (next.phase === 'aim' && Number.isFinite(next.turnRemainingMs)) {
    turnDeadline = performance.now() + next.turnRemainingMs;
    pausedTurnMs = playersConnected() ? undefined : next.turnRemainingMs;
    const clock = get('turn-clock');
    const nameLine = playerTiles[next.turn].querySelector('.player-name-line');
    if (clock.parentElement !== nameLine) nameLine.append(clock);
    clock.setAttribute('aria-valuemax', TURN_MS / 1000);
    updateTurnClock();
    clock.hidden = false;
    turnClock ??= setInterval(updateTurnClock, 200);
  } else if (turnClock !== undefined) clearTurnClock();
  if (next.phase !== 'aim' || !next.canPlace) placementMode = false;
  else if (!previous?.canPlace || previous.turn !== next.turn) {
    placementMode = !session.spectator && (session.local || session.player === next.turn);
  }
  if (next.phase !== 'aim' || previous?.turn !== next.turn || reconnecting || next.away?.[next.turn]) {
    clearRivalAim();
  }
  const keepsPreview = onlineFlick && !reconnecting && (
    (next.action === onlineFlick.action && next.phase === 'aim') ||
    (next.action === onlineFlick.action + 1 && next.phase === 'moving')
  );
  const settleMotion = Boolean(onlineFlick?.stop && !keepsPreview && next.round === previous?.round);
  if (onlineFlick && !keepsPreview) {
    clearOnlineFlick();
  }
  if (!onlineFlick?.stop) {
    updateArena(next, {smoothMotion: !browserMatch, settleMotion});
    refreshHud(next);
  }
  get('lobby').hidden = next.ready || Boolean(session.spectator);
  if (!next.ready && !session.spectator) {
    showLobbyCode(session.code);
    get('lobby-seats').textContent = deskLabel(next.config) + ' · ' +
      next.names.filter(Boolean).length + ' of ' + next.types.length + ' seats filled.';
  }
  if (next.ready && next.phase === 'drop' && (!previous?.ready || previous.phase !== 'drop')) void sound.play('bell');
  if (previous?.phase !== next.phase || previous.turn !== next.turn || reconnecting) {
    clearAim();
  }
  if (['round', 'won'].includes(next.phase)) {
    if (previous?.phase !== next.phase) showResult(next, previous ?? next);
    if (next.phase === 'won') syncRematch();
    if (next.phase === 'round' && Number.isFinite(next.roundRemainingMs)) {
      roundDeadline = performance.now() + next.roundRemainingMs;
      syncRoundChoices();
      roundTimer ??= setInterval(updateRoundCountdown, 200);
    }
  } else {
    get('result').hidden = true;
    clearRoundTimer();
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
  for (const {kind, x, strength, surface} of cues) {
    const pan = THREE.MathUtils.clamp(x / (arenas[state?.config?.arena]?.width ?? arenas.classic.width), -.45, .45);
    void sound.play(kind, {strength, pan, surface});
  }
}

socket.on('state', next => { if (session?.code && session.code === next.code) receiveState(next); });
socket.on('aim', aim => {
  if (!session?.code || !state?.ready || state.phase !== 'aim' ||
      state.turn === session.player || reconnecting || onlineFlick) return;
  if (aim) {
    rivalAim = true;
    arena.rivalAim(aim.dx, aim.dz, state.turn, setPower, aim.grab);
  } else clearRivalAim();
  refreshHud(state);
});
socket.on('flick', shot => {
  if (!session?.code || !state?.ready || state.phase !== 'aim' ||
      shot.code !== session.code || shot.action !== state.action ||
      state.turn !== shot.turn || session.player === shot.turn || onlineFlick) return;
  const flick = onlineFlick = {action: shot.action, id: shot.id};
  clearRivalAim();
  showFlickPreview(flick, shot);
});
socket.on('flick-cancel', id => {
  if (!onlineFlick || onlineFlick.id !== id || state?.phase !== 'aim') return;
  clearOnlineFlick();
  updateArena(state, {settleMotion: true});
  refreshHud(state);
});
socket.on('pen-sounds', cues => { if (session?.code) playPenSounds(cues); });
socket.on('ended', message => {
  if (session?.code) leaveMatch('online', message, {notifyRoom: false});
});
socket.on('disconnect', reason => {
  if (!savedRoom) return;
  roomResume = undefined;
  clearOnlineFlick();
  clearRivalAim();
  clearAim();
  reconnecting = true;
  if (turnDeadline !== undefined) pausedTurnMs ??= Math.max(0, turnDeadline - performance.now());
  rematchPending = false;
  get('reconnecting').hidden = false;
  if (state) refreshHud(state);
  if (reason === 'io server disconnect') scheduleResume();
});

function storeRoom(room) {
  savedRoom = room && {code: room.code, token: room.token, spectator: room.spectator};
  try {
    if (savedRoom) sessionStorage.setItem(roomStorageKey, JSON.stringify(savedRoom));
    else sessionStorage.removeItem(roomStorageKey);
  } catch {
    // The current tab can still reconnect if browser storage is unavailable.
  }
}

function scheduleResume() {
  if (resumeTimer !== undefined || !savedRoom) return;
  const delay = Math.min(8000, 500 * 2 ** Math.min(resumeFailures++, 4));
  resumeTimer = setTimeout(() => {
    resumeTimer = undefined;
    if (document.hidden || !savedRoom) return;
    if (!socket.connected && !socket.active) socket.connect();
    else resumeRoom();
  }, delay);
}

function resumeRoom() {
  const watching = session?.spectator || savedRoom?.spectator;
  if (document.hidden || (!savedRoom && !watching) || roomResume) return;
  if (!socket.connected) {
    if (!socket.active) socket.connect();
    return;
  }
  clearTimeout(resumeTimer);
  resumeTimer = undefined;
  reconnecting = true;
  get('reconnecting').hidden = false;
  const attempt = roomResume = {};
  const credentials = watching ? {code: session?.code ?? savedRoom.code, watch: true} : savedRoom;
  requestGame(watching ? 'join' : 'resume', credentials, 5000, (error, response) => {
    if (roomResume !== attempt) return;
    roomResume = undefined;
    if (error || !response?.code) {
      if (response?.terminal) leaveMatch('online', response.error, {notifyRoom: false});
      else scheduleResume();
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
  requestGame('presence', {away: false}, 5000, (error, present) => {
    if ((error || present === false) && session?.token && socket.connected && socket.id === id && !document.hidden) {
      resumeRoom();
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
get('home').onclick = confirmLeave;
get('create-room').onclick = () => openGarage('create');

function renderRoomInput() {
  const start = Math.min(roomInput.selectionStart, 5);
  const end = Math.max(start + 1, roomInput.selectionEnd);
  roomInputBoxes.forEach((box, index) => {
    box.textContent = roomInput.value[index] ?? '';
    box.dataset.active = String(index >= start && index < end);
  });
}

function selectRoomCell(index) {
  const start = Math.min(index, roomInput.value.length);
  roomInput.setSelectionRange(start, Math.min(start + 1, roomInput.value.length));
  renderRoomInput();
}

function writeRoomDigits(text) {
  const start = roomInput.selectionStart;
  const digits = text.replace(/[^0-9]/g, '').slice(0, 6 - start);
  if (!digits) return;
  const end = Math.min(roomInput.value.length, Math.max(roomInput.selectionEnd, start + digits.length));
  roomInput.setRangeText(digits, start, end, 'end');
  selectRoomCell(start + digits.length);
}

roomInput.addEventListener('beforeinput', event => {
  if (event.isComposing || !event.cancelable || !event.inputType?.startsWith('insert') ||
      typeof event.data !== 'string') return;
  event.preventDefault();
  writeRoomDigits(event.data);
});

roomInput.addEventListener('input', () => {
  const digits = roomInput.value.replace(/[^0-9]/g, '').slice(0, 6);
  const position = roomInput.value.slice(0, roomInput.selectionStart).replace(/[^0-9]/g, '').length;
  if (roomInput.value !== digits) {
    roomInput.value = digits;
  }
  selectRoomCell(position);
});
roomInput.addEventListener('paste', event => {
  const pasted = event.clipboardData.getData('text').trim();
  if (!/^[0-9\s-]+$/.test(pasted)) return;
  event.preventDefault();
  const digits = pasted.replace(/[^0-9]/g, '');
  if (shortRoomCode.test(digits)) {
    roomInput.value = digits;
    selectRoomCell(6);
  } else writeRoomDigits(digits);
});
for (const event of ['focus', 'select', 'keyup']) roomInput.addEventListener(event, renderRoomInput);
roomInput.addEventListener('click', event => {
  if (event.detail === 1 || event.pointerType) {
    const box = roomInputBoxes.findIndex(slot => event.clientX < slot.getBoundingClientRect().right);
    selectRoomCell(box < 0 ? 5 : box);
  } else renderRoomInput();
});
get('join-form').onsubmit = event => {
  event.preventDefault();
  roomToJoin = roomInput.value;
  openGarage('join');
};
get('garage-back').onclick = () => {
  if (pending || rematchPending) return;
  if (!deskStep && mode !== 'rematch') names[seat] = get('player-name').value.trim();
  if ((mode === 'local' || (mode === 'rematch' && session.local)) && seat > 0) openGarage(mode, seat - 1, false);
  else if (!deskStep && mode !== 'join' && (mode !== 'rematch' || session.player === 0)) openGarage(mode, 0, true);
  else if (mode === 'rematch') show('game', false);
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
get('exit').onclick = get('result-exit').onclick = confirmLeave;
get('keep-playing').onclick = () => leaveConfirmation.close();
get('confirm-leave').onclick = () => leaveMatch();
leaveConfirmation.addEventListener('close', updateArenaPointer);
get('next').onclick = () => {
  if (!session || session.spectator || get('next').disabled || state?.phase !== 'won') return;
  const chooseDesk = !session.code || session.player === 0;
  const config = matchConfig(state.rematch?.config ?? state.config);
  Object.assign(deskSelection, config);
  state.types.forEach((type, index) => { chosen[index] = type; });
  openGarage('rematch', session.local ? 0 : session.player, chooseDesk);
};
function selectCamera(button) {
  clearAim();
  arena?.setView(button.dataset.cameraView);
  get('camera-label').textContent = button.textContent;
  for (const choice of cameraButtons) choice.setAttribute('aria-pressed', String(choice === button));
}

get('camera').onclick = () => {
  clearAim();
  get('camera').setAttribute('aria-expanded', 'true');
  cameraPicker.showModal();
  cameraButtons.find(button => button.getAttribute('aria-pressed') === 'true').focus();
};
cancelDrag.onclick = clearAim;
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
  if (event.key === 'Escape' && event.repeat) return;
  if (event.key === 'Escape' && currentScreen === 'game' && (drag || keyboardAim)) {
    event.preventDefault();
    clearAim();
    return;
  }
  if (event.key === 'Escape' && !controls.open && !cameraPicker.open && !leaveConfirmation.open &&
      !document.fullscreenElement && currentScreen === 'game') {
    if (placementMode) {
      clearAim();
      placementMode = false;
      refreshHud(state);
      return;
    }
    event.preventDefault();
    confirmLeave();
    return;
  }
  if (!canAim() || drag || event.target.closest('input, dialog') ||
      (event.target.closest('button') && event.code === 'Space') ||
      !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space'].includes(event.code)) return;

  event.preventDefault();
  if (placementMode) {
    placementMode = false;
    refreshHud(state);
  }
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
  updateArenaPointer();
  arena.aim(dx, dz, state.turn);
  shareAim(dx, dz);
});

const inviteCode = new URLSearchParams(location.search).get('room');
try {
  const stored = JSON.parse(sessionStorage.getItem(roomStorageKey));
  if ((stored?.token || stored?.spectator) && roomCodePattern.test(stored.code) &&
      (!inviteCode || stored.code === inviteCode.toUpperCase())) {
    savedRoom = stored;
    reconnecting = true;
    get('reconnecting').hidden = false;
    resumeRoom();
  }
} catch {
  // A room invite still works when this browser cannot read saved state.
}
if (!savedRoom && inviteCode && roomCodePattern.test(inviteCode)) {
  roomToJoin = inviteCode.toUpperCase();
  if (shortRoomCode.test(roomToJoin)) {
    roomInput.value = roomToJoin;
    renderRoomInput();
  }
  openGarage('join');
}
if (!savedRoom && currentScreen === 'title') {
  try {
    const stored = JSON.parse(sessionStorage.getItem(localStorageKey));
    if (stored?.state?.checkpoint && (stored.data?.local || stored.data?.solo)) {
      const attempt = requestId;
      browserSimulation = import('./browser-match.js');
      void browserSimulation.then(simulation => {
        if (currentScreen === 'title' && requestId === attempt) startBrowserMatch(simulation, stored.data, stored.state);
      }).catch(() => {
        browserSimulation = undefined;
        saveLocalMatch();
      });
    }
  } catch {
    // A malformed or unavailable saved match leaves the main menu available.
  }
}
loadPens();
