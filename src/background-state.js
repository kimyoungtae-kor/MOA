const WORK_PHASES = new Set(['runtime-loading', 'downloading', 'verifying', 'initializing', 'inferencing', 'compositing']);
const DETAILS = Object.freeze({
  'runtime-loading': '브라우저 AI 실행 도구를 불러오고 있습니다.',
  downloading: '배경 제거 모델을 다운로드하고 있습니다.',
  verifying: '다운로드한 모델 파일을 확인하고 있습니다.',
  initializing: '이 기기에서 AI 모델을 준비하고 있습니다.',
  inferencing: '이 브라우저에서 사진의 피사체를 찾고 있습니다.',
  compositing: '투명 배경 이미지를 만들고 있습니다.',
});
const validJob = id => (typeof id === 'string' && id.length > 0) || (typeof id === 'number' && Number.isFinite(id));

export function createBackgroundState() {
  return {
    phase: 'idle', jobId: null, busy: false, progress: null, loaded: null, total: null,
    cached: false, detail: '사진을 선택해 주세요.', error: null, elapsedMs: null, backend: null,
  };
}

// Only observed worker events change progress. No clock or estimated inference percentage is used.
export function reduceBackgroundState(current, event) {
  const state = current || createBackgroundState();
  if (!event || typeof event !== 'object') return state;
  if (event.type === 'reset') return createBackgroundState();
  if (event.type === 'start') {
    if (!validJob(event.jobId)) return state;
    return { ...createBackgroundState(), phase: 'runtime-loading', jobId: event.jobId, busy: true, detail: DETAILS['runtime-loading'] };
  }
  if (event.type === 'unsupported') {
    if (event.jobId != null && (event.jobId !== state.jobId || !state.busy)) return state;
    return { ...state, phase: 'unsupported', busy: false, progress: null, detail: event.message || '이 브라우저에서는 자동 배경 제거를 실행할 수 없습니다.', error: { code: 'UNSUPPORTED', message: event.message || '이 브라우저에서는 자동 배경 제거를 실행할 수 없습니다.' } };
  }
  if (event.jobId !== state.jobId || !state.busy) return state;
  if (event.type === 'status') {
    if (!WORK_PHASES.has(event.phase)) return state;
    const loaded = event.phase === 'downloading' && Number.isFinite(event.loaded) && event.loaded >= 0 ? event.loaded : null;
    const total = loaded !== null && Number.isFinite(event.total) && event.total > 0 ? event.total : null;
    return {
      ...state, phase: event.phase, loaded, total,
      progress: total !== null ? Math.min(100, Math.max(0, loaded / total * 100)) : null,
      cached: typeof event.cached === 'boolean' ? event.cached : state.cached,
      detail: typeof event.message === 'string' && event.message ? event.message : DETAILS[event.phase],
    };
  }
  // The controller dispatches done only after validating and applying the returned pixels.
  if (event.type === 'done') {
    return {
      ...state, phase: 'ready', busy: false, progress: null, loaded: null, total: null, error: null,
      detail: event.message || '배경 제거가 완료됐습니다.',
      elapsedMs: Number.isFinite(event.elapsedMs) && event.elapsedMs >= 0 ? event.elapsedMs : null,
      backend: event.backend === 'wasm' ? 'wasm' : null,
    };
  }
  if (event.type === 'cancel') {
    return { ...state, phase: 'cancelled', busy: false, progress: null, loaded: null, total: null, detail: '배경 제거를 취소했습니다. 기존 사진은 유지됩니다.', error: null };
  }
  if (event.type === 'error') {
    const message = event.message || '배경 제거를 완료하지 못했습니다. 기존 사진은 유지됩니다.';
    return { ...state, phase: 'error', busy: false, progress: null, loaded: null, total: null, detail: message, error: { code: event.code || 'BACKGROUND_FAILED', message } };
  }
  return state;
}
