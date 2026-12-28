// Shared by the page and the engine: waveform summaries, WAV headers and checksums.
export const BIN = 1024;

export const newPeaks = (n) => {
  const bins = Math.ceil(n / BIN);
  return { min: new Float32Array(bins), max: new Float32Array(bins), sq: new Float32Array(bins), bins, upTo: 0 };
};

// `at(i)` returns the mono value of frame i of the piece, which begins at `start`.
export function addPeaks(p, at, count, start) {
  for (let i = 0; i < count; i++) {
    const b = Math.floor((start + i) / BIN), v = at(i);
    if (v < p.min[b]) p.min[b] = v; else if (v > p.max[b]) p.max[b] = v;
    p.sq[b] += v * v;
  }
  p.upTo = Math.ceil((start + count) / BIN);
}

export const HEADER = 44;

export function wavHeader(frames, rate) {
  const b = new Uint8Array(HEADER), v = new DataView(b.buffer);
  const text = (at, s) => { for (let i = 0; i < 4; i++) b[at + i] = s.charCodeAt(i); };
  text(0, 'RIFF'); v.setUint32(4, HEADER - 8 + frames * 4, true); text(8, 'WAVE');
  text(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true);
  text(36, 'data'); v.setUint32(40, frames * 4, true);
  return b;
}

const TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; TABLE[n] = c; }
// Continue a CRC-32 over more bytes. Start with 0.
export function crc32(bytes, crc = 0) {
  let c = ~crc;
  for (let i = 0; i < bytes.length; i++) c = TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return ~c >>> 0;
}
