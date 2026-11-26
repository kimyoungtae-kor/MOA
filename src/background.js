import { BG_ASSETS } from './background-config.js';
import { createBackgroundState, reduceBackgroundState } from './background-state.js';

export function backgroundSupport(env = globalThis) {
  if (!env.isSecureContext) return '자동 배경 제거는 HTTPS 또는 localhost 주소에서 사용할 수 있습니다.';
  if (typeof env.Worker !== 'function' || typeof env.WebAssembly !== 'object' || typeof env.OffscreenCanvas !== 'function' || !env.crypto?.subtle) {
    return '이 브라우저의 AI 실행 기능을 사용할 수 없습니다. 최신 Chrome 또는 Edge에서 시도해 주세요.';
  }
  return null;
}

export function createBackgroundController({ onState = () => {}, workerFactory, timeoutMs = BG_ASSETS.timeoutMs, now = Date.now } = {}) {
  let state = createBackgroundState();
  let active = null;
  let sequence = 0;
  const notify = (event) => { state = reduceBackgroundState(state, event); onState({ ...state }); };
  const valid = (job) => active === job && !job.finished;
  const elapsed = (job) => Math.max(0, now() - job.startedAt);
  function dispose(job) {
    clearTimeout(job.timer);
    job.abort.abort();
    try { job.worker?.terminate(); } catch { /* A failed worker still cannot apply its result. */ }
  }
  function finish(job, event, result) {
    if (!valid(job)) return;
    job.finished = true; dispose(job);
    notify({ ...event, jobId: job.id }); active = null;
    job.resolve(result);
  }
  function cancel(message = '배경 제거를 취소했습니다. 기존 사진은 유지됩니다.') {
    if (!active) return;
    const job = active;
    finish(job, { type: 'cancel' }, { status: 'cancelled', message });
  }
  function failure(job, code, message) {
    finish(job, { type: 'error', code, message }, { status: 'error', code, message });
  }
  function checkTimeout() {
    if (!active) return false;
    if (elapsed(active) < timeoutMs) return false;
    failure(active, 'TIMEOUT', '작업 시간을 초과했습니다. 절전·탭 중단 또는 기기 상태를 확인하고 다시 시도해 주세요. 원본은 유지됩니다.');
    return true;
  }
  function current(job) {
    if (!valid(job) || checkTimeout()) return false;
    if (!job.isCurrent()) { cancel('사진이나 작업이 바뀌어 이전 배경 제거를 중단했습니다.'); return false; }
    return true;
  }
  async function accept(job, message) {
    if (!message || message.jobId !== job.id || !current(job)) return;
    if (message.type === 'status') { notify(message); return; }
    if (message.type === 'error') {
      failure(job, String(message.code || 'AI_FAILED'), String(message.message || '배경 제거를 완료하지 못했습니다. 원본은 유지됩니다.')); return;
    }
    if (message.type !== 'done' || job.applying) return;
    job.applying = true;
    try {
      if (message.width !== job.width || message.height !== job.height || !(message.pixels instanceof ArrayBuffer) || message.pixels.byteLength !== job.width * job.height * 4) {
        throw new Error('AI 결과 이미지가 올바르지 않습니다. 원본을 유지합니다.');
      }
      notify({ type: 'status', jobId: job.id, phase: 'compositing', message: '배경 제거 결과를 확인하고 작업에 저장하고 있습니다.' });
      const applied = await job.apply(message, () => current(job), job.abort.signal);
      if (!valid(job)) return;
      if (!job.isCurrent()) { cancel('사진이나 작업이 바뀌어 이전 결과를 적용하지 않았습니다.'); return; }
      const committedAt = applied?.committedAt;
      const committedWithinDeadline = Number.isFinite(committedAt) && committedAt >= job.startedAt && committedAt - job.startedAt < timeoutMs;
      if (elapsed(job) >= timeoutMs && !committedWithinDeadline) { checkTimeout(); return; }
      finish(job, { type: 'done', elapsedMs: committedWithinDeadline ? committedAt - job.startedAt : elapsed(job), backend: message.backend, message: applied?.message || '배경 제거와 저장이 완료됐습니다.' }, { status: 'ready' });
    } catch (error) { if (valid(job)) failure(job, 'RESULT_FAILED', error.message || '결과를 적용하지 못했습니다. 원본은 유지됩니다.'); }
  }
  async function execute(job) {
    try {
      notify({ type: 'status', jobId: job.id, phase: 'runtime-loading', message: '원본 사진을 보관하고 AI 작업을 준비하고 있습니다.' });
      const input = await job.prepare();
      if (!current(job)) return;
      if (!Number.isInteger(input.width) || !Number.isInteger(input.height) || input.width < 1 || input.height < 1 || input.width * input.height > 24_000_000 || !(input.pixels instanceof ArrayBuffer) || input.pixels.byteLength !== input.width * input.height * 4) throw new Error('사진을 읽지 못했습니다. 기존 작업은 유지됩니다.');
      job.width = input.width; job.height = input.height;
      job.worker = workerFactory ? workerFactory() : new Worker(new URL('./background-worker.js', import.meta.url), { type: 'module', name: 'moa-background' });
      job.worker.addEventListener('message', (event) => { void accept(job, event.data); });
      job.worker.addEventListener('error', (event) => { event.preventDefault?.(); if (valid(job)) failure(job, 'WORKER_FAILED', '브라우저 AI 실행이 중단됐습니다. 모델 파일·브라우저 상태를 확인하고 다시 시도해 주세요. 원본은 유지됩니다.'); });
      job.worker.addEventListener('messageerror', () => { if (valid(job)) failure(job, 'WORKER_MESSAGE', 'AI 결과를 읽지 못했습니다. 원본은 유지됩니다.'); });
      job.worker.postMessage({ type: 'start', jobId: job.id, ...input }, [input.pixels]);
    } catch (error) { if (valid(job)) failure(job, 'PREPARATION_FAILED', error.message || 'AI 작업을 준비하지 못했습니다. 원본은 유지됩니다.'); }
  }
  return Object.freeze({
    snapshot: () => ({ ...state }),
    run({ prepare, apply, isCurrent = () => true }) {
      cancel();
      const job = { id: `background-${++sequence}`, startedAt: now(), worker: null, abort: new AbortController(), prepare, apply, isCurrent, applying: false, finished: false };
      const result = new Promise((resolve) => { job.resolve = resolve; }); active = job;
      notify({ type: 'start', jobId: job.id });
      job.timer = setTimeout(() => { if (valid(job)) failure(job, 'TIMEOUT', '배경 제거 제한 시간을 초과했습니다. 원본을 유지했습니다. 다시 시도해 주세요.'); }, timeoutMs);
      void execute(job); return result;
    },
    cancel,
    reset() { cancel(); notify({ type: 'reset' }); },
    unsupported(message) { cancel(); notify({ type: 'unsupported', message }); },
    checkTimeout,
    destroy() { cancel(); },
  });
}
