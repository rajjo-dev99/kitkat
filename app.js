import { APP_NAME, RATE, MODES, STEMS } from './config.js';
import { HEADER, BIN, newPeaks, addPeaks, wavHeader } from './audio.js';

const $ = (id) => document.getElementById(id);
const body = document.body;
const coarse = matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;
const phone = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && (coarse || /Mac/.test(navigator.platform || '')));
const clock = (s) => { s = Math.max(0, Math.floor(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const store = {
  get: (k) => { try { return localStorage.getItem(`kitkat-${k}`); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(`kitkat-${k}`, v); } catch { /* private window */ } },
  drop: (k) => { try { localStorage.removeItem(`kitkat-${k}`); } catch { /* private window */ } },
};

/* ---------- This tab: its storage, and whether the last one crashed ---------- */

// Every tab holds a lock while it is open. A tab whose lock is free is gone.
const tab = Math.random().toString(36).slice(2) + Date.now().toString(36);
navigator.locks?.request(`kitkat-${tab}`, () => new Promise(() => {})).catch(() => {});
const gone = (id) => (navigator.locks ? navigator.locks.request(`kitkat-${id}`, { ifAvailable: true }, (l) => !!l) : Promise.resolve(true));

const root = async () => navigator.storage.getDirectory();
async function sweep() { // Remove layers left behind by closed tabs.
  try {
    const dir = await root(), old = [];
    for await (const name of dir.keys()) { const m = name.match(/^kitkat-run-(\w+)-\d+$/); if (m && m[1] !== tab) old.push([name, m[1]]); }
    for (const [name, id] of old) if (await gone(id)) await dir.removeEntry(name, { recursive: true }).catch(() => {});
  } catch { /* storage not available */ }
}
let runs = 0;
// Wait a minute first, in case a download is still reading the files.
const discard = (name) => name && setTimeout(() => root().then((d) => d.removeEntry(name, { recursive: true })).catch(() => {}), 60000);

/* ---------- Several processor cores + offline ---------- */

let touched = false;
if ('serviceWorker' in navigator) {
  const reload = () => {
    if (self.crossOriginIsolated || touched || sessionStorage.getItem('kitkat-reloaded')) return;
    sessionStorage.setItem('kitkat-reloaded', '1');
    location.reload();
  };
  navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready).then(() => {
    if (navigator.serviceWorker.controller) reload();
    else navigator.serviceWorker.addEventListener('controllerchange', reload);
  }).catch(() => { /* still works, on one core */ });
}

/* ---------- State ---------- */

let mode = MODES[store.get('mode')] ? store.get('mode') : 'fast';
if (phone && !MODES[mode].phone) mode = 'fast';
let song = null; // { name, length, file, dir, layers: {stem: {file, crc, parts, peaks, volume, mute, solo}}, mix, done }
let engine = null, wake = null;

const setState = (s) => { body.dataset.state = s; };

const brief = (seconds) => (seconds < 55 ? `${Math.max(5, Math.ceil(seconds / 5) * 5)} s` : `${Math.max(1, Math.round(seconds / 60))} min`);
const span = (seconds) => (seconds < 55 ? `${Math.max(5, Math.ceil(seconds / 5) * 5)} seconds` : `${Math.max(1, Math.round(seconds / 60))} ${Math.round(seconds / 60) <= 1 ? 'minute' : 'minutes'}`);

const TITLE = $('song').textContent;

function buildModes() {
  const open = Object.entries(MODES).filter(([, m]) => !phone || m.phone);
  $('modes').hidden = open.length < 2;
  $('modes').replaceChildren(...open.map(([id, m]) => {
    const label = document.createElement('label');
    label.innerHTML = `<input type="radio" name="mode" value="${id}"${id === mode ? ' checked' : ''}><span>${m.label}</span>`;
    label.firstChild.onchange = () => choose(id);
    return label;
  }));
  if (body.dataset.state !== 'empty') return;
  // Once measured here, the time a song takes is more useful than the download size.
  const m = MODES[mode], rate = +store.get(`rate-${mode}`), size = Math.round(m.files.reduce((s, f) => s + f.bytes, 0) / 1e6);
  $('song').textContent = TITLE;
  $('status').textContent = `${phone ? '' : `${m.note} `}${rate ? `About ${span(rate * 240)} for a 4-minute song.` : `Downloads ${size} MB the first time.`}`;
}
function choose(id) {
  mode = id; store.set('mode', id); buildModes(); buildLanes();
  $('modes').querySelector(':checked')?.focus();
}

// First visit on a computer: start on Best only if a graphics chip can carry it.
if (!store.get('mode') && !phone) {
  navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' }).then((a) => {
    if (a && !a.info?.isFallbackAdapter && !touched && !store.get('mode')) { mode = 'best'; buildModes(); buildLanes(); }
  }).catch(() => {});
}

/* ---------- Lanes ---------- */

const lanes = new Map();

function buildLanes() {
  $('lanes').replaceChildren(); lanes.clear();
  $('lanes').style.setProperty('--n', MODES[mode].stems.length);
  for (const id of Object.keys(STEMS).filter((s) => MODES[mode].stems.includes(s))) {
    const { name } = STEMS[id];
    const el = document.createElement('article');
    el.className = 'lane';
    el.style.setProperty('--c', `var(--${id})`);
    el.innerHTML = `
      <div class="lanehead">
        <strong>${name}</strong>
        <button type="button" class="tog mute" aria-pressed="false" aria-label="Mute ${name.toLowerCase()}">Mute</button>
        <button type="button" class="tog solo" aria-pressed="false" aria-label="Solo ${name.toLowerCase()}">Solo</button>
        <input type="range" class="vol" min="0" max="1.5" step="0.01" value="1" aria-label="${name} volume">
        <button type="button" class="get" aria-label="Download ${name.toLowerCase()}" title="Download ${name.toLowerCase()}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7 11l5 5 5-5M5 20h14"/></svg></button>
      </div>
      <div class="wave"><canvas aria-hidden="true"></canvas></div>`;
    $('lanes').append(el);
    const canvas = el.querySelector('canvas'), wave = el.querySelector('.wave');
    lanes.set(id, { el, canvas, wave });
    const flip = (key) => (e) => {
      const l = song.layers[id];
      l[key] = !l[key]; e.currentTarget.setAttribute('aria-pressed', l[key]); applyMix();
    };
    el.querySelector('.mute').onclick = flip('mute');
    el.querySelector('.solo').onclick = flip('solo');
    const vol = el.querySelector('.vol');
    vol.oninput = () => { song.layers[id].volume = Math.abs(vol.value - 1) < 0.04 ? 1 : +vol.value; applyMix(); };
    vol.ondblclick = () => { vol.value = 1; vol.oninput(); };
    el.querySelector('.get').onclick = (e) => saveLayer(id, e.currentTarget);
    const at = (e) => { const r = wave.getBoundingClientRect(); return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * player.duration; };
    let drag = false;
    wave.onpointerdown = (e) => { if (body.dataset.state !== 'ready') return; drag = e.pointerType !== 'touch'; if (drag) wave.setPointerCapture(e.pointerId); player.seek(at(e)); };
    wave.onpointermove = (e) => { if (drag) player.seek(at(e)); };
    wave.onpointerup = wave.onpointercancel = () => { drag = false; };
    sizes.observe(wave);
  }
}

/* ---------- Waveforms ---------- */

function paint(ctx, p, from, to, w, h, scale, color) {
  const mid = h / 2, dpr = Math.min(devicePixelRatio || 1, 2);
  ctx.fillStyle = color;
  for (const pass of [0, 1]) {
    ctx.globalAlpha = pass ? 1 : 0.5;
    ctx.beginPath();
    for (let x = Math.floor(from * w); x < Math.ceil(to * w); x++) {
      const a = Math.floor(x / w * p.bins), b = Math.max(a + 1, Math.floor((x + 1) / w * p.bins));
      let lo = 0, hi = 0, sq = 0;
      for (let i = a; i < b && i < p.bins; i++) { if (p.min[i] < lo) lo = p.min[i]; if (p.max[i] > hi) hi = p.max[i]; sq += p.sq[i]; }
      if (pass) { const rms = Math.sqrt(sq / ((b - a) * BIN)); lo = Math.max(lo, -rms); hi = Math.min(hi, rms); }
      const top = mid - hi * scale * mid, height = Math.max(dpr, (hi - lo) * scale * mid);
      ctx.rect(x, Math.min(top, mid - dpr / 2), 1, height);
    }
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function drawLane(id) {
  const lane = lanes.get(id);
  if (!lane) return;
  const { canvas } = lane, dpr = Math.min(devicePixelRatio || 1, 2);
  const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
  if (!w || !h) return;
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d'), css = getComputedStyle(document.documentElement);
  const ghost = css.getPropertyValue('--ghost').trim();
  if (!song) { ctx.fillStyle = ghost; ctx.fillRect(0, h / 2 - dpr / 2, w, dpr); return; }
  const p = song.layers[id].peaks, split = song.done ? 1 : p.upTo / p.bins;
  if (split < 1 && song.mix) paint(ctx, song.mix, split, 1, w, h, song.scale, ghost);
  if (split > 0) paint(ctx, p, 0, split, w, h, song.scale, css.getPropertyValue(`--${id}`).trim());
}
const drawAll = () => { for (const id of lanes.keys()) drawLane(id); };
let pending = 0;
const redraw = () => { cancelAnimationFrame(pending); pending = requestAnimationFrame(drawAll); };
const sizes = new ResizeObserver(redraw);
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', redraw);

/* ---------- Loading a song ---------- */

function fail(text) { $('error').textContent = text; $('error').hidden = false; }

async function decode(file) {
  const bytes = await file.arrayBuffer();
  const Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  // Decoding inside a 44.1 kHz context also converts the song to 44.1 kHz.
  const audio = await new Ctx(2, 1, RATE).decodeAudioData(bytes);
  if (audio.sampleRate === RATE) return audio;
  const c = new Ctx(2, Math.ceil(audio.duration * RATE), RATE), src = c.createBufferSource();
  src.buffer = audio; src.connect(c.destination); src.start();
  return c.startRendering();
}

async function open(file) {
  if (!file) return;
  touched = true;
  if (body.dataset.state === 'working') return;
  reset();
  $('song').textContent = file.name.replace(/\.[^.]+$/, '');
  $('status').textContent = 'Reading the song';
  $('progress').removeAttribute('value');
  setState('working');
  const token = (open.token = {});
  let audio;
  try { audio = await decode(file); } catch {
    if (open.token !== token) return;
    reset(); fail(`This browser can't read "${file.name}". Try an MP3, M4A or WAV version of the song.`); return;
  }
  if (open.token !== token) return;
  // Reading a song takes about 32 MB a minute for a moment. Layers go to storage.
  const limit = phone ? 6 : 35;
  if (audio.length > limit * 60 * RATE) {
    const long = clock(audio.length / RATE);
    reset(); fail(`This song is ${long} long. The limit ${phone ? 'on phones and tablets' : 'here'} is ${limit} minutes, so trim it first.`); return;
  }
  if (audio.length < RATE) { reset(); fail('That file is shorter than one second. Choose a longer one.'); return; }

  const { length } = audio, l = audio.getChannelData(0), r = audio.numberOfChannels > 1 ? audio.getChannelData(1) : l;
  audio = null;
  let peak = 1e-4;
  for (let i = 0; i < length; i++) { const v = Math.max(Math.abs(l[i]), Math.abs(r[i])); if (v > peak) peak = v; }
  // 16-bit, scaled so that nothing is clipped: half the memory, no audible loss.
  const pcm = new Int16Array(length * 2), k = 32767 / peak;
  for (let i = 0; i < length; i++) { pcm[2 * i] = Math.round(l[i] * k); pcm[2 * i + 1] = Math.round(r[i] * k); }
  const mix = newPeaks(length);
  addPeaks(mix, (i) => (l[i] + r[i]) / 2, length, 0);
  let top = 0.05;
  for (let i = 0; i < mix.bins; i++) top = Math.max(top, mix.max[i], -mix.min[i]);

  song = { name: $('song').textContent, length, file, mix, scale: 0.94 / top, done: false, layers: {} };
  for (const id of MODES[mode].stems) song.layers[id] = { file: null, crc: 0, parts: [], peaks: newPeaks(length), volume: 1, mute: false, solo: false };
  redraw();
  run(pcm, 1 / k);
}

const OFFLINE = 'The separation model could not be downloaded. Check your internet connection and try again.';

const SPACE = 'There is not enough free storage on this device for the layers. A 4-minute song needs about 170 MB. Free some space and try again.';

const redo = () => { for (const l of Object.values(song.layers)) { l.peaks = newPeaks(song.length); l.parts = []; } redraw(); };

function run(pcm, gain, device = new URLSearchParams(location.search).get('device') || store.get('device')) {
  const status = $('status'), bar = $('progress'), using = mode, seconds = song.length / RATE;
  let began = 0, first = 0, watch = 0;
  const progress = (f) => {
    bar.value = f;
    const spent = performance.now() - began;
    const left = f > 0.02 && spent > 4000 ? `, ${brief(spent / f * (1 - f) / 1000)} left` : '';
    status.textContent = `${Math.floor(f * 100)}%${left}`;
    document.title = `${Math.floor(f * 100)}% ${song.name}`;
  };
  const suggest = (total) => {
    if (using === 'fast' || !$('offer').hidden) return;
    $('offerText').textContent = `${MODES[using].label} ${total ? `needs about ${span(total)} for this song` : 'is slow'} on this device. Fast is several times quicker but rougher.`;
    $('offer').hidden = false;
  };

  song.dir = `kitkat-run-${tab}-${++runs}`;
  store.set('running', `${tab}|${mode}`);
  bar.removeAttribute('value'); status.textContent = 'Starting the separation engine';
  engine = new Worker('engine.js', { type: 'module' });
  engine.onerror = (e) => { e.preventDefault?.(); finish(!navigator.onLine ? OFFLINE : 'The separation engine stopped. It needs a browser from 2023 or later: update this one, or try Chrome, Edge, Firefox or Safari.'); };
  engine.onmessage = ({ data }) => {
    if (!song) return;
    switch (data.type) {
      case 'facts': {
        song.facts = data;
        const unsure = !data.key || data.sure ? '' : ' title="Best guess: the notes also fit another key"';
        $('facts').innerHTML = [data.bpm && `<b>${data.bpm}</b> BPM`, data.key && `<b${unsure}>${data.key}${unsure && '?'}</b>`].filter(Boolean).join(' ');
        break;
      }
      case 'download':
        bar.value = data.loaded / data.total;
        status.textContent = `Downloading the separation model, ${Math.round(data.loaded / 1e6)} of ${Math.round(data.total / 1e6)} MB. This happens once.`;
        break;
      case 'prepare': bar.removeAttribute('value'); status.textContent = 'Starting the separation engine'; break;
      case 'run': began = performance.now(); first = 0; clearTimeout(watch); watch = setTimeout(suggest, 25000, 0); song.onDisk = data.onDisk; song.device = data.device; song.threads = data.threads; bar.value = 0; status.textContent = 'Separating the first part'; break;
      case 'tick': progress(data.done); break;
      case 'fallback': redo(); break;
      case 'slow': // Start again on the processor. If the very first part was slow, go straight there next time.
        if (data.first) store.set('device', 'cpu');
        clearTimeout(watch); stopEngine(); discard(song.dir); redo(); run(data.pcm, gain, 'cpu'); break;
      case 'piece':
        clearTimeout(watch);
        MODES[using].stems.forEach((id, i) => {
          const layer = song.layers[id], p = layer.peaks, shape = data.shapes[i];
          for (const key of ['min', 'max', 'sq']) p[key].set(shape[key], shape.from);
          p.upTo = shape.from + shape.min.length;
          if (data.pieces[i]) layer.parts.push(new Blob([data.pieces[i]]));
        });
        // The first part includes warming up, so speed is measured from the second on.
        if (data.done === 1) first = performance.now();
        else {
          const part = (performance.now() - first) / 1000 / (data.done - 1), rate = part * data.of / seconds;
          store.set(`rate-${using}`, rate.toFixed(3));
          if (part * data.of > 240) suggest(part * data.of);
        }
        progress(data.done / data.of); redraw();
        break;
      case 'done': collect(data).then(() => finish(), () => finish(SPACE)); break;
      case 'error':
        finish({
          network: OFFLINE, space: SPACE,
          memory: mode === 'fast' ? 'This device ran out of memory. Close other tabs, or try a shorter song.' : 'This device ran out of memory. Switch to Fast and try again.',
        }[data.code] || 'The separation stopped unexpectedly. Try again, or switch to Fast.');
    }
  };
  engine.postMessage({ type: 'start', mode, pcm, gain, device, dir: song.dir, facts: !song.facts, lean: phone, gentle: store.get('gentle') === '1' }, [pcm.buffer]);
  navigator.wakeLock?.request('screen').then((w) => { if (engine) wake = w; else w.release(); }).catch(() => {});
}

async function collect({ crcs, onDisk }) {
  const here = song, dir = onDisk ? await (await root()).getDirectoryHandle(here.dir) : null;
  const ids = MODES[mode].stems;
  for (let i = 0; i < ids.length; i++) {
    const l = here.layers[ids[i]];
    l.crc = crcs[i];
    l.file = dir ? await (await dir.getFileHandle(`${ids[i]}.wav`)).getFile() : new Blob([wavHeader(here.length, RATE), ...l.parts]);
    l.parts = [];
  }
}

function stopEngine() {
  store.drop('running'); $('offer').hidden = true;
  engine?.terminate(); engine = null;
  wake?.release().catch(() => {}); wake = null;
  document.title = `${APP_NAME}: split a song into its layers`;
}

function finish(error) {
  stopEngine();
  if (error) { reset(); fail(error); return; }
  store.drop('gentle');
  song.done = true; song.mix = null;
  $('status').textContent = clock(song.length / RATE);
  $('length').textContent = clock(player.duration);
  setState('ready');
  applyMix(); player.show(); redraw();
}

function reset() {
  $('error').hidden = true;
  open.token = null;
  stopEngine(); player.stop(); discard(song?.dir); song = null;
  $('file').value = ''; $('facts').textContent = '';
  setState('empty');
  buildModes(); buildLanes();
}

/* ---------- Player: reads four seconds at a time, all layers on the same tick ---------- */

const PART = RATE * 4;

const player = {
  ctx: null, gains: {}, nodes: new Set(), playing: false, starting: false, offset: 0, t0: Infinity, round: 0,
  get duration() { return song ? song.length / RATE : 0; },
  get position() { return this.playing ? Math.min(this.duration, this.offset + Math.max(0, this.ctx.currentTime - this.t0)) : this.offset; },
  async play() {
    if (!song?.done || this.playing || this.starting) return;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    // Running at the song's own rate lets parts join without a seam.
    if (!this.ctx) { try { this.ctx = new Ctx({ sampleRate: RATE }); } catch { this.ctx = new Ctx(); } }
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch { /* not supported */ }
    this.starting = true;
    const ok = await Promise.race([this.ctx.resume().then(() => true, () => false), new Promise((r) => setTimeout(r, 4000, false))]);
    this.starting = false;
    if (!song?.done) return;
    if (!ok) { fail('No sound output was found. Connect a speaker or headphones and press play again. Downloads still work.'); return; }
    if (this.offset >= this.duration - 0.05) this.offset = 0;
    this.playing = true;
    this.launch();
    $('play').classList.add('playing'); $('play').setAttribute('aria-label', 'Pause');
    this.frame();
  },
  load(from) {
    const n = Math.min(PART, song.length - from);
    return Promise.all(Object.entries(song.layers).map(async ([id, { file }]) => {
      const a = new Int16Array(await file.slice(HEADER + from * 4, HEADER + (from + n) * 4).arrayBuffer());
      const buffer = this.ctx.createBuffer(2, n, RATE), l = buffer.getChannelData(0), r = buffer.getChannelData(1);
      for (let i = 0; i < n; i++) { l[i] = a[2 * i] / 32767; r[i] = a[2 * i + 1] / 32767; }
      return [id, buffer];
    }));
  },
  async launch() {
    const round = ++this.round, { ctx } = this, start = Math.round(this.offset * RATE);
    this.t0 = Infinity; // Holds the position still until sound is ready.
    this.offset = start / RATE;
    for (const id of Object.keys(song.layers)) { const g = (this.gains[id] = ctx.createGain()); g.gain.value = level(id); g.connect(ctx.destination); }
    let base = start, zero = 0;
    try {
      for (let at = start; at < song.length; at += PART) {
        const buffers = await this.load(at);
        if (round !== this.round) return;
        // At the start, or if storage was too slow: begin again from here.
        if (!zero || zero + (at - base) / RATE < ctx.currentTime + 0.01) {
          zero = Math.ceil((ctx.currentTime + 0.06) * ctx.sampleRate) / ctx.sampleRate; base = at;
          this.offset = at / RATE; this.t0 = zero;
        }
        const when = zero + (at - base) / RATE;
        for (const [id, buffer] of buffers) {
          const s = ctx.createBufferSource();
          s.buffer = buffer; s.connect(this.gains[id]); s.start(when);
          this.nodes.add(s); s.onended = () => { s.disconnect(); this.nodes.delete(s); };
        }
        while (when - ctx.currentTime > 5) { await new Promise((r) => setTimeout(r, 500)); if (round !== this.round) return; }
      }
    } catch (e) { if (round === this.round) { console.error(e); this.pause(); fail('The layers could not be read from storage. Split the song again.'); } }
  },
  halt() {
    this.round++;
    for (const s of this.nodes) { s.onended = null; try { s.stop(); } catch { /* already ended */ } s.disconnect(); }
    for (const g of Object.values(this.gains)) g.disconnect();
    this.nodes.clear(); this.gains = {};
  },
  pause() {
    if (!this.playing) return;
    this.offset = this.position; this.playing = false; this.halt();
    $('play').classList.remove('playing'); $('play').setAttribute('aria-label', 'Play');
    this.show();
  },
  stop() { this.pause(); this.offset = 0; },
  seek(t) {
    if (!song?.done) return;
    this.offset = Math.min(this.duration, Math.max(0, t));
    if (this.playing) { this.halt(); this.launch(); }
    this.show();
  },
  show() {
    const t = this.position, f = this.duration ? t / this.duration : 0;
    $('now').textContent = clock(t);
    $('seek').value = f; $('seek').setAttribute('aria-valuetext', `${clock(t)} of ${clock(this.duration)}`);
    $('lanes').style.setProperty('--pos', f);
  },
  frame() {
    if (!this.playing) return;
    this.show();
    if (this.position >= this.duration) { this.pause(); return; }
    requestAnimationFrame(() => this.frame());
  },
};

function level(id) {
  const l = song.layers[id], solo = Object.values(song.layers).some((x) => x.solo);
  return l.mute || (solo && !l.solo) ? 0 : l.volume;
}
function applyMix() {
  for (const [id, lane] of lanes) {
    const v = level(id);
    lane.el.classList.toggle('silent', v === 0);
    if (player.gains[id]) player.gains[id].gain.setTargetAtTime(v, player.ctx.currentTime, 0.015);
  }
  $('saveMix').disabled = [...lanes.keys()].every((id) => level(id) === 0);
}

/* ---------- Downloads ---------- */

let encoder = null, job = 0;
const format = () => document.querySelector('[name=format]:checked').value;

// Makes one file from one or more layers: [{ file, gain }].
function encode(tracks) {
  encoder ??= new Worker('encode.js');
  const id = ++job;
  return new Promise((ok, no) => {
    const hear = ({ data }) => {
      if (data.id !== id) return;
      encoder.removeEventListener('message', hear);
      data.error ? no(new Error(data.error)) : ok(data);
    };
    encoder.addEventListener('message', hear);
    encoder.postMessage({ id, tracks, frames: song.length, format: format(), rate: RATE, header: wavHeader(song.length, RATE) });
  });
}
// A layer is already a WAV file in storage, so only MP3 needs any work.
async function layerFile(id) {
  const { file, crc } = song.layers[id];
  return format() === 'wav' ? { blob: file, size: file.size, crc } : encode([{ file, gain: 1 }]);
}

function offer(parts, name, type) {
  const a = document.createElement('a'), url = URL.createObjectURL(new Blob(parts, { type }));
  a.href = url; a.download = name.replace(/[\\/:*?"<>|]+/g, ' ').trim();
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

const mime = () => (format() === 'mp3' ? 'audio/mpeg' : 'audio/wav');

async function busy(button, text, work) {
  const label = button.classList.contains('get') ? null : button.textContent;
  button.disabled = true; if (label) button.textContent = text;
  $('error').hidden = true;
  try { await work((t) => { if (label) button.textContent = t; }); } catch (e) { console.error(e); fail('The file could not be made, probably because memory or storage ran out. Close other tabs and try again.'); }
  button.disabled = false; if (label) button.textContent = label;
}

const saveLayer = (id, button) => busy(button, '', async () => {
  const f = format(), { blob } = await layerFile(id);
  offer([blob], `${song.name} - ${STEMS[id].name}.${f}`, mime());
});

$('saveMix').onclick = (e) => busy(e.currentTarget, 'Preparing', async () => {
  const f = format(), used = [...lanes.keys()].filter((id) => level(id) > 0);
  const { blob } = await encode(used.map((id) => ({ file: song.layers[id].file, gain: level(id) })));
  offer([blob], `${song.name} - ${used.length === lanes.size ? 'Mix' : used.map((id) => STEMS[id].name).join(' + ')}.${f}`, mime());
});

$('saveAll').onclick = (e) => busy(e.currentTarget, 'Preparing', async (say) => {
  const f = format(), files = [];
  for (const id of lanes.keys()) {
    say(`Preparing ${files.length + 1} of ${lanes.size}`);
    files.push({ name: `${song.name} - ${STEMS[id].name}.${f}`, ...await layerFile(id) });
  }
  offer(zip(files), `${song.name} - layers.zip`, 'application/zip');
});

function zip(files) {
  const parts = [], index = [], now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  let at = 0;
  const head = (sig, size, f, name) => {
    const b = new Uint8Array(size + name.length), v = new DataView(b.buffer), c = sig === 0x02014b50 ? 2 : 0;
    v.setUint32(0, sig, true); if (c) v.setUint16(4, 20, true);
    v.setUint16(4 + c, 20, true); v.setUint16(6 + c, 0x0800, true); v.setUint16(10 + c, time, true); v.setUint16(12 + c, date, true);
    v.setUint32(14 + c, f.crc, true); v.setUint32(18 + c, f.size, true); v.setUint32(22 + c, f.size, true); v.setUint16(26 + c, name.length, true);
    if (c) v.setUint32(42, at, true);
    b.set(name, size);
    return b;
  };
  for (const f of files) {
    const name = new TextEncoder().encode(f.name.replace(/[\\/:*?"<>|]+/g, ' '));
    index.push(head(0x02014b50, 46, f, name));
    const h = head(0x04034b50, 30, f, name);
    parts.push(h, f.blob); at += h.length + f.size;
  }
  const size = index.reduce((s, b) => s + b.length, 0), end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, size, true); end.setUint32(16, at, true);
  return [...parts, ...index, end.buffer];
}

/* ---------- Controls ---------- */

$('file').onchange = (e) => open(e.target.files[0]);
$('cancel').onclick = reset;
$('switch').onclick = () => { const { file } = song; reset(); choose('fast'); open(file); };
$('again').onclick = reset;
$('play').onclick = () => (player.playing ? player.pause() : player.play());
$('seek').oninput = (e) => player.seek(e.target.value * player.duration);

let depth = 0;
const carriesFile = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
addEventListener('dragenter', (e) => { if (carriesFile(e) && body.dataset.state !== 'working') { depth++; body.classList.add('dragging'); } });
addEventListener('dragleave', () => { if (depth && !--depth) body.classList.remove('dragging'); });
addEventListener('dragover', (e) => { if (carriesFile(e)) e.preventDefault(); });
addEventListener('drop', (e) => { if (!carriesFile(e)) return; e.preventDefault(); depth = 0; body.classList.remove('dragging'); open(e.dataTransfer.files[0]); });

addEventListener('keydown', (e) => {
  if (body.dataset.state !== 'ready' || e.ctrlKey || e.metaKey || e.altKey) return;
  const tag = e.target.tagName;
  if (e.key === ' ' && tag !== 'BUTTON' && !(tag === 'INPUT' && e.target.type === 'radio')) { e.preventDefault(); $('play').click(); }
  if (tag === 'INPUT') return;
  if (e.key === 'ArrowLeft') player.seek(player.position - 5);
  if (e.key === 'ArrowRight') player.seek(player.position + 5);
});
addEventListener('beforeunload', (e) => { if (body.dataset.state === 'working') e.preventDefault(); });

addEventListener('pagehide', () => { if (store.get('running')?.startsWith(tab)) store.drop('running'); });

buildModes(); buildLanes();
sweep();
// A tab that vanished in the middle of a song was closed by the system, usually for memory.
(async () => {
  const [id, was] = (store.get('running') || '').split('|');
  if (!id || id === tab || !(await gone(id))) return;
  store.drop('running');
  if (phone) store.set('gentle', '1');
  fail(phone ? 'The last song stopped before it was finished, because the device ran short of memory or the page was closed. KitKat will work more slowly and gently this time.'
    : `The last song stopped before it was finished, because the computer ran short of memory or the page was closed.${was === 'fast' ? '' : ' Fast needs much less memory.'}`);
})();
document.fonts?.ready.then(redraw);

// For testing: lets a script read the current song.
self.kitkat = { get song() { return song; }, player };
