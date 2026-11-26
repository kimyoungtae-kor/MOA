import { BG_ASSETS } from './background-config.js';

const SIZE = 320;
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];
const MAX_PIXELS = 24_000_000;
const MESSAGES = Object.freeze({
  UNSUPPORTED: '이 브라우저에서는 자동 배경 제거를 실행할 수 없습니다. 최신 Chrome 또는 Edge를 이용해 주세요.',
  INVALID_IMAGE: '사진의 픽셀 정보를 읽지 못했습니다. 사진을 다시 선택해 주세요.',
  CONFIGURATION: '배경 제거 모델 설정을 확인하지 못했습니다. 페이지를 새로고침한 뒤 다시 시도해 주세요.',
  RUNTIME_LOAD_FAILED: '브라우저 AI 실행 도구를 불러오지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.',
  DOWNLOAD_FAILED: '배경 제거 모델을 받지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.',
  MODEL_INTEGRITY: '모델 파일의 무결성 확인에 실패했습니다. 다시 시도해 주세요.',
  INITIALIZATION_FAILED: '이 기기에서 AI 모델을 준비하지 못했습니다. 다른 탭을 닫거나 최신 브라우저에서 다시 시도해 주세요.',
  INFERENCE_FAILED: '이 사진의 배경을 분석하지 못했습니다. 다른 사진으로 다시 시도해 주세요.',
  UNIFORM_MASK: '사진에서 피사체를 구분하지 못했습니다. 배경과 구분되는 다른 사진으로 다시 시도해 주세요.',
  COMPOSITION_FAILED: '투명 배경 이미지를 만들지 못했습니다. 사진 크기를 줄여 다시 시도해 주세요.',
  TIMEOUT: '배경 제거 제한 시간을 초과했습니다. 기존 사진은 유지됩니다. 사진 크기를 줄여 다시 시도해 주세요.',
  BUSY: '이미 배경 제거가 진행 중입니다.',
});

class BackgroundError extends Error {
  constructor(code) { super(MESSAGES[code] || MESSAGES.INFERENCE_FAILED); this.code = code; }
}
const fail = code => { throw new BackgroundError(code); };
const status = (jobId, phase, extra = {}) => self.postMessage({ type: 'status', jobId, phase, ...extra });

function localURL(path) {
  const url = new URL(path, self.location.href);
  if (url.origin !== self.location.origin || !['http:', 'https:'].includes(url.protocol)) fail('CONFIGURATION');
  return url.href;
}

function canvas2D(width, height) {
  if (typeof OffscreenCanvas !== 'function' || typeof ImageData !== 'function') fail('UNSUPPORTED');
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) fail('UNSUPPORTED');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  return { canvas, ctx };
}

function checkInput(message) {
  const { width, height, pixels, jobId } = message;
  if (!((typeof jobId === 'string' && jobId.length) || (typeof jobId === 'number' && Number.isFinite(jobId)))) fail('INVALID_IMAGE');
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width * height > MAX_PIXELS || !(pixels instanceof ArrayBuffer) || pixels.byteLength !== width * height * 4) fail('INVALID_IMAGE');
  return new Uint8ClampedArray(pixels);
}

export function normalizePixels(rgba) {
  if (!(rgba instanceof Uint8ClampedArray) || rgba.length !== SIZE * SIZE * 4) fail('INVALID_IMAGE');
  let maximum = 0;
  for (let i = 0; i < rgba.length; i += 4) maximum = Math.max(maximum, rgba[i], rgba[i + 1], rgba[i + 2]);
  const divisor = Math.max(maximum, 1e-6);
  const plane = SIZE * SIZE;
  const data = new Float32Array(plane * 3);
  for (let index = 0; index < plane; index++) {
    const offset = index * 4;
    for (let channel = 0; channel < 3; channel++) data[channel * plane + index] = (rgba[offset + channel] / divisor - MEAN[channel]) / STD[channel];
  }
  return data;
}

export function normalizeMask(output) {
  const dims = output?.dims;
  if (!Array.isArray(dims) || dims.length !== 4 || dims[0] !== 1 || dims[1] !== 1 || dims[2] !== SIZE || dims[3] !== SIZE || !output.data || output.data.length !== SIZE * SIZE) fail('INFERENCE_FAILED');
  let minimum = Infinity, maximum = -Infinity;
  for (const value of output.data) {
    if (!Number.isFinite(value)) fail('INFERENCE_FAILED');
    minimum = Math.min(minimum, value); maximum = Math.max(maximum, value);
  }
  const range = maximum - minimum;
  if (!(range > 1e-12)) fail('UNIFORM_MASK');
  const alpha = new Uint8ClampedArray(SIZE * SIZE);
  for (let i = 0; i < alpha.length; i++) alpha[i] = Math.floor(Math.max(0, Math.min(1, (output.data[i] - minimum) / range)) * 255);
  return alpha;
}

async function digest(buffer) {
  if (!self.crypto?.subtle) fail('UNSUPPORTED');
  const hash = await self.crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, '0')).join('');
}

async function verifyModel(buffer, jobId, cached) {
  status(jobId, 'verifying', { cached });
  if (buffer.byteLength !== BG_ASSETS.modelBytes || await digest(buffer) !== BG_ASSETS.modelSha256.toLowerCase()) fail('MODEL_INTEGRITY');
  return buffer;
}

async function loadModel(jobId, abort) {
  const url = localURL(BG_ASSETS.modelUrl);
  if (!Number.isInteger(BG_ASSETS.modelBytes) || BG_ASSETS.modelBytes <= 0 || !/^[a-f\d]{64}$/i.test(BG_ASSETS.modelSha256 || '')) fail('CONFIGURATION');
  let cache = null;
  try { if (self.caches) cache = await self.caches.open(BG_ASSETS.cacheName); }
  catch { status(jobId, 'runtime-loading', { cached: false, message: '모델 캐시를 사용할 수 없어 이번에는 직접 다운로드합니다.' }); }
  if (cache) {
    try {
      const response = await cache.match(url);
      if (response?.ok) return await verifyModel(await response.arrayBuffer(), jobId, true);
    } catch (error) {
      if (error?.code === 'UNSUPPORTED') throw error;
      try { await cache.delete(url); } catch { /* An invalid cache entry never becomes inference input. */ }
      status(jobId, 'verifying', { cached: false, message: '저장된 모델을 확인하지 못해 새 파일을 다운로드합니다.' });
    }
  }
  status(jobId, 'downloading', { loaded: 0, total: BG_ASSETS.modelBytes, cached: false });
  let response;
  try { response = await fetch(url, { signal: abort.signal, credentials: 'same-origin', redirect: 'error', cache: 'no-store' }); }
  catch { fail('DOWNLOAD_FAILED'); }
  if (!response.ok) fail('DOWNLOAD_FAILED');
  let buffer;
  try {
    if (response.body?.getReader) {
      const reader = response.body.getReader();
      const chunks = [];
      let loaded = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        loaded += value.byteLength;
        if (loaded > BG_ASSETS.modelBytes) { await reader.cancel(); fail('MODEL_INTEGRITY'); }
        chunks.push(value);
        status(jobId, 'downloading', { loaded, total: BG_ASSETS.modelBytes, cached: false });
      }
      const bytes = new Uint8Array(loaded);
      let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
      buffer = bytes.buffer;
    } else {
      buffer = await response.arrayBuffer();
      status(jobId, 'downloading', { loaded: buffer.byteLength, total: BG_ASSETS.modelBytes, cached: false });
    }
  } catch (error) { if (error instanceof BackgroundError) throw error; fail('DOWNLOAD_FAILED'); }
  await verifyModel(buffer, jobId, false);
  if (cache) {
    try { await cache.put(url, new Response(buffer, { headers: { 'Content-Type': 'application/octet-stream' } })); }
    catch { status(jobId, 'verifying', { cached: false, message: '모델은 받았지만 캐시에 저장하지 못했습니다. 현재 작업은 계속 진행합니다.' }); }
  }
  return buffer;
}

function makeInput(pixels, width, height) {
  const source = canvas2D(width, height);
  source.ctx.putImageData(new ImageData(pixels, width, height), 0, 0);
  const resized = canvas2D(SIZE, SIZE);
  // Canvas high-quality resampling is used consistently in this browser implementation.
  resized.ctx.drawImage(source.canvas, 0, 0, SIZE, SIZE);
  return normalizePixels(resized.ctx.getImageData(0, 0, SIZE, SIZE).data);
}

function compose(pixels, width, height, alpha) {
  const mask = canvas2D(SIZE, SIZE);
  const rgba = new Uint8ClampedArray(SIZE * SIZE * 4);
  for (let i = 0; i < alpha.length; i++) {
    const j = i * 4;
    rgba[j] = 255; rgba[j + 1] = 255; rgba[j + 2] = 255; rgba[j + 3] = alpha[i];
  }
  mask.ctx.putImageData(new ImageData(rgba, SIZE, SIZE), 0, 0);
  const resized = canvas2D(width, height);
  resized.ctx.drawImage(mask.canvas, 0, 0, width, height);
  const maskPixels = resized.ctx.getImageData(0, 0, width, height).data;
  const result = new Uint8ClampedArray(pixels);
  for (let i = 3; i < result.length; i += 4) result[i] = Math.round(result[i] * maskPixels[i] / 255);
  return result;
}

let busy = false;
async function run(message) {
  const jobId = message.jobId;
  if (busy) { self.postMessage({ type: 'error', jobId, code: 'BUSY', message: MESSAGES.BUSY }); return; }
  busy = true;
  const startedAt = performance.now();
  const abort = new AbortController();
  let phase = 'runtime-loading', session = null, finished = false;
  const timeout = setTimeout(() => {
    if (finished) return;
    finished = true; abort.abort();
    self.postMessage({ type: 'error', jobId, code: 'TIMEOUT', message: MESSAGES.TIMEOUT });
    self.close();
  }, Number.isFinite(BG_ASSETS.timeoutMs) && BG_ASSETS.timeoutMs > 0 ? BG_ASSETS.timeoutMs : 180_000);
  try {
    const pixels = checkInput(message);
    canvas2D(1, 1);
    status(jobId, 'runtime-loading');
    let ort;
    try {
      const runtime = await import(localURL(BG_ASSETS.runtimeModule));
      ort = runtime.InferenceSession ? runtime : runtime.default;
      if (!ort?.InferenceSession || !ort?.Tensor || !ort?.env?.wasm) fail('RUNTIME_LOAD_FAILED');
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.proxy = false;
      ort.env.wasm.wasmPaths = localURL(BG_ASSETS.wasmBase);
      ort.env.wasm.initTimeout = 45_000;
    } catch (error) { if (error instanceof BackgroundError) throw error; fail('RUNTIME_LOAD_FAILED'); }
    const model = await loadModel(jobId, abort);
    if (finished) return;
    phase = 'initializing'; status(jobId, phase);
    try { session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'], graphOptimizationLevel: 'all', logSeverityLevel: 3 }); }
    catch { fail('INITIALIZATION_FAILED'); }
    if (finished) return;
    const tensor = new ort.Tensor('float32', makeInput(pixels, message.width, message.height), [1, 3, SIZE, SIZE]);
    phase = 'inferencing'; status(jobId, phase);
    let output;
    try { output = await session.run({ [session.inputNames[0]]: tensor }); }
    catch { fail('INFERENCE_FAILED'); }
    if (finished) return;
    const alpha = normalizeMask(output[session.outputNames[0]]);
    phase = 'compositing'; status(jobId, phase);
    const result = compose(pixels, message.width, message.height, alpha);
    if (finished) return;
    finished = true;
    self.postMessage({ type: 'done', jobId, width: message.width, height: message.height, pixels: result.buffer, elapsedMs: performance.now() - startedAt, backend: 'wasm' }, [result.buffer]);
  } catch (error) {
    if (!finished) {
      finished = true;
      const code = error instanceof BackgroundError ? error.code : phase === 'compositing' ? 'COMPOSITION_FAILED' : phase === 'initializing' ? 'INITIALIZATION_FAILED' : 'INFERENCE_FAILED';
      self.postMessage({ type: 'error', jobId, code, message: MESSAGES[code] || MESSAGES.INFERENCE_FAILED });
    }
  } finally {
    clearTimeout(timeout); abort.abort();
    try { await session?.release(); } catch { /* The main controller also terminates completed workers. */ }
    busy = false;
  }
}

if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
  self.addEventListener('message', event => { if (event.data?.type === 'start') void run(event.data); });
}
