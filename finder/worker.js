// Runs the vision model and the nearest-image search off the main thread.
import * as ort from './ort.mjs';
import { read, open, json } from './data.js';
let session, meta, vecs;

async function init(key) {
  meta = json(await open('meta.bin', key));
  let got = 0;
  const tick = n => { got += n; postMessage({ type: 'progress', got, total: meta.bytes }); };
  const [wasm, index, model] = await Promise.all([read('ort-wasm.wasm', tick), open(meta.index, key, tick), read(meta.model, tick)]);
  vecs = new Int8Array(index.buffer);
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmBinary = wasm.buffer;
  ort.env.wasm.wasmPaths = { mjs: new URL('ort-wasm.mjs', import.meta.url).href };
  session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] });
  postMessage({ type: 'ready' });
}
let ready;

async function embed(rgba) {
  const s = meta.size, x = new Float32Array(3 * s * s);
  for (let i = 0; i < s * s; i++)
    for (let c = 0; c < 3; c++)
      x[c * s * s + i] = (rgba[i * 4 + c] / 255 - meta.mean[c]) / meta.std[c];
  const out = await session.run({ [meta.input]: new ort.Tensor('float32', x, [1, 3, s, s]) });
  const v = out[meta.output].data.slice(0, meta.dim);   // pooled vector, or the CLS token
  const len = Math.hypot(...v);
  return v.map(a => a / len);
}

onmessage = async e => {
  if (e.data.key) { ready = init(e.data.key); ready.catch(err => postMessage({ type: 'error', message: String(err) })); return; }
  const { id, crops } = e.data;
  try {
    await ready;
    const d = meta.dim, n = vecs.length / d, best = new Float32Array(n).fill(-1);
    for (const c of crops) {
      const q = await embed(c);
      for (let i = 0; i < n; i++) {
        let s = 0;
        for (let k = 0, o = i * d; k < d; k++) s += q[k] * vecs[o + k];
        s /= meta.scale;
        if (s > best[i]) best[i] = s;
      }
    }
    postMessage({ type: 'scores', id, scores: best }, [best.buffer]);
  } catch (err) { postMessage({ type: 'failed', id, message: String(err) }); }
};
