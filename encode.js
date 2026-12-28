// Worker that makes MP3 files and mixes. It reads the layers from storage ten seconds
// at a time, so even long songs need little memory.
importScripts('./vendor/lamejs.iife.js');

const HEADER = 44, STEP = 1152 * 384;

const TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; TABLE[n] = c; }

const read = async (file, from, n) => new Int16Array(await file.slice(HEADER + from * 4, HEADER + (from + n) * 4).arrayBuffer());

async function mixed(tracks, from, n) {
  const sum = new Float32Array(n * 2);
  for (const { file, gain } of tracks) {
    const a = await read(file, from, n);
    for (let i = 0; i < a.length; i++) sum[i] += a[i] * gain;
  }
  return sum;
}

async function make({ tracks, frames, format, rate, header }) {
  // Turn a mix down only if it would distort.
  let scale = 1;
  if (tracks.length > 1 || tracks[0].gain !== 1) {
    let top = 32767;
    for (let at = 0; at < frames; at += STEP) {
      const s = await mixed(tracks, at, Math.min(STEP, frames - at));
      for (let i = 0; i < s.length; i++) { const v = Math.abs(s[i]); if (v > top) top = v; }
    }
    scale = 32767 / top;
  }
  const parts = [];
  let size = 0, crc = ~0;
  const add = (bytes) => {
    if (!bytes.length) return;
    for (let i = 0; i < bytes.length; i++) crc = TABLE[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
    size += bytes.length; parts.push(new Blob([bytes]));
  };
  const mp3 = format === 'mp3' ? new lamejs.Mp3Encoder(2, rate, 320) : null;
  if (!mp3) add(header);
  for (let at = 0; at < frames; at += STEP) {
    const n = Math.min(STEP, frames - at), s = await mixed(tracks, at, n);
    if (!mp3) {
      const out = new Int16Array(n * 2);
      for (let i = 0; i < out.length; i++) out[i] = Math.round(s[i] * scale);
      add(new Uint8Array(out.buffer));
      continue;
    }
    const l = new Int16Array(n), r = new Int16Array(n), bits = [];
    let length = 0;
    for (let i = 0; i < n; i++) { l[i] = Math.round(s[2 * i] * scale); r[i] = Math.round(s[2 * i + 1] * scale); }
    for (let i = 0; i < n; i += 1152) { const b = new Uint8Array(mp3.encodeBuffer(l.subarray(i, i + 1152), r.subarray(i, i + 1152))); bits.push(b); length += b.length; }
    const joined = new Uint8Array(length);
    let p = 0;
    for (const b of bits) { joined.set(b, p); p += b.length; }
    add(joined);
  }
  if (mp3) add(new Uint8Array(mp3.flush()));
  return { blob: new Blob(parts), size, crc: ~crc >>> 0 };
}

onmessage = async ({ data }) => {
  try { postMessage({ id: data.id, ...await make(data) }); } catch (e) { postMessage({ id: data.id, error: String(e?.message || e) }); }
};
