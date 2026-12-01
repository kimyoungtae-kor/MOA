import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { DeadlineError, withDeadline, prepareOutputDirectory, assertOutsideRepository } from './runner-lifecycle.mjs';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
test('a never-settling setup/evidence read is bounded and receives cancellation', async () => {
  let aborted = false; let notified = 0;
  await assert.rejects(withDeadline(signal => {
    signal.addEventListener('abort', () => { aborted = true; });
    return new Promise(() => {});
  }, { timeoutMs: 20, label: 'stalled evidence', onAbort: () => { notified++; } }), DeadlineError);
  assert.equal(aborted, true); assert.equal(notified, 1);
});
test('successful work cancels its deadline instead of closing a later case', async () => {
  let aborted = 0;
  assert.equal(await withDeadline(async () => 'done', { timeoutMs: 20, onAbort: () => { aborted++; } }), 'done');
  await pause(35); assert.equal(aborted, 0);
});
test('an explicit interruption bounds setup even before a browser context exists', async () => {
  const controller = new AbortController();
  const operation = withDeadline(() => new Promise(() => {}), { timeoutMs: 1000, signal: controller.signal });
  controller.abort(new Error('operator stopped'));
  await assert.rejects(operation, /operator stopped/);
});
test('already interrupted work is not started', async () => {
  const controller = new AbortController(); controller.abort(new Error('stopped'));
  let started = false;
  await assert.rejects(withDeadline(() => { started = true; }, { timeoutMs: 20, signal: controller.signal }), /stopped/);
  assert.equal(started, false);
});
test('late completion cannot turn a timed-out run into success', async () => {
  await assert.rejects(withDeadline(async () => { await pause(35); return 'too late'; }, { timeoutMs: 5 }), DeadlineError);
  await pause(40);
});
test('output excludes the repository and its descendants but permits a sibling', () => {
  const root = path.resolve('source');
  assert.throws(() => assertOutsideRepository(root, root));
  assert.throws(() => assertOutsideRepository(root, path.join(root, 'ignored', 'results')));
  assert.doesNotThrow(() => assertOutsideRepository(root, path.resolve('evidence', 'run')));
});
test('physical output paths reject links back into source and never overwrite evidence', async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'moa-alignment-lifecycle-'));
  const root = path.join(parent, 'source'); const outside = path.join(parent, 'evidence');
  await fs.mkdir(root); await fs.mkdir(outside);
  try {
    const run = path.join(outside, 'run');
    await prepareOutputDirectory(root, run);
    await fs.writeFile(path.join(run, 'proof.txt'), 'keep');
    await assert.rejects(prepareOutputDirectory(root, run), /EEXIST/);
    assert.equal(await fs.readFile(path.join(run, 'proof.txt'), 'utf8'), 'keep');
    const link = path.join(parent, 'source-link');
    await fs.symlink(root, link, process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(prepareOutputDirectory(root, path.join(link, 'new', 'run')), /outside/);
    await assert.rejects(fs.stat(path.join(root, 'new')), /ENOENT/);
  } finally {
    const realParent = await fs.realpath(parent); const realTemp = await fs.realpath(os.tmpdir());
    assert.equal(path.dirname(realParent), realTemp);
    assert.ok(path.basename(realParent).startsWith('moa-alignment-lifecycle-'));
    await fs.rm(realParent, { recursive: true, force: true });
  }
});
