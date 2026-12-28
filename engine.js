// Runs in a Web Worker. Takes a stereo song and writes each layer straight to the
// browser's storage as it is made, so memory use stays flat however long the song is.
import { ORT_BASES, MODES, RATE } from './config.js';
import { BIN, HEADER, newPeaks, addPeaks, wavHeader, crc32 } from './audio.js';
import { analyze } from './analyze.js';
import { widen, forget } from './widen.js';

const N = 4096, HOP = 1024, HALF = N / 2, BINS = HALF + 1;
const MODEL_CACHE = 'kitkat-models-v1';

/* ---------- FFT: both channels in one complex transform ---------- */

const COS = new Float64Array(HALF), SIN = new Float64Array(HALF), REV = new Uint16Array(N);
for (let i = 0; i < HALF; i++) { COS[i] = Math.cos(2 * Math.PI * i / N); SIN[i] = Math.sin(2 * Math.PI * i / N); }
for (let i = 0, bits = Math.log2(N); i < N; i++) {
  let r = 0;
  for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
  REV[i] = r;
}
const WIN = new Float64Array(N);
for (let i = 0; i < N; i++) WIN[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);

const re = new Float64Array(N), im = new Float64Array(N);

function fft(sign) {
  for (let i = 0; i < N; i++) {
    const j = REV[i];
    if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let size = 2; size <= N; size <<= 1) {
    const half = size >> 1, step = N / size;
    for (let s = 0; s < N; s += size) {
      for (let k = 0, t = 0; k < half; k++, t += step) {
        const a = s + k, b = a + half, wr = COS[t], wi = sign * SIN[t];
        const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
      }
    }
  }
}

// After fft(-1) on L + iR: spectrum of each channel at bin k, written to `u`.
const u = new Float64Array(4);
function unpack(k) {
  const m = (N - k) & (N - 1), ar = re[k], ai = im[k], br = re[m], bi = im[m];
  u[0] = (ar + br) / 2; u[1] = (ai - bi) / 2; u[2] = (ai + bi) / 2; u[3] = (br - ar) / 2;
}
// The reverse: place both channels' bin k into the complex buffer.
function pack(k, lr, li, rr, ri) {
  re[k] = lr - ri; im[k] = li + rr;
  if (k > 0 && k < HALF) { re[N - k] = lr + ri; im[N - k] = rr - li; }
}

/* ---------- Loading ---------- */

const say = (type, data = {}, transfer = []) => self.postMessage({ type, ...data }, transfer);
const runtimes = {};

let lean = false, gentle = false; // Set on phones; gentle after a crash.

function threads() {
  if (!self.crossOriginIsolated || gentle) return 1;
  const cores = navigator.hardwareConcurrency || 2;
  // Phones keep most cores free, so the system stays responsive and cool.
  if (lean) return Math.min(2, cores);
  return Math.min(8, cores > 4 ? Math.ceil(cores / 2) + 1 : cores);
}
// On phones, pause after each stretch of work in proportion to how long it took.
const rest = (ms) => (lean ? new Promise((r) => setTimeout(r, ms * (gentle ? 1 : 0.3))) : null);

async function loadRuntime(kind) {
  if (runtimes[kind]) return runtimes[kind];
  let last;
  for (const base of ORT_BASES) {
    try {
      const mod = await import(`${base}ort.${kind}.min.mjs`);
      const ort = mod.default?.InferenceSession ? mod.default : mod;
      ort.env.wasm.wasmPaths = base;
      ort.env.wasm.numThreads = threads();
      ort.env.logLevel = 'error';
      return (runtimes[kind] = ort);
    } catch (e) { last = e; }
  }
  throw Object.assign(new Error('The audio engine could not be downloaded.'), { code: 'network', cause: last });
}

let inbox = null; // Reused for every model file, so four downloads cost the memory of one.

async function readAll(res, bytes, onBytes) {
  if (!res.body?.getReader) { const b = new Uint8Array(await res.arrayBuffer()); onBytes(b.length); return b; }
  if (!inbox || inbox.length < bytes) inbox = new Uint8Array(bytes);
  const reader = res.body.getReader(), out = inbox;
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.length > bytes) throw new Error('file is larger than expected');
    out.set(value, size); size += value.length; onBytes(value.length);
  }
  return out.subarray(0, size);
}

async function fetchModel(file, onBytes) {
  let cache = null;
  try { cache = await caches.open(MODEL_CACHE); } catch { /* private window: carry on without saving */ }
  if (cache) {
    for (const url of file.urls) {
      const hit = await cache.match(url).catch(() => null);
      if (!hit) continue;
      const b = await readAll(hit, file.bytes, () => {}).catch(() => []);
      if (b.length === file.bytes) { onBytes(b.length, true); return b; }
      await cache.delete(url).catch(() => {});
    }
  }
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    for (const url of file.urls) {
      let got = 0;
      try {
        const res = await fetch(url, { mode: 'cors', credentials: 'omit' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const b = await readAll(res, file.bytes, (n) => { got += n; onBytes(n, false); });
        if (b.length !== file.bytes) throw new Error(`expected ${file.bytes} bytes, got ${b.length}`);
        if (cache) await cache.put(url, new Response(b, { headers: { 'Content-Type': 'application/octet-stream' } })).catch(() => {});
        return b;
      } catch (e) { last = e; onBytes(-got, false); }
    }
    await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
  }
  throw Object.assign(new Error(`The separation model could not be downloaded (${last?.message}).`), { code: 'network' });
}

// Hands each file to `use` as it arrives, so only one is in memory at a time.
async function fetchFiles(mode, use) {
  const total = mode.files.reduce((s, f) => s + f.bytes, 0);
  let loaded = 0, shown = 0;
  for (const f of mode.files) {
    await use(await fetchModel(f, (n, cached) => {
      loaded += n;
      if (!cached && (Math.abs(loaded - shown) > total / 200 || loaded >= total)) { shown = loaded; say('download', { loaded, total }); }
    }));
  }
}

const finite = (a) => { for (let i = 0; i < a.length; i += 97) if (!Number.isFinite(a[i])) return false; return true; };

/* ---------- Demucs: best quality ---------- */

// One part (8 seconds of music) should take a second or two on a graphics chip. If it
// takes longer than this, the processor is the better choice.
const GPU_PATIENCE = 30000;

const SEG = 343980, STRIDE = SEG * 0.9, FRAMES = 336, FBINS = 2048, PAD = 1536;

const reflect = (i, len) => { const p = 2 * (len - 1); i = ((i % p) + p) % p; return i >= len ? p - i : i; };

async function demucs(session, ort, gpu, pcm, gain, names, onPiece) {
  const total = pcm.length / 2, S = names.length, scale = 1 / Math.sqrt(N);

  let mean = 0, sq = 0;
  for (let i = 0; i < total; i++) mean += (pcm[2 * i] + pcm[2 * i + 1]) * gain / 2;
  mean /= total;
  for (let i = 0; i < total; i++) { const d = (pcm[2 * i] + pcm[2 * i + 1]) * gain / 2 - mean; sq += d * d; }
  const std = Math.sqrt(sq / Math.max(1, total - 1)) + 1e-8;

  const wave = new Float32Array(2 * SEG), sr = new Float32Array(2 * FBINS * FRAMES), si = new Float32Array(2 * FBINS * FRAMES);
  // The model's own padding (1536) followed by the usual half-window reflect.
  const inner = PAD * 2 + FRAMES * HOP, full = inner + N;
  const map = new Int32Array(full);
  for (let i = 0; i < full; i++) map[i] = reflect(reflect(i - HALF, inner) - PAD, SEG);

  const synthLen = (FRAMES + 3) * HOP + N, trim = HALF + PAD;
  const env = new Float64Array(synthLen), sl = new Float64Array(synthLen), srr = new Float64Array(synthLen);
  for (let f = 0; f < FRAMES + 4; f++) for (let i = 0; i < N; i++) env[f * HOP + i] += WIN[i] * WIN[i];

  const acc = names.map(() => [new Float32Array(SEG), new Float32Array(SEG)]), weight = new Float32Array(SEG);
  const starts = [0];
  while (starts.at(-1) + SEG < total) starts.push(starts.at(-1) + STRIDE);

  for (let n = 0; n < starts.length; n++) {
    const start = starts[n], len = Math.min(SEG, total - start), lead = (SEG - len) >> 1;
    for (let i = 0; i < SEG; i++) {
      const p = start - lead + i, ok = p >= 0 && p < total;
      wave[i] = ok ? (pcm[2 * p] * gain - mean) / std : 0;
      wave[SEG + i] = ok ? (pcm[2 * p + 1] * gain - mean) / std : 0;
    }
    const cs = FBINS * FRAMES;
    for (let f = 0; f < FRAMES; f++) {
      const at = (f + 2) * HOP;
      for (let i = 0; i < N; i++) { const s = map[at + i]; re[i] = wave[s] * WIN[i]; im[i] = wave[SEG + s] * WIN[i]; }
      fft(-1);
      for (let k = 0; k < FBINS; k++) {
        unpack(k);
        const o = k * FRAMES + f;
        sr[o] = u[0] * scale; si[o] = u[1] * scale; sr[cs + o] = u[2] * scale; si[cs + o] = u[3] * scale;
      }
    }

    const feeds = {
      spec_real: new ort.Tensor('float32', sr, [1, 2, FBINS, FRAMES]),
      spec_imag: new ort.Tensor('float32', si, [1, 2, FBINS, FRAMES]),
      audio: new ort.Tensor('float32', wave, [1, 2, SEG]),
    };
    if (gpu) for (const f of ['validation', 'out-of-memory', 'internal']) gpu.pushErrorScope(f);
    let out, gpuError = null, timer;
    try {
      const run = session.run(feeds);
      out = await (gpu ? Promise.race([run, new Promise((_, no) => { timer = setTimeout(no, GPU_PATIENCE, Object.assign(new Error('Graphics chip too slow'), { code: 'slow' })); })]) : run);
    } catch (e) {
      if (e.code === 'slow') { e.first = n === 0; throw e; } // The chip is still busy: waiting for its error scopes would hang.
      gpuError = e;
    } finally { clearTimeout(timer); }
    if (gpu) {
      for (let i = 0; i < 3; i++) { const e = await gpu.popErrorScope().catch(() => null); if (e) gpuError = e; }
    }
    if (gpuError) throw new Error(gpuError.message);
    const or = out.out_spec_real.data, oi = out.out_spec_imag.data, ow = out.out_wave.data;
    if (!finite(or) || !finite(ow)) throw new Error('The graphics chip returned invalid numbers.');

    const last = n === starts.length - 1, half = SEG / 2;
    const tri = (i) => (i < half ? i + 1 : SEG - i) / half;
    for (let i = 0; i < len; i++) weight[i] += tri(i + lead);

    for (let s = 0; s < S; s++) {
      sl.fill(0); srr.fill(0);
      const b0 = s * 2 * cs, b1 = b0 + cs;
      for (let f = 0; f < FRAMES; f++) {
        for (let k = 0; k < FBINS; k++) { const o = k * FRAMES + f; pack(k, or[b0 + o], oi[b0 + o], or[b1 + o], oi[b1 + o]); }
        re[HALF] = im[HALF] = 0; im[0] = or[b1 + f]; re[0] = or[b0 + f];
        fft(1);
        const at = (f + 2) * HOP;
        for (let i = 0; i < N; i++) { sl[at + i] += re[i] * WIN[i]; srr[at + i] += im[i] * WIN[i]; }
      }
      const w0 = s * 2 * SEG, w1 = w0 + SEG, [al, ar] = acc[s];
      for (let i = 0; i < len; i++) {
        const j = i + lead, e = trim + j, g = scale / env[e], w = tri(j);
        al[i] += ((sl[e] * g + ow[w0 + j]) * std + mean) * w;
        ar[i] += ((srr[e] * g + ow[w1 + j]) * std + mean) * w;
      }
    }
    for (const t of Object.values(feeds)) t.dispose?.();
    for (const t of Object.values(out)) t.dispose?.();

    // Everything before the next segment's start is final.
    const ready = last ? len : STRIDE;
    const layers = acc.map(([al, ar]) => {
      const l = new Float32Array(ready), r = new Float32Array(ready);
      for (let i = 0; i < ready; i++) { l[i] = al[i] / weight[i]; r[i] = ar[i] / weight[i]; }
      al.copyWithin(0, ready); al.fill(0, SEG - ready); ar.copyWithin(0, ready); ar.fill(0, SEG - ready);
      return [l, r];
    });
    weight.copyWithin(0, ready); weight.fill(0, SEG - ready);
    onPiece(start, layers, n + 1, starts.length);
  }
}

/* ---------- Spleeter: fast ---------- */

const T = 512, EDGE = 32, CORE = T - 2 * EDGE, F = 1536, FRONT = N - HOP;

async function spleeter(sessions, ort, pcm, gain, names, onPiece) {
  const total = pcm.length / 2, frames = Math.ceil((FRONT + total) / HOP), chunks = Math.ceil(frames / CORE);
  const mag = new Float32Array(2 * T * F), spec = new Float32Array(CORE * BINS * 4);
  const span = CORE * HOP + N, S = names.length;
  const acc = names.map(() => [new Float64Array(span), new Float64Array(span)]), env = new Float64Array(span);

  for (let c = 0; c < chunks; c++) {
    const first = c * CORE;
    mag.fill(0);
    for (let t = 0; t < T; t++) {
      const f = first - EDGE + t;
      if (f < 0 || f >= frames) continue;
      const at = f * HOP - FRONT;
      for (let i = 0; i < N; i++) { const p = at + i, ok = p >= 0 && p < total; const w = ok ? WIN[i] * gain : 0; re[i] = ok ? pcm[2 * p] * w : 0; im[i] = ok ? pcm[2 * p + 1] * w : 0; }
      fft(-1);
      const core = t >= EDGE && t < EDGE + CORE ? (t - EDGE) * BINS * 4 : -1;
      for (let k = 0; k < BINS; k++) {
        unpack(k);
        if (k < F) { mag[t * F + k] = Math.hypot(u[0], u[1]); mag[(T + t) * F + k] = Math.hypot(u[2], u[3]); }
        if (core >= 0) spec.set(u, core + k * 4);
      }
    }

    const est = [], x = new ort.Tensor('float32', mag, [2, 1, T, F]);
    for (const s of sessions) {
      const t0 = performance.now(), out = await s.run({ x });
      if (!finite(out.y.data)) throw new Error('The model returned invalid numbers.');
      est.push(new Float32Array(out.y.data)); out.y.dispose?.();
      say('tick', { done: (c + est.length / S) / chunks });
      await rest(performance.now() - t0);
    }

    const n = Math.min(CORE, frames - first), tail = new Float64Array(2);
    for (let t = 0; t < n; t++) for (let i = 0; i < N; i++) env[t * HOP + i] += WIN[i] * WIN[i];
    const sumL = new Float64Array(F), sumR = new Float64Array(F);
    for (let t = 0; t < n; t++) {
      const el = (EDGE + t) * F, er = (T + EDGE + t) * F, base = t * BINS * 4;
      for (let k = 0; k < F; k++) {
        let a = 1e-10, b = 1e-10;
        for (const e of est) { a += e[el + k] * e[el + k]; b += e[er + k] * e[er + k]; }
        sumL[k] = a; sumR[k] = b;
      }
      for (let s = 0; s < S; s++) {
        const e = est[s];
        tail.fill(0);
        for (let k = 0; k < F; k++) {
          const ml = (e[el + k] * e[el + k] + 1e-10 / S) / sumL[k], mr = (e[er + k] * e[er + k] + 1e-10 / S) / sumR[k], o = base + k * 4;
          tail[0] += ml; tail[1] += mr;
          pack(k, spec[o] * ml, spec[o + 1] * ml, spec[o + 2] * mr, spec[o + 3] * mr);
        }
        // Above 16 kHz the model has no opinion: carry the average up.
        const tl = tail[0] / F, tr = tail[1] / F;
        for (let k = F; k < BINS; k++) { const o = base + k * 4; pack(k, spec[o] * tl, spec[o + 1] * tl, spec[o + 2] * tr, spec[o + 3] * tr); }
        fft(1);
        const [al, ar] = acc[s], at = t * HOP;
        for (let i = 0; i < N; i++) { al[at + i] += re[i] * WIN[i] / N; ar[at + i] += im[i] * WIN[i] / N; }
      }
    }

    const last = c === chunks - 1, from = first * HOP - FRONT, to = last ? total : (first + CORE) * HOP - FRONT;
    const start = Math.max(0, from), size = to - start, skip = start - from;
    const layers = acc.map(([al, ar]) => {
      const l = new Float32Array(size), r = new Float32Array(size);
      for (let i = 0; i < size; i++) { const e = env[skip + i]; if (e > 1e-8) { l[i] = al[skip + i] / e; r[i] = ar[skip + i] / e; } }
      al.copyWithin(0, CORE * HOP); al.fill(0, N); ar.copyWithin(0, CORE * HOP); ar.fill(0, N);
      return [l, r];
    });
    env.copyWithin(0, CORE * HOP); env.fill(0, N);
    onPiece(start, layers, c + 1, chunks);
  }
}

/* ---------- Where finished layers go ---------- */

// Each layer becomes a WAV file in the browser's private storage. Where that is not
// available (some private windows), the pieces are handed to the page instead.
async function openSink(names, frames, dir) {
  const header = wavHeader(frames, RATE);
  let handles = [];
  try {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle(dir, { create: true });
    for (const n of names) {
      const h = await (await folder.getFileHandle(`${n}.wav`, { create: true })).createSyncAccessHandle();
      handles.push(h);
      await h.truncate(HEADER + frames * 4); // Claims the space now rather than failing halfway.
      h.write(header, { at: 0 });
    }
  } catch (e) {
    console.info('Storage not available, keeping layers in memory:', e?.name);
    for (const h of handles) try { h.close(); } catch { /* already closed */ }
    handles = null;
  }
  let peaks, crcs;
  const sink = {
    onDisk: !!handles,
    begin() { peaks = names.map(() => newPeaks(frames)); crcs = names.map(() => crc32(header)); },
    piece(start, layers, done, of) {
      const shapes = [], pieces = [], transfer = [];
      layers.forEach(([l, r], s) => {
        const n = l.length, out = new Int16Array(n * 2);
        for (let i = 0; i < n; i++) {
          const a = l[i] * 32767, b = r[i] * 32767;
          out[2 * i] = a > 32767 ? 32767 : a < -32768 ? -32768 : Math.round(a);
          out[2 * i + 1] = b > 32767 ? 32767 : b < -32768 ? -32768 : Math.round(b);
        }
        addPeaks(peaks[s], (i) => (l[i] + r[i]) / 2, n, start);
        const from = Math.floor(start / BIN), to = peaks[s].upTo, p = peaks[s];
        shapes.push({ from, min: p.min.slice(from, to), max: p.max.slice(from, to), sq: p.sq.slice(from, to) });
        const bytes = new Uint8Array(out.buffer);
        crcs[s] = crc32(bytes, crcs[s]);
        if (handles) {
          if (handles[s].write(bytes, { at: HEADER + start * 4 }) !== bytes.length) throw Object.assign(new Error('Storage is full'), { code: 'space' });
        } else { pieces.push(out.buffer); transfer.push(out.buffer); }
      });
      say('piece', { shapes, pieces, done, of }, transfer);
    },
    close() { for (const h of handles || []) try { h.flush(); h.close(); } catch { /* already closed */ } handles = handles && []; return crcs; },
  };
  sink.begin();
  return sink;
}

/* ---------- Job ---------- */

async function hasGpu() {
  try {
    const a = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
    return !!a && !a.info?.isFallbackAdapter; // A fallback adapter only imitates a graphics chip.
  } catch { return false; }
}

self.onmessage = async ({ data }) => {
  if (data.type !== 'start') return;
  const mode = MODES[data.mode], { pcm, gain } = data;
  lean = data.lean; gentle = data.gentle;
  let sink = null;
  try {
    if (data.facts) { try { say('facts', analyze(pcm, RATE)); } catch (e) { console.warn('Could not find tempo and key:', e); } }
    const open = async () => { sink = await openSink(mode.stems, pcm.length / 2, data.dir); };

    if (mode.kind === 'spleeter') {
      const ort = await loadRuntime('wasm'), sessions = [];
      // 'basic' takes about 20% longer but needs 115 MB less, which matters on phones.
      await fetchFiles(mode, async (file) => {
        sessions.push(await ort.InferenceSession.create(widen(file), { executionProviders: ['wasm'], graphOptimizationLevel: lean ? 'basic' : 'all', logSeverityLevel: 3 }));
      });
      inbox = null; forget();
      await open();
      say('run', { device: 'cpu', threads: ort.env.wasm.numThreads, onDisk: sink.onDisk });
      await spleeter(sessions, ort, pcm, gain, mode.stems, sink.piece);
    } else {
      let file;
      await fetchFiles(mode, (f) => { file = f; });
      await open();
      const order = data.device === 'gpu' || (data.device !== 'cpu' && await hasGpu()) ? ['webgpu', 'wasm'] : ['wasm'];
      for (const ep of order) {
        let session;
        try {
          say('prepare', { device: ep === 'webgpu' ? 'gpu' : 'cpu' });
          const ort = await loadRuntime(ep);
          session = await ort.InferenceSession.create(file, { executionProviders: [ep], graphOptimizationLevel: 'all', logSeverityLevel: 3 });
          const gpu = ep === 'webgpu' ? await ort.env.webgpu.device : null;
          say('run', { device: gpu ? 'gpu' : 'cpu', threads: ort.env.wasm.numThreads, onDisk: sink.onDisk });
          await demucs(session, ort, gpu, pcm, gain, mode.stems, sink.piece);
          break;
        } catch (e) {
          if (e.code === 'slow') { sink.close(); say('slow', { pcm, first: e.first }, [pcm.buffer]); return; }
          if (e.code === 'network' || e.code === 'space' || ep === order.at(-1)) throw e;
          console.warn('Graphics chip failed, switching to the processor:', e);
          await session?.release().catch(() => {});
          sink.begin();
          say('fallback');
        }
      }
    }
    say('done', { crcs: sink.close(), onDisk: sink.onDisk });
  } catch (e) {
    console.error(e);
    try { sink?.close(); } catch { /* nothing left to close */ }
    const text = String(e?.message || e);
    const memory = /alloc|memory|OOM|RangeError/i.test(text + e?.name);
    say('error', { code: e.code || (memory ? 'memory' : 'other'), message: text });
  }
};
