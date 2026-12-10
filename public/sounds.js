const clips = {
  bell: 'school-bell.wav',
  hit: 'pen-hit.wav',
  fall: 'pen-floor.wav',
  tap: 'pen-hit.wav',
};
const levels = {bell: .52, hit: .66, fall: .60, tap: .19};
const surfacePitch = {laminate: 1.09, plastic: 1.18, rough: .92, rubber: .79, polished: 1.05};

export function classroomSounds() {
  let enabled = true;
  let context;
  let resuming;
  let generation = 0;
  const buffers = new Map();
  const playing = new Set();
  const storageKey = 'pen-fight-sound';
  try {
    enabled = localStorage.getItem(storageKey) !== 'off';
  } catch { /* Audio still works when storage is unavailable. */ }

  function sample(filename) {
    if (!buffers.has(filename)) {
      const request = fetch('/assets/audio/' + filename).then(response => {
        if (!response.ok) throw new Error('Sound asset unavailable');
        return response.arrayBuffer();
      }).then(data => context.decodeAudioData(data)).catch(() => null);
      buffers.set(filename, request);
    }
    return buffers.get(filename);
  }

  function clear() {
    generation++;
    for (const voice of playing) voice.stop();
    playing.clear();
  }

  return {
    get enabled() { return enabled; },
    async unlock() {
      if (!enabled) return;
      if (!context) {
        const Audio = window.AudioContext || window.webkitAudioContext;
        if (!Audio) throw new Error('Web Audio unavailable');
        context = new Audio();
        for (const filename of new Set(Object.values(clips))) void sample(filename);
      }
      if (context.state !== 'running') {
        resuming ??= context.resume().finally(() => { resuming = undefined; });
        await resuming;
      }
    },
    async play(kind, {strength = 1, pan = 0, surface} = {}) {
      if (!enabled || !context) return;
      const started = generation;
      const [buffer] = await Promise.all([sample(clips[kind]), resuming?.catch(() => {})]);
      if (!buffer || !enabled || context.state !== 'running' || generation !== started) return;

      const voice = context.createBufferSource();
      const gain = context.createGain();
      const stereo = context.createStereoPanner();
      voice.buffer = buffer;
      voice.playbackRate.value = kind === 'bell' ? 1 :
        (kind === 'tap' ? 1.26 : surfacePitch[surface] ?? 1) * (.94 + Math.random() * .12);
      gain.gain.value = levels[kind] * (.35 + .65 * Math.sqrt(strength)) * (surface === 'rubber' ? .72 : 1);
      stereo.pan.value = pan;
      voice.connect(gain).connect(stereo).connect(context.destination);
      playing.add(voice);
      voice.onended = () => {
        playing.delete(voice);
        voice.disconnect();
        gain.disconnect();
        stereo.disconnect();
      };
      voice.start();
    },
    setEnabled(value) {
      enabled = value;
      try {
        localStorage.setItem(storageKey, value ? 'on' : 'off');
      } catch { /* The current tab still respects the toggle. */ }
      if (!enabled) clear();
    },
    clear,
  };
}
