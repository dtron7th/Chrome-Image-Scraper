// Runs the CLIP model off the main thread, so the window stays smooth. Turns a picture or a search term into 512 numbers.
import * as ort from './ort.wasm.min.mjs';
ort.env.wasm.wasmPaths = new URL('./', import.meta.url).href;
ort.env.wasm.numThreads = 1;
ort.env.logLevel = 'error';

const models = {};

async function run(kind, feeds) {
  const s = models[kind], out = await s.run(feeds);
  const name = s.outputNames.find(n => n.endsWith('_embeds')) || s.outputNames.find(n => out[n].dims.length === 2);
  const v = Float32Array.from(out[name].data);
  let len = 0; for (const x of v) len += x * x;
  len = Math.sqrt(len) || 1;
  return v.map(x => x / len);
}

function textFeeds(ids) {
  const t = a => new ort.Tensor('int64', BigInt64Array.from(a, BigInt), [1, a.length]), feeds = { input_ids: t(ids) };
  for (const n of models.text.inputNames) if (n === 'attention_mask') feeds[n] = t(ids.map(() => 1));
  return feeds;
}

let chain = Promise.resolve();   // one at a time
onmessage = ({ data: m }) => {
  chain = chain.then(async () => {
    let vec;
    if (m.cmd === 'load') models[m.kind] = await ort.InferenceSession.create(new Uint8Array(m.buf), { executionProviders: ['wasm'] });
    else if (m.cmd === 'image') vec = await run('image', { [models.image.inputNames[0]]: new ort.Tensor('float32', m.data, [1, 3, 224, 224]) });
    else if (m.cmd === 'text') vec = await run('text', textFeeds(m.ids));
    postMessage({ id: m.id, vec });
  }).catch(e => postMessage({ id: m.id, error: String(e?.message || e) }));
};
