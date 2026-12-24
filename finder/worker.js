// Identifies an item in steps, off the main thread: find it in the photo, read its type, finish and stones, then match it.
import * as ort from './ort.mjs';
import { read, open, json } from './data.js';
let session, meta, net, vecs, key, cells;   // cells: detail vectors of the item in the current photo
const shards = new Map();
const G = 16, S = 224, D = 384;

async function init(k) {
  key = k;
  meta = json(await open('meta.bin', key));
  let got = 0;
  const tick = n => { got += n; postMessage({ type: 'progress', got, total: meta.bytes }); };
  const [wasm, index, model, weights] = await Promise.all([read('ort-wasm.wasm', tick), open(meta.index, key, tick), read(meta.model, tick), read(meta.net.file, tick)]);
  vecs = new Int8Array(index.buffer);
  net = {};
  for (const [name, { shape, scale, at }] of Object.entries(meta.net.parts)) {
    const n = shape.reduce((a, b) => a * b, 1), q = new Int16Array(weights.buffer, at, n), w = new Float32Array(n);
    for (let i = 0; i < n; i++) w[i] = q[i] * scale;
    net[name] = { w, cols: shape.at(-1) };
  }
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmBinary = wasm.buffer;
  ort.env.wasm.wasmPaths = { mjs: new URL('ort-wasm.mjs', import.meta.url).href };
  session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] });
  postMessage({ type: 'ready' });
}
let ready;

// ---------- small maths ----------
function times(x, name, add) { // x · W (+ add)
  const { w, cols } = net[name], out = add ? Float32Array.from(net[add].w) : new Float32Array(cols);
  for (let i = 0; i < x.length; i++) { const v = x[i]; if (v) for (let j = 0, o = i * cols; j < cols; j++) out[j] += v * w[o + j]; }
  return out;
}
const gelu = v => v.map(x => .5 * x * (1 + Math.tanh(Math.sqrt(2 / Math.PI) * (x + .044715 * x ** 3))));
const unit = v => { const n = Math.hypot(...v); return v.map(a => a / n); };
const scaled = (v, a, b, cap = Infinity) => v.map((x, i) => Math.max(-cap, Math.min(cap, (x - net[a].w[i]) / net[b].w[i])));
const softmax = v => { const m = Math.max(...v), e = Array.from(v, x => Math.exp(x - m)), s = e.reduce((a, b) => a + b); return e.map(x => x / s); };

// ---------- picture ----------
function cut(photo, { x, y, side }) {
  const c = new OffscreenCanvas(S, S), g = c.getContext('2d', { willReadFrequently: true }), k = S / side;
  g.fillStyle = '#fff'; g.fillRect(0, 0, S, S); g.imageSmoothingQuality = 'high';
  g.drawImage(photo, S / 2 - x * k, S / 2 - y * k, photo.width * k, photo.height * k);
  return g.getImageData(0, 0, S, S).data;
}
async function look(photo, box) { // the network's view of one square of the photo, and which of its 16x16 cells are the item
  const px = cut(photo, box), x = new Float32Array(3 * S * S);
  for (let i = 0; i < S * S; i++) for (let c = 0; c < 3; c++) x[c * S * S + i] = (px[i * 4 + c] / 255 - meta.mean[c]) / meta.std[c];
  const out = await session.run({ [meta.input]: new ort.Tensor('float32', x, [1, 3, S, S]) });
  const t = out[meta.output].data, w = new Float32Array(G * G), v = new Float32Array(D * 2);
  v.set(t.subarray(0, D), D);
  for (let i = 0; i < G * G; i++) {
    v.set(t.subarray((i + 1) * D, (i + 2) * D));
    const z = times(times(scaled(v, 'seg_mu', 'seg_sd'), 'seg_a', 'seg_b').map(a => Math.max(0, a)), 'seg_c', 'seg_d')[0];
    w[i] = 1 / (1 + Math.exp(-z));
  }
  return { box, px, t, w };
}
function tighten({ w, box }) { // square around the item cells; small stray patches are dropped
  let on = Array.from(w, v => v > .4);
  if (on.filter(Boolean).length < 2) { const cutoff = [...w].sort((a, b) => b - a)[3]; on = Array.from(w, v => v >= cutoff); }
  const grown = on.map((_, i) => { const x = i % G, y = i / G | 0; for (let b = -1; b < 2; b++) for (let a = -1; a < 2; a++) if (x + a >= 0 && x + a < G && y + b >= 0 && y + b < G && on[i + a + b * G]) return true; return false; });
  const label = new Int16Array(G * G), mass = [0];
  for (let i = 0; i < G * G; i++) if (grown[i] && !label[i]) {
    const id = mass.push(0) - 1, todo = [i]; label[i] = id;
    while (todo.length) {
      const j = todo.pop(), x = j % G, y = j / G | 0; if (on[j]) mass[id] += w[j];
      for (let b = -1; b < 2; b++) for (let a = -1; a < 2; a++) { const n = j + a + b * G; if (x + a >= 0 && x + a < G && y + b >= 0 && y + b < G && grown[n] && !label[n]) { label[n] = id; todo.push(n); } }
    }
  }
  const least = .3 * Math.max(...mass), cells = [...label.keys()].filter(i => on[i] && mass[label[i]] > least);
  const xs = cells.map(i => i % G), ys = cells.map(i => i / G | 0), x0 = Math.min(...xs), x1 = Math.max(...xs) + 1, y0 = Math.min(...ys), y1 = Math.max(...ys) + 1, c = box.side / G;
  return { x: box.x - box.side / 2 + (x0 + x1) / 2 * c, y: box.y - box.side / 2 + (y0 + y1) / 2 * c, side: Math.max(x1 - x0, y1 - y0) * c * 1.12 };
}

// ---------- description of the item ----------
function closeups({ w, box }) { // the two squares along the item that hold most of it
  const g = Float32Array.from(w), out = [], at = (x, y) => x < 0 || y < 0 || x >= G || y >= G ? 0 : g[y * G + x];
  for (let n = 0; n < 2; n++) {
    let best = -1, bx = 0, by = 0;
    for (let y = 0; y < G; y++) for (let x = 0; x < G; x++) {
      let s = 0, c = 0;
      for (let b = -3; b < 4; b++) for (let a = -3; a < 4; a++) { const v = at(x + a, y + b); s += v; c += v * Math.exp(-(a * a + b * b) / 4.5); }
      s += c / 14.14 * .01;
      if (s > best) { best = s; bx = x; by = y; }
    }
    if (best < .6 && out.length) { out.push(out[0]); break; }
    let s = 1e-6, cx = 0, cy = 0;
    for (let y = Math.max(0, by - 3); y < Math.min(G, by + 4); y++) for (let x = Math.max(0, bx - 3); x < Math.min(G, bx + 4); x++) { const i = y * G + x; s += g[i]; cx += x * g[i]; cy += y * g[i]; g[i] = 0; }
    const c = box.side / G;
    out.push({ x: box.x - box.side / 2 + (cx / s + .5) * c, y: box.y - box.side / 2 + (cy / s + .5) * c, side: box.side * .45 });
  }
  return out;
}
const mean2 = ([a, b]) => a.map((v, i) => (v + b[i]) / 2);
function pool({ t, w }) { // whole-picture vector, mean and spread of the item's cells
  const total = w.reduce((a, b) => a + b + 1e-3, 0), m = new Float32Array(D), v = new Float32Array(D);
  for (let i = 0; i < G * G; i++) for (let d = 0, q = (w[i] + 1e-3) / total, o = (i + 1) * D; d < D; d++) m[d] += q * t[o + d];
  for (let i = 0; i < G * G; i++) for (let d = 0, q = (w[i] + 1e-3) / total, o = (i + 1) * D; d < D; d++) v[d] += q * (t[o + d] - m[d]) ** 2;
  return [...unit(t.slice(0, D)), ...unit(m), ...unit(v.map(Math.sqrt))];
}
function colour({ px, w }) { // hue and saturation histogram, metal tones and surroundings
  const N = 112, c = new Float32Array(N * N * 3), W = new Float32Array(N * N), bg = [0, 0, 0]; let bw = 0;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x, p = (y * 2 * S + x * 2) * 4;
    for (let k = 0; k < 3; k++) c[i * 3 + k] = (px[p + k] + px[p + 4 + k] + px[p + S * 4 + k] + px[p + S * 4 + 4 + k]) / 1020;
    const u = Math.max(0, Math.min(G - 1, (x + .5) * G / N - .5)), v = Math.max(0, Math.min(G - 1, (y + .5) * G / N - .5)), a = u | 0, b = v | 0, a1 = Math.min(G - 1, a + 1), b1 = Math.min(G - 1, b + 1), f = u - a, g = v - b;
    W[i] = (w[b * G + a] * (1 - f) + w[b * G + a1] * f) * (1 - g) + (w[b1 * G + a] * (1 - f) + w[b1 * G + a1] * f) * g;
    const o = 1 - W[i] + 1e-3; bw += o; for (let k = 0; k < 3; k++) bg[k] += o * c[i * 3 + k];
  }
  for (let k = 0; k < 3; k++) bg[k] /= bw;
  const H = new Float64Array(48), br = new Float64Array(8), m = [0, 0, 0], sd = [0, 0, 0], mx = new Float32Array(N * N); let s = 1e-6, hs = 1e-6;
  for (let i = 0; i < N * N; i++) {
    const [r, g, b] = c.subarray(i * 3, i * 3 + 3), hi = Math.max(r, g, b), d = hi - Math.min(r, g, b), sat = d / (hi + .05);
    W[i] = W[i] ** 2 * (.1 + Math.min(1, Math.max(Math.abs(r - bg[0]), Math.abs(g - bg[1]), Math.abs(b - bg[2])) * 3)); mx[i] = hi; s += W[i];
    const hue = 2 * (hi === r ? ((g - b) / (d + 1e-6) + 6) % 6 : hi === g ? (b - r) / (d + 1e-6) + 2 : (r - g) / (d + 1e-6) + 4), q = W[i] * (.3 + hi);
    H[(sat < .12 ? 0 : sat < .3 ? 1 : sat < .55 ? 2 : 3) * 12 + Math.min(11, hue | 0)] += q; hs += q;
    br[Math.min(7, hi / 1.001 * 8 | 0)] += W[i]; m[0] += r * W[i]; m[1] += g * W[i]; m[2] += b * W[i];
  }
  for (let k = 0; k < 3; k++) m[k] /= s;
  for (let i = 0; i < N * N; i++) for (let k = 0; k < 3; k++) sd[k] += W[i] * (c[i * 3 + k] - m[k]) ** 2;
  const order = Array.from(mx.keys()).sort((a, b) => mx[a] - mx[b]), sum = [0, 1, 2, 3].map(() => [0, 0, 0, 0]); let run = 0;
  for (const i of order) { run += W[i] / s; const z = sum[run < .3 ? 0 : run < .7 ? 1 : run < .92 ? 2 : 3]; for (let k = 0; k < 3; k++) z[k] += c[i * 3 + k] * W[i]; z[3] += W[i]; }
  const tones = sum.flatMap(z => { const [r, g, b] = z[3] ? z.slice(0, 3).map(v => v / z[3]) : m; return [r - g, g - b, (r + g + b) / 3]; });
  return [...Array.from(H, v => Math.sqrt(v / hs)), ...m, ...sd.map(v => Math.sqrt(v / s)), ...Array.from(br, v => v / s), ...tones, ...bg, bg[0] - bg[1], bg[1] - bg[2]];
}

// ---------- close comparison ----------
function details({ t, w }) {
  const order = [...w.keys()].sort((a, b) => w[b] - w[a]), on = order.filter(i => w[i] > .4), pick = on.length > 3 ? on.slice(0, 96) : order.slice(0, 4);
  return pick.map(i => unit(times(Float32Array.from(net.tok_mu.w, (m, d) => t[(i + 1) * D + d] - m), 'tok')));
}
function closeness(at, count, all) { // mean best match of every cell, both ways
  const DIM = meta.detailDim, other = new Float32Array(count).fill(-1); let sum = 0;
  for (const q of cells) {
    let best = -1;
    for (let j = 0; j < count; j++) { let s = 0; for (let k = 0, o = at + j * DIM; k < DIM; k++) s += q[k] * all[o + k]; s /= 127; if (s > best) best = s; if (s > other[j]) other[j] = s; }
    sum += best;
  }
  return (sum / cells.length + other.reduce((a, b) => a + b, 0) / count) / 2;
}
async function compare(rows) { // rows: [row number, file, start, count]
  return Promise.all(rows.map(async ([row, file, start, count]) => {
    if (!shards.has(file)) { const got = open(`t/${file}.bin`, key).then(b => new Int8Array(b.buffer)); got.catch(() => shards.delete(file)); shards.set(file, got); }
    return [row, closeness(start * meta.detailDim, count, await shards.get(file))];
  }));
}

onmessage = async e => {
  if (e.data.key) { ready = init(e.data.key); ready.catch(err => postMessage({ type: 'error', message: String(err) })); return; }
  if (e.data.rows) { const { id, turn, rows } = e.data; postMessage({ type: 'close', id, turn, close: await compare(rows).catch(() => []) }); return; }
  const { id, photo, focus } = e.data, say = (type, more) => postMessage({ type, id, ...more });
  try {
    await ready;
    const whole = { x: photo.width / 2, y: photo.height / 2, side: Math.max(photo.width, photo.height) };
    let v = await look(photo, focus || whole);
    v = await look(photo, tighten(v));
    const closer = tighten(v);
    if (closer.side < v.box.side * .72) v = await look(photo, closer);
    say('item', { box: v.box });
    const near = [];
    for (const box of closeups(v)) near.push(await look(photo, box));
    const x = scaled(Float32Array.from([...pool(v), ...mean2(near.map(pool)), ...colour(v), ...mean2(near.map(colour))]), 'x0', 'x1', 6);
    const h = gelu(times(x, 'H', 'h')), traits = { kind: softmax(times(h, 'K', 'k')), finish: softmax(times(h, 'M', 'm')), stone: softmax(times(h, 'S', 's')) };
    say('traits', traits);
    const a = times(x, 'Aq'), b = times(gelu(times(x, 'Bq', 'bq')), 'Cq'), q = unit(a.map((v, i) => v + b[i]));
    const n = vecs.length / q.length, scores = new Float32Array(n);
    for (let i = 0, o = 0; i < n; i++) { let s = 0; for (let k = 0; k < q.length; k++) s += q[k] * vecs[o++]; scores[i] = s / meta.scale; }
    cells = near.flatMap(details);
    say('scores', { scores });
  } catch (err) { say('failed', { message: String(err) }); }
};
