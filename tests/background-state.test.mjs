import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackgroundState, reduceBackgroundState } from '../src/background-state.js';

const reduce = (state, type, extra = {}) => reduceBackgroundState(state, { type, ...extra });
const started = jobId => reduce(createBackgroundState(), 'start', { jobId });

test('a new attempt is busy and indeterminate until measured worker events arrive', () => {
  const idle = createBackgroundState(), state = started('job-1');
  assert.equal(idle.phase, 'idle');
  assert.equal(state.phase, 'runtime-loading');
  assert.equal(state.busy, true);
  assert.equal(state.progress, null);
  assert.equal(state.loaded, null);
  assert.equal(state.total, null);
  assert.equal(state.elapsedMs, null);
  assert.equal(reduce(idle, 'start', { jobId: {} }), idle);
});

test('download percentages use reported bytes while unknown totals stay indeterminate', () => {
  const state = started(1);
  const quarter = reduce(state, 'status', { jobId: 1, phase: 'downloading', loaded: 25, total: 100 });
  assert.equal(quarter.progress, 25);
  assert.equal(quarter.loaded, 25);
  assert.equal(quarter.total, 100);
  assert.equal(reduce(state, 'status', { jobId: 1, phase: 'downloading', loaded: 25 }).progress, null);
  assert.equal(reduce(state, 'status', { jobId: 1, phase: 'downloading', loaded: -1, total: 100 }).progress, null);
  assert.equal(reduce(state, 'status', { jobId: 1, phase: 'downloading', loaded: 0, total: 0 }).progress, null);
  assert.equal(reduce(state, 'status', { jobId: 1, phase: 'downloading', loaded: Infinity, total: 100 }).progress, null);
  assert.equal(reduce(state, 'status', { jobId: 1, phase: 'downloading', loaded: 101, total: 100 }).progress, 100);
});

test('download completion is not inference completion and later phases have no invented percent', () => {
  const downloaded = reduce(started('job-1'), 'status', { jobId: 'job-1', phase: 'downloading', loaded: 100, total: 100 });
  assert.equal(downloaded.busy, true);
  assert.equal(downloaded.phase, 'downloading');
  for (const phase of ['verifying', 'initializing', 'inferencing', 'compositing']) {
    const next = reduce(downloaded, 'status', { jobId: 'job-1', phase, loaded: 100, total: 100 });
    assert.equal(next.phase, phase);
    assert.equal(next.busy, true);
    assert.equal(next.progress, null);
    assert.equal(next.loaded, null);
    assert.equal(next.total, null);
  }
});

test('events for old attempts and unknown phases cannot change the current attempt', () => {
  const current = started('new');
  for (const type of ['status', 'done', 'error', 'cancel']) {
    assert.equal(reduce(current, type, { jobId: 'old', phase: 'inferencing', message: 'old' }), current);
  }
  assert.equal(reduce(current, 'status', { jobId: 'new', phase: 'fictional' }), current);
});

test('cancelled attempts ignore late status and done without becoming ready', () => {
  const cancelled = reduce(started('same'), 'cancel', { jobId: 'same' });
  assert.equal(cancelled.phase, 'cancelled');
  assert.equal(cancelled.busy, false);
  assert.equal(cancelled.progress, null);
  for (const type of ['status', 'done', 'error']) {
    assert.equal(reduce(cancelled, type, { jobId: 'same', phase: 'compositing' }), cancelled);
  }
});

test('only an explicit current completion changes the state to ready', () => {
  const state = started(1);
  const ready = reduce(state, 'done', { jobId: 1, elapsedMs: 1245.5, backend: 'wasm' });
  assert.equal(ready.phase, 'ready');
  assert.equal(ready.busy, false);
  assert.equal(ready.elapsedMs, 1245.5);
  assert.equal(ready.backend, 'wasm');
  assert.equal(ready.progress, null);
  assert.equal(reduce(ready, 'status', { jobId: 1, phase: 'downloading', loaded: 1, total: 2 }), ready);
  assert.equal(reduce(state, 'done', { jobId: 1, elapsedMs: -1, backend: 'invented' }).elapsedMs, null);
});

test('failure and unsupported reasons are retained, and retry clears earlier failure data', () => {
  const failed = reduce(started('one'), 'error', { jobId: 'one', code: 'DOWNLOAD_FAILED', message: '시험 네트워크 실패' });
  assert.equal(failed.phase, 'error');
  assert.equal(failed.busy, false);
  assert.deepEqual(failed.error, { code: 'DOWNLOAD_FAILED', message: '시험 네트워크 실패' });
  const retry = reduce(failed, 'start', { jobId: 'two' });
  assert.equal(retry.phase, 'runtime-loading');
  assert.equal(retry.error, null);
  const unsupported = reduce(createBackgroundState(), 'unsupported', { message: 'Worker 없음' });
  assert.equal(unsupported.phase, 'unsupported');
  assert.equal(unsupported.error.code, 'UNSUPPORTED');
  assert.equal(unsupported.detail, 'Worker 없음');
  assert.deepEqual(reduce(unsupported, 'reset'), createBackgroundState());
});
