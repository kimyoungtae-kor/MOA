import test from 'node:test';
import assert from 'node:assert/strict';
import { backgroundSupport, createBackgroundController } from '../src/background.js';

// These deliberately fake worker messages test lifecycle invariants only.
// They are not inference results, image-quality tests or successful cutout evidence.
class WorkerDouble {
  listeners = new Map(); terminated = 0; posted = [];
  addEventListener(type, callback) { this.listeners.set(type, callback); }
  postMessage(message) { this.posted.push(message); }
  terminate() { this.terminated++; }
  emit(message) { this.listeners.get('message')?.({ data: message }); }
}
const flush = () => new Promise(resolve => setImmediate(resolve));
const pixels = () => ({ width: 1, height: 1, pixels: new Uint8ClampedArray([40, 50, 60, 255]).buffer });
const done = worker => ({ type: 'done', jobId: worker.posted[0].jobId, ...pixels(), backend: 'wasm' });

test('capability checks do not claim that a model was initialized', () => {
  const features = { isSecureContext: true, Worker() {}, WebAssembly: {}, OffscreenCanvas() {}, crypto: { subtle: {} } };
  assert.equal(backgroundSupport(features), null);
  for (const overrides of [{ isSecureContext: false }, { Worker: undefined }, { OffscreenCanvas: undefined }, { crypto: {} }]) {
    assert.ok(backgroundSupport({ ...features, ...overrides }));
  }
});

test('simulated completion stays busy until the asynchronous application has completed', async () => {
  const worker = new WorkerDouble(); let release, applied = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const controller = createBackgroundController({ workerFactory: () => worker });
  try {
    const result = controller.run({ prepare: async () => pixels(), apply: async () => { applied++; await gate; } });
    await flush(); worker.emit(done(worker)); await flush();
    assert.equal(applied, 1);
    assert.equal(controller.snapshot().busy, true);
    assert.equal(controller.snapshot().phase, 'compositing');
    release(); assert.deepEqual(await result, { status: 'ready' });
    assert.equal(controller.snapshot().phase, 'ready');
    assert.equal(worker.terminated, 1);
  } finally { controller.destroy(); }
});

test('cancellation terminates the worker and ignores a simulated late result', async () => {
  const worker = new WorkerDouble(); let applied = 0;
  const controller = createBackgroundController({ workerFactory: () => worker });
  try {
    const result = controller.run({ prepare: async () => pixels(), apply: async () => { applied++; } });
    await flush(); controller.cancel();
    assert.equal((await result).status, 'cancelled');
    assert.equal(worker.terminated, 1);
    worker.emit(done(worker)); await flush();
    assert.equal(applied, 0);
    assert.equal(controller.snapshot().phase, 'cancelled');
  } finally { controller.destroy(); }
});

test('a changed image guard prevents simulated old pixels from reaching the application', async () => {
  const worker = new WorkerDouble(); let current = true, applied = 0;
  const controller = createBackgroundController({ workerFactory: () => worker });
  try {
    const result = controller.run({ prepare: async () => pixels(), apply: async () => { applied++; }, isCurrent: () => current });
    await flush(); current = false; worker.emit(done(worker));
    assert.equal((await result).status, 'cancelled');
    assert.equal(applied, 0);
    assert.equal(worker.terminated, 1);
  } finally { controller.destroy(); }
});

test('a new attempt invalidates the former worker even if it sends messages later', async () => {
  const workers = [], applied = [];
  const controller = createBackgroundController({ workerFactory: () => { const worker = new WorkerDouble(); workers.push(worker); return worker; } });
  try {
    const first = controller.run({ prepare: async () => pixels(), apply: async () => { applied.push('old'); } });
    await flush();
    const second = controller.run({ prepare: async () => pixels(), apply: async () => { applied.push('new'); } });
    await flush(); assert.equal((await first).status, 'cancelled');
    workers[0].emit(done(workers[0])); await flush();
    assert.deepEqual(applied, []);
    workers[1].emit(done(workers[1])); assert.equal((await second).status, 'ready');
    assert.deepEqual(applied, ['new']);
  } finally { controller.destroy(); }
});

test('wall-clock timeout after suspension terminates the worker without applying a result', async () => {
  const worker = new WorkerDouble(); let clock = 1000, applied = 0;
  const controller = createBackgroundController({ workerFactory: () => worker, now: () => clock, timeoutMs: 180000 });
  try {
    const result = controller.run({ prepare: async () => pixels(), apply: async () => { applied++; } });
    await flush(); clock += 180001;
    assert.equal(controller.checkTimeout(), true);
    assert.equal((await result).code, 'TIMEOUT');
    assert.equal(worker.terminated, 1);
    worker.emit(done(worker)); await flush();
    assert.equal(applied, 0);
    assert.equal(controller.snapshot().phase, 'error');
  } finally { controller.destroy(); }
});

test('invalid simulated result dimensions are rejected before the application callback', async () => {
  const worker = new WorkerDouble(); let applied = 0;
  const controller = createBackgroundController({ workerFactory: () => worker });
  try {
    const result = controller.run({ prepare: async () => pixels(), apply: async () => { applied++; } });
    await flush(); worker.emit({ ...done(worker), width: 2 });
    assert.equal((await result).code, 'RESULT_FAILED');
    assert.equal(applied, 0);
    assert.equal(worker.terminated, 1);
  } finally { controller.destroy(); }
});

test('preparation and application errors return failure without a ready state', async () => {
  const neverCreated = [];
  const preparation = createBackgroundController({ workerFactory: () => { neverCreated.push(true); return new WorkerDouble(); } });
  try {
    const result = await preparation.run({ prepare: async () => { throw new Error('시험 파일 읽기 실패'); }, apply: async () => assert.fail('must not apply') });
    assert.equal(result.code, 'PREPARATION_FAILED');
    assert.equal(preparation.snapshot().phase, 'error');
    assert.equal(neverCreated.length, 0);
  } finally { preparation.destroy(); }
  const worker = new WorkerDouble(), application = createBackgroundController({ workerFactory: () => worker });
  try {
    const result = application.run({ prepare: async () => pixels(), apply: async () => { throw new Error('시험 저장 실패'); } });
    await flush(); worker.emit(done(worker));
    assert.equal((await result).code, 'RESULT_FAILED');
    assert.equal(application.snapshot().phase, 'error');
    assert.equal(worker.terminated, 1);
  } finally { application.destroy(); }
});

test('cancelling while application is pending aborts its signal and cannot later become ready', async () => {
  const worker = new WorkerDouble(); let signal, release;
  const gate = new Promise(resolve => { release = resolve; });
  const controller = createBackgroundController({ workerFactory: () => worker });
  try {
    const result = controller.run({ prepare: async () => pixels(), apply: async (_message, current, abort) => {
      signal = abort; assert.equal(current(), true); await gate;
      assert.equal(current(), false);
    } });
    await flush(); worker.emit(done(worker)); await flush();
    assert.equal(signal.aborted, false);
    controller.cancel(); assert.equal((await result).status, 'cancelled');
    assert.equal(signal.aborted, true);
    release(); await flush();
    assert.equal(controller.snapshot().phase, 'cancelled');
    assert.equal(worker.terminated, 1);
  } finally { controller.destroy(); }
});

test('deadline crossed while application is pending returns timeout instead of a late ready state', async () => {
  const worker = new WorkerDouble(); let clock = 1000, release;
  const gate = new Promise(resolve => { release = resolve; });
  const controller = createBackgroundController({ workerFactory: () => worker, now: () => clock, timeoutMs: 180000 });
  try {
    const result = controller.run({ prepare: async () => pixels(), apply: async () => { await gate; } });
    await flush(); worker.emit(done(worker)); await flush();
    assert.equal(controller.snapshot().phase, 'compositing');
    clock = 181001; release();
    assert.equal((await result).code, 'TIMEOUT');
    assert.equal(controller.snapshot().phase, 'error');
    assert.equal(worker.terminated, 1);
  } finally { controller.destroy(); }
});

test('an application committed within the deadline keeps its measured completion time', async () => {
  const worker = new WorkerDouble(); let clock = 1000, release;
  const gate = new Promise(resolve => { release = resolve; });
  const controller = createBackgroundController({ workerFactory: () => worker, now: () => clock, timeoutMs: 180000 });
  try {
    const result = controller.run({ prepare: async () => pixels(), apply: async () => { await gate; return { committedAt: 5000 }; } });
    await flush(); worker.emit(done(worker)); await flush();
    clock = 181001; release();
    assert.equal((await result).status, 'ready');
    assert.equal(controller.snapshot().elapsedMs, 4000);
  } finally { controller.destroy(); }
});
