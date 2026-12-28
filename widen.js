// The Fast models are published with 16-bit numbers to halve the download, but 16-bit
// arithmetic overflows on some songs and ruins them. This rewrites a model file so that
// it calculates in 32 bits. An ONNX file is a protocol buffer: nested, tagged fields.

const F16 = 10, F32 = 1;

const TABLE = new Float32Array(65536);
for (let h = 0; h < 65536; h++) {
  const s = h >> 15 ? -1 : 1, e = (h >> 10) & 31, m = h & 1023;
  TABLE[h] = e === 31 ? (m ? NaN : s * Infinity) : e ? s * (1 + m / 1024) * 2 ** (e - 15) : s * m * 2 ** -24;
}

function varint(n) { const out = []; while (n > 127) { out.push((n % 128) | 128); n = Math.floor(n / 128); } out.push(n); return Uint8Array.from(out); }

// Splits a message into its fields: { id, type, raw (whole field), body, value }.
function* fields(b) {
  let p = 0;
  const read = () => { let r = 0, m = 1, c; do { c = b[p++]; r += (c & 127) * m; m *= 128; } while (c & 128); return r; };
  while (p < b.length) {
    const from = p, tag = read(), id = Math.floor(tag / 8), type = tag & 7;
    let body = null, value = 0;
    if (type === 0) value = read();
    else if (type === 2) { const n = read(); body = b.subarray(p, p + n); p += n; }
    else p += type === 1 ? 8 : 4;
    yield { id, type, raw: b.subarray(from, p), body, value };
  }
}

const size = (parts) => parts.reduce((s, a) => s + a.length, 0);
const wrap = (id, parts) => [varint(id * 8 + 2), varint(size(parts)), ...parts];
const number = (id, n) => [varint(id * 8), varint(n)];
const text = (b) => String.fromCharCode(...b);

function tensor(b) {
  const all = [...fields(b)];
  if (!all.some((f) => f.id === 2 && f.value === F16)) return [b];
  return all.flatMap((f) => {
    if (f.id === 2) return number(2, F32);
    if (f.id === 9) return wrap(9, [{ half: f.body, length: f.body.length * 2 }]); // Raw data, widened below.
    if (f.id === 5) throw new Error('unexpected model layout');
    return [f.raw];
  });
}

function node(b) {
  const cast = [...fields(b)].some((f) => f.id === 4 && text(f.body) === 'Cast');
  return [...fields(b)].flatMap((f) => (f.id !== 5 ? [f.raw] : wrap(5, [...fields(f.body)].flatMap((a) => {
    if (a.id === 5 && a.type === 2) return wrap(5, tensor(a.body));
    if (cast && a.id === 3 && a.value === F16) return number(3, F32);
    return [a.raw];
  }))));
}

let room = null; // One buffer for every model: the engine takes its own copy.
export const forget = () => { room = null; };

// The result is only valid until the next call.
export function widen(file) {
  const graph = (b) => [...fields(b)].flatMap((f) => {
    if (f.id === 1) return wrap(1, node(f.body));
    if (f.id === 5) return wrap(5, tensor(f.body));
    return f.id === 13 ? [] : [f.raw]; // Type notes for inner values, which no longer hold.
  });
  const parts = [...fields(file)].flatMap((f) => (f.id === 7 ? wrap(7, graph(f.body)) : [f.raw]));
  const total = size(parts);
  if (!room || room.length < total) room = new Uint8Array(total + 1024);
  const view = new DataView(room.buffer);
  let at = 0;
  for (const p of parts) {
    if (p.half) for (let i = 0, o = at; i < p.half.length; i += 2, o += 4) view.setFloat32(o, TABLE[p.half[i] | (p.half[i + 1] << 8)], true);
    else room.set(p, at);
    at += p.length;
  }
  return room.subarray(0, total);
}
