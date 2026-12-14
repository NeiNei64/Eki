// Piper en euskera servido desde la propia web. Sustituye a @mintplex-labs/piper-tts-web
// (mismas funciones: predict, download, PATH_MAP, TtsSession). Ver LICENCIAS.txt
const BASE = new URL('.', import.meta.url).href;
const CACHE = 'eki-voces-v1'; // no empieza por "eki-pdf-": el service worker no la borra
const PARTES = 3;
const MOTOR = ['ort.wasm.min.js', 'ort-wasm-simd.wasm', 'piper_phonemize.js', 'piper_phonemize.wasm', 'piper_phonemize.data'];

export const PATH_MAP = {};
export const TtsSession = { _instance: null };

async function pedir(archivo) {
  const url = BASE + archivo;
  let cache;
  try { cache = await caches.open(CACHE); const hit = await cache.match(url); if (hit) return hit; } catch (e) {}
  const r = await fetch(url);
  if (!r.ok) throw new Error('Falta el archivo ' + archivo);
  try { if (cache) await cache.put(url, r.clone()); } catch (e) { console.warn('voz sin guardar', e); }
  return r;
}
const bytes = async f => (await pedir(f)).arrayBuffer();
const deVoz = id => [id + '.onnx.json', ...Array.from({ length: PARTES }, (_, i) => `${id}.onnx.part${i}`)];

let motor, actual = '', sesion, config;
async function preparar() {
  const [ortJs, ortWasm, phJs, wasm, data] = await Promise.all(MOTOR.map(bytes));
  const texto = b => new TextDecoder().decode(b);
  const ort = new Function(texto(ortJs) + ';return ort')();
  const fonemizar = new Function(texto(phJs) + ';return createPiperPhonemize')();
  ort.env.wasm.numThreads = 1;
  // se le pasa la copia guardada, para que funcione sin conexión
  ort.env.wasm.wasmPaths = { 'ort-wasm-simd.wasm': URL.createObjectURL(new Blob([ortWasm], { type: 'application/wasm' })) };
  return { ort, fonemizar, wasm, data };
}

async function cargar(id) {
  motor ??= await preparar().catch(e => { motor = null; throw e; });
  if (actual === id) return;
  const [json, ...partes] = await Promise.all(deVoz(id).map(bytes));
  const modelo = new Uint8Array(await new Blob(partes).arrayBuffer());
  config = JSON.parse(new TextDecoder().decode(json));
  sesion = await motor.ort.InferenceSession.create(modelo);
  actual = id;
}

async function fonemas(texto) {
  let salida, error = '';
  const m = await motor.fonemizar({
    print: t => { salida = t; }, printErr: t => { error += t; },
    wasmBinary: motor.wasm, getPreloadedPackage: () => motor.data
  });
  m.callMain(['-l', config.espeak.voice, '--input', JSON.stringify([{ text: texto }]), '--espeak_data', '/espeak-ng-data']);
  if (!salida) throw new Error(error || 'No se pudo leer el texto');
  return JSON.parse(salida).phoneme_ids;
}

function wav(pcm, hz) {
  const v = new DataView(new ArrayBuffer(44 + pcm.length * 2));
  const txt = (p, s) => [...s].forEach((c, i) => v.setUint8(p + i, c.charCodeAt(0)));
  txt(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); txt(8, 'WAVEfmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, hz, true); v.setUint32(28, hz * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  txt(36, 'data'); v.setUint32(40, pcm.length * 2, true);
  pcm.forEach((x, i) => v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x)) * 32767, true));
  return new Blob([v], { type: 'audio/wav' });
}

export async function predict({ text, voiceId }) {
  await cargar(voiceId);
  const ids = await fonemas(text.trim()), i = config.inference, { Tensor } = motor.ort;
  const { output } = await sesion.run({
    input: new Tensor('int64', BigInt64Array.from(ids, x => BigInt(x)), [1, ids.length]),
    input_lengths: new Tensor('int64', BigInt64Array.from([BigInt(ids.length)]), [1]),
    scales: new Tensor('float32', [i.noise_scale, i.length_scale, i.noise_w], [3])
  });
  return wav(output.data, config.audio.sample_rate);
}

// Guarda la voz y el motor para usarlos sin conexión
export async function download(voiceId, progreso) {
  const lista = [...MOTOR, ...deVoz(voiceId)];
  let n = 0;
  for (const f of lista) {
    await pedir(f);
    progreso?.({ url: BASE + f, loaded: ++n, total: lista.length });
  }
}
