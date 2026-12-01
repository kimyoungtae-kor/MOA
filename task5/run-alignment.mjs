import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { CASE_IDS, effective, assertCoordinate, assertUnchangedExceptAxis, assertSixButtons, summarize, matchesSaved, assertCurrentRatioOnly, InputConditionError, classifyCaseFailure } from './runner-core.mjs';
import { DeadlineError, withDeadline, prepareOutputDirectory } from './runner-lifecycle.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const RATIOS = ['square', 'portrait', 'story', 'wide'];
const NAMES = ['박스 왼쪽', '박스 가로 가운데', '박스 오른쪽', '박스 위쪽', '박스 세로 가운데', '박스 아래쪽'];
const sha = value => createHash('sha256').update(value).digest('hex');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const writeJSON = (file, data) => fs.writeFile(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');
const expectedDocuments = new WeakMap();

function options(argv) {
  const opt = { phase: 'preparation', port: 4191 };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (key === '--help') { opt.help = true; continue; }
    assert.ok(['--base-url', '--out', '--phase', '--port', '--browser-path', '--process-record', '--manifest-sha256'].includes(key), `Unknown option: ${key}`);
    assert.ok(argv[i + 1] && !argv[i + 1].startsWith('--'), `Missing value: ${key}`);
    opt[key.slice(2)] = argv[++i];
  }
  opt.port = Number(opt.port);
  assert.ok(Number.isInteger(opt.port) && opt.port >= 1024 && opt.port <= 65535, 'Invalid port');
  assert.notEqual(opt.port, 4190, 'Port 4190 is blocked by Fetch/browser bad-port policy; use 4191');
  assert.ok(![4173, 4174, 4180, 4184].includes(opt.port), 'Existing user service ports are excluded');
  assert.ok(['preparation', 'A', 'B'].includes(opt.phase), '--phase: preparation, A, or B');
  if (opt.phase !== 'preparation') {
    assert.ok(opt['process-record']?.trim(), 'A/B rounds require --process-record from the real platform record');
    assert.match(opt['manifest-sha256'] || '', /^[0-9a-f]{64}$/, 'A/B rounds require the original S0 --manifest-sha256 from the external run ledger');
  }
  const url = new URL(opt['base-url'] || `http://127.0.0.1:${opt.port}/`);
  assert.ok(url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname), 'Only local HTTP is allowed');
  assert.ok(!url.username && !url.password && !url.search && !url.hash && url.pathname === '/', 'Use a bare local origin');
  assert.notEqual(Number(url.port || 80), 4190, 'Port 4190 is blocked by Fetch/browser bad-port policy; use 4191');
  assert.ok(![4173, 4174, 4180, 4184].includes(Number(url.port || 80)), 'Use a dedicated test port');
  opt.url = url.href;
  opt.out = path.resolve(ROOT, opt.out || path.join('..', 'task5-results', `${opt.phase}-${stamp()}`));
  const relative = path.relative(ROOT, opt.out);
  assert.ok(relative && (relative.startsWith('..' + path.sep) || path.isAbsolute(relative)), '--out must be outside the product repository');
  return opt;
}

function git(...args) {
  try { return execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8', windowsHide: true }).trim(); }
  catch { return null; }
}

async function fileManifest(names) {
  const pairs = await Promise.all(names.map(async name => [name, sha(await fs.readFile(path.join(ROOT, name)))]));
  return Object.fromEntries(pairs);
}

async function productFiles() {
  const names = (await fs.readdir(path.join(ROOT, 'src'))).filter(name => name.endsWith('.js')).map(name => `src/${name}`);
  return ['app.js', 'index.html', 'styles.css', ...names.sort()];
}

async function verifyCommittedSource(names) {
  const top = git('rev-parse', '--show-toplevel');
  assert.ok(top, 'The test directory must have its own Git repository');
  assert.equal(await fs.realpath(top), await fs.realpath(ROOT), 'The recorded HEAD belongs to another/parent repository');
  assert.notEqual(git('ls-files', '--error-unmatch', '--', ...names), null, 'Every required test/product file must be tracked in the recorded repository');
  const proof = {};
  for (const name of names) {
    assert.ok(!(await fs.lstat(path.join(ROOT, name))).isSymbolicLink(), `Committed input must be a regular file: ${name}`);
    const head = git('rev-parse', `HEAD:${name}`);
    const worktree = git('hash-object', '--path', name, '--', path.join(ROOT, name));
    assert.ok(head && worktree, `Cannot prove committed file: ${name}`);
    assert.equal(worktree, head, `Working bytes differ from the recorded commit: ${name}`);
    proof[name] = head;
  }
  return proof;
}

async function verifiedAssets() {
  const manifest = JSON.parse(await fs.readFile(path.join(HERE, 'manifest.json'), 'utf8'));
  assert.equal(manifest.format, 'moa-alignment-fixed-assets-v1');
  assert.deepEqual(manifest.case_ids, CASE_IDS);
  for (const [name, expected] of Object.entries(manifest.files)) {
    assert.ok(name.startsWith('task5/') || ['package.json', 'package-lock.json', '.gitattributes'].includes(name));
    assert.ok(!name.split('/').includes('..'));
    assert.equal(sha(await fs.readFile(path.join(ROOT, name))), expected, `Frozen asset mismatch: ${name}. Do not silently change the experiment tests.`);
  }
  return { ...manifest, manifest_sha256: sha(await fs.readFile(path.join(HERE, 'manifest.json'))) };
}

async function openLocalServer(opt) {
  if (opt['base-url']) return null;
  await new Promise((resolve, reject) => {
    const probe = net.createServer(); probe.once('error', reject);
    probe.listen(opt.port, '127.0.0.1', () => probe.close(resolve));
  });
  const child = spawn(process.execPath, [path.join(ROOT, 'scripts/serve.mjs'), '--port', String(opt.port)], { cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; let error;
  child.stdout.on('data', b => { log += b.toString(); });
  child.stderr.on('data', b => { log += b.toString(); });
  child.on('error', e => { error = e; });
  try {
    let lastError = ''; const startupEnd = performance.now() + 10000;
    for (let i = 0; i < 200 && performance.now() < startupEnd; i++) {
      if (error) throw error;
      assert.equal(child.exitCode, null, `Owned server stopped: ${log}`);
      try {
        const response = await fetch(opt.url, { signal: AbortSignal.timeout(500) });
        if (response.ok) return child;
        lastError = `HTTP ${response.status}`;
      } catch (e) { lastError = `${e.message}; ${e.cause?.message || e.cause?.code || ''}`; }
      await sleep(50);
    }
    throw new Error(`Local server startup timed out: ${lastError}; owned-server log: ${log.trim()}`);
  } catch (e) { child.kill(); throw e; }
}

async function verifyServedFiles(url, manifest) {
  for (const [name, expected] of Object.entries(manifest)) {
    const response = await fetch(new URL(name, url), { signal: AbortSignal.timeout(10000), redirect: 'error' });
    assert.equal(response.status, 200, `Cannot load ${name}`);
    assert.equal(sha(Buffer.from(await response.arrayBuffer())), expected, `Server serves another source: ${name}`);
  }
}

async function browserExecutable(opt) {
  const explicit = opt['browser-path'] || process.env.MOA_CHROME_PATH;
  if (explicit) {
    const executable = path.resolve(ROOT, explicit);
    assert.ok(await fs.stat(executable).then(stat => stat.isFile()).catch(() => false), 'The explicitly selected browser executable is unavailable; no fallback was used');
    return { executable, mode: opt['browser-path'] ? 'explicit-cli' : 'explicit-environment' };
  }
  const candidates = [{ executable: chromium.executablePath(), mode: 'automatic-playwright' }];
  if (process.platform === 'win32') {
    for (const dir of [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean)) {
      candidates.push({ executable: path.join(dir, 'Google/Chrome/Application/chrome.exe'), mode: 'automatic-chrome' }, { executable: path.join(dir, 'Microsoft/Edge/Application/msedge.exe'), mode: 'automatic-edge' });
    }
  }
  for (const candidate of candidates) { try { if ((await fs.stat(candidate.executable)).isFile()) return candidate; } catch {} }
  throw new Error('No browser found. Install Chromium with npx playwright install chromium, or pass --browser-path. No browser was downloaded automatically.');
}

function instrumentStorage() {
  const original = IDBObjectStore.prototype.put;
  const counts = { puts: 0, completed: 0, failed: 0 };
  Object.defineProperty(window, '__ALIGNMENT_STORAGE_OBSERVER__', { value: counts });
  IDBObjectStore.prototype.put = function (...args) {
    const request = original.apply(this, args);
    if (this.name === 'records' && args[1] === 'workspace') {
      counts.puts++;
      request.addEventListener('success', () => counts.completed++);
      request.addEventListener('error', () => counts.failed++);
    }
    return request;
  };
}

async function readState(page) {
  return page.evaluate(async () => {
    const q = window.__MOA_QA__;
    return {
      ...q.snapshot(), stored: await q.readRecord('workspace'),
      storage: { ...window.__ALIGNMENT_STORAGE_OBSERVER__ },
      saveStatus: document.querySelector('#save-status')?.textContent,
      undoDisabled: document.querySelector('#undo-btn')?.disabled,
      redoDisabled: document.querySelector('#redo-btn')?.disabled,
    };
  });
}

async function rendered(page) {
  await page.waitForFunction(() => {
    const q = window.__MOA_QA__; if (!q) return false;
    const { document: d, selected } = q.snapshot();
    const wrap = document.getElementById('stage-wrap'); const box = document.getElementById('selection-box');
    if (wrap?.dataset.ratio !== d.ratio || !box) return false;
    const base = d.layers.find(l => l.id === selected);
    if (!base) return box.hidden;
    const l = { ...base, ...(d.overrides[d.ratio]?.[selected] || {}) };
    return !box.hidden && [['left', l.x], ['top', l.y], ['width', l.width], ['height', l.height]]
      .every(([key, value]) => Math.abs(parseFloat(box.style[key]) / 100 - value) < 1e-9);
  }, null, { timeout: 10000, polling: 50 });
  await page.evaluate(async () => { await document.fonts.ready; await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); });
}

async function seeded(page, scenario, url, appResponded) {
  const response = await page.goto(url, { waitUntil: 'load' });
  assert.equal(response?.status(), 200, 'Application document did not load successfully');
  appResponded();
  if (!(await page.evaluate(() => Boolean(globalThis.indexedDB)))) throw new InputConditionError('Test browser lacks IndexedDB');
  await page.waitForFunction(() => Boolean(window.__MOA_QA__));
  await page.evaluate(async data => {
    const { writeRecord } = await import('/src/storage.js');
    const { validateDocument } = await import('/src/model.js');
    await writeRecord('workspace', validateDocument(data));
  }, scenario.document);
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(id => window.__MOA_QA__?.snapshot().document.id === id, scenario.document.id);
  const state = await readState(page);
  assert.deepEqual(state.document, scenario.document, 'Seed differs from the fixed full input');
  assert.equal(state.selected, scenario.ui.selected, 'Unexpected initial selection');
  if (scenario.ui.scopeControlPolicy) {
    assert.ok(await page.locator('#ratio-only').isDisabled());
    assert.equal(await page.locator('#ratio-only').isChecked(), false);
  } else {
    await page.locator('#ratio-only').setChecked(scenario.ui.ratioOnly);
  }
  assert.ok(await page.locator('#undo-btn').isDisabled(), 'Seeding must not create undo entries');
  assert.ok(await page.locator('#redo-btn').isDisabled(), 'Seeding must not create redo entries');
  await rendered(page);
}

async function allButtons(page) {
  const buttons = [];
  for (const name of NAMES) {
    const locator = page.getByRole('button', { name, exact: true, includeHidden: true });
    const count = await locator.count();
    assert.equal(count, 1, `Expected one real button: ${name}; found ${count}`);
    const item = await locator.evaluate(el => ({
      name: el.getAttribute('aria-label') || el.textContent.trim(), tag: el.tagName,
      type: el.getAttribute('type'), disabled: el.disabled,
      visible: Boolean(el.getClientRects().length) && getComputedStyle(el).visibility !== 'hidden',
    }));
    assert.equal(item.tag, 'BUTTON'); assert.equal(item.type, 'button'); assert.ok(item.visible, `Hidden button: ${name}`);
    buttons.push({ ...item, name });
  }
  assertSixButtons(buttons);
  return buttons;
}

async function activate(page, index, key) {
  const target = page.getByRole('button', { name: NAMES[index], exact: true });
  assert.ok(!(await target.isDisabled()), `Disabled action: ${NAMES[index]}`);
  if (key) {
    await page.locator('#stage-canvas').focus();
    let found = false;
    for (let i = 0; i < 160; i++) {
      await page.keyboard.press('Tab');
      if (await target.evaluate(el => el === document.activeElement)) { found = true; break; }
    }
    assert.ok(found, 'Button is unreachable by Tab');
    await page.keyboard.press(key);
  } else await target.click();
}

async function saved(page) {
  const end = performance.now() + 10000;
  while (performance.now() < end) {
    const state = await readState(page);
    if (matchesSaved(state, expectedDocuments.get(page))) return state;
    await sleep(50);
  }
  assert.fail('Saved status and real workspace did not converge within 10s');
}

async function observePoint(page, x, y, before, axis, options = {}) {
  const state = await readState(page); const l = effective(state.document, 'L1');
  assertCoordinate(l.x, x, 'x'); assertCoordinate(l.y, y, 'y');
  assertUnchangedExceptAxis(before, state.document, 'L1', axis, options);
  // All fixed point scenarios are ON; ALIGN-08 uses its separate all-ratio observer.
  assert.equal(await page.locator('#ratio-only').isChecked(), true, 'Fixed current-ratio scope changed during the scenario');
  assertCurrentRatioOnly(before, state.document, 'L1', axis, options);
  assert.equal(state.selected, 'L1'); await rendered(page);
  const settled = await readState(page);
  assert.deepEqual(settled.document, state.document, 'Document drifted while the preview was rendering');
  expectedDocuments.set(page, state.document);
  return state;
}

async function singleScope(page, initial, axis, options = {}) {
  const state = await readState(page);
  assertCurrentRatioOnly(initial, state.document, 'L1', axis, options);
}

async function noop(page, index, log) {
  await saved(page);
  const before = await readState(page);
  await activate(page, index);
  await sleep(1000);
  const after = await readState(page);
  const observation = { command: NAMES[index], observationMs: 1000, putsBefore: before.storage.puts, putsAfter: after.storage.puts, redoBefore: before.redoDisabled, redoAfter: after.redoDisabled };
  log.noop.push(observation);
  assert.deepEqual(after.document, before.document, 'No-op changed the document structure');
  assert.deepEqual(after.stored, before.stored, 'No-op changed the persisted document');
  assert.equal(after.storage.puts, before.storage.puts, 'No-op requested an extra workspace put');
  assert.equal(after.undoDisabled, before.undoDisabled); assert.equal(after.redoDisabled, before.redoDisabled);
}

async function runScenario(page, scenario, log) {
  const initial = scenario.document;
  const point = async (...args) => {
    const state = await observePoint(...args);
    log.steps.push({ document: state.document, stored: state.stored, undoDisabled: state.undoDisabled, redoDisabled: state.redoDisabled });
    return state;
  };
  const buttons = await allButtons(page);
  if (scenario.id !== 'ALIGN-10') assert.ok(buttons.every(b => !b.disabled), 'Selection exists, but alignment actions are disabled');
  switch (scenario.id) {
    case 'ALIGN-01':
      await activate(page, 0); await point(page, 0, .22, initial, 'x'); await singleScope(page, initial, 'x'); break;
    case 'ALIGN-02':
      await activate(page, 1, 'Enter'); await point(page, .3, .22, initial, 'x'); await singleScope(page, initial, 'x'); break;
    case 'ALIGN-03':
    case 'ALIGN-06': {
      const horizontal = scenario.id === 'ALIGN-03'; const axis = horizontal ? 'x' : 'y';
      await activate(page, horizontal ? 2 : 5);
      await point(page, horizontal ? .98 : .18, horizontal ? .22 : .98, initial, axis);
      await singleScope(page, initial, axis);
      const input = page.locator(horizontal ? '#text-x' : '#text-y');
      assert.equal(await input.inputValue(), '98');
      assert.ok(await input.evaluate(el => el.validity.valid), '98% violates the position input range');
      await page.locator('#stage-canvas').focus();
      await page.keyboard.press(horizontal ? 'ArrowLeft' : 'ArrowUp');
      await point(page, horizontal ? .978 : .18, horizontal ? .22 : .978, initial, axis, { effectiveOnlyOpposite: true });
      await singleScope(page, initial, axis, { effectiveOnlyOpposite: true });
      await page.keyboard.press(horizontal ? 'ArrowRight' : 'ArrowDown');
      await point(page, horizontal ? .98 : .18, horizontal ? .22 : .98, initial, axis, { effectiveOnlyOpposite: true });
      await singleScope(page, initial, axis, { effectiveOnlyOpposite: true });
      break;
    }
    case 'ALIGN-04':
      await activate(page, 3); await point(page, .18, 0, initial, 'y'); await singleScope(page, initial, 'y'); break;
    case 'ALIGN-05':
      await activate(page, 4, 'Space'); await point(page, .18, .4, initial, 'y'); await singleScope(page, initial, 'y'); break;
    case 'ALIGN-07': {
      await activate(page, 2); await point(page, .4, .22, initial, 'x'); await singleScope(page, initial, 'x');
      await page.locator('#undo-btn').click(); assert.deepEqual((await readState(page)).document, initial);
      assert.ok(await page.locator('#undo-btn').isDisabled(), 'One alignment must use one undo step');
      await page.locator('#redo-btn').click(); await point(page, .4, .22, initial, 'x'); await singleScope(page, initial, 'x'); break;
    }
    case 'ALIGN-08': {
      const assertAll = async expected => {
        assert.equal(await page.locator('#ratio-only').isChecked(), false, 'Fixed all-ratio scope changed during the scenario');
        const { document: d } = await readState(page);
        for (const ratio of RATIOS) {
          const layer = effective(d, 'L1', ratio);
          assertCoordinate(layer.x, expected === 'initial' ? .18 : ratio === 'portrait' ? .2 : .3, `${ratio}.x`);
          assertCoordinate(layer.y, .22, `${ratio}.y`);
        }
        assertCoordinate(d.layers.find(l => l.id === 'L1').x, expected === 'initial' ? .18 : .3, 'base.x follows square target');
        assertUnchangedExceptAxis(initial, d, 'L1', 'x'); await rendered(page);
        assert.deepEqual((await readState(page)).document, d, 'Document drifted during all-ratio rendering');
        expectedDocuments.set(page, d); log.steps.push({ document: d });
      };
      await activate(page, 1); await assertAll('aligned');
      await page.locator('#undo-btn').click(); await assertAll('initial');
      assert.deepEqual((await readState(page)).document, initial);
      assert.ok(await page.locator('#undo-btn').isDisabled(), 'All ratios must undo in one step');
      await page.locator('#redo-btn').click(); await assertAll('aligned'); break;
    }
    case 'ALIGN-09': {
      const first = page.getByRole('button', { name: NAMES[1], exact: true });
      const second = page.getByRole('button', { name: NAMES[2], exact: true });
      // Timestamp real DOM click events; slow automation is not evidence of a <=700ms pair.
      await page.evaluate(() => {
        window.__ALIGNMENT_CLICK_TIMES__ = [];
        document.addEventListener('click', e => {
          const b = e.target.closest('button');
          if (b && e.isTrusted) window.__ALIGNMENT_CLICK_TIMES__.push(performance.now());
        }, true);
      });
      await first.click();
      const middle = await readState(page); assertCoordinate(effective(middle.document, 'L1').x, .3, 'first click x');
      assertCoordinate(effective(middle.document, 'L1').y, .22, 'first click y');
      assert.equal(middle.selected, 'L1'); assertCurrentRatioOnly(initial, middle.document, 'L1', 'x');
      log.steps.push({ document: middle.document });
      await second.click();
      const times = await page.evaluate(() => window.__ALIGNMENT_CLICK_TIMES__);
      if (times.length !== 2) throw new InputConditionError('Two trusted click timestamps were not observed');
      log.fastClickIntervalMs = times[1] - times[0];
      if (!Number.isFinite(log.fastClickIntervalMs) || log.fastClickIntervalMs < 0 || log.fastClickIntervalMs > 700) throw new InputConditionError('Fast-pair input interval <=700ms was not achieved');
      await point(page, .6, .22, initial, 'x');
      await page.locator('#undo-btn').click(); await point(page, .3, .22, initial, 'x');
      await page.locator('#undo-btn').click(); await point(page, .18, .22, initial, 'x');
      assert.ok(await page.locator('#undo-btn').isDisabled());
      await page.locator('#redo-btn').click(); await point(page, .3, .22, initial, 'x');
      assert.ok(!(await page.locator('#redo-btn').isDisabled()), 'One redo must remain');
      await noop(page, 1, log);
      await page.locator('#redo-btn').click(); await point(page, .6, .22, initial, 'x');
      assert.ok(await page.locator('#redo-btn').isDisabled());
      await noop(page, 2, log);
      assert.ok(await page.locator('#redo-btn').isDisabled());
      // A duplicate undo entry can preserve the enabled flag, so test its actual result too.
      await page.locator('#undo-btn').click(); await point(page, .3, .22, initial, 'x');
      await page.locator('#undo-btn').click(); await point(page, .18, .22, initial, 'x');
      assert.ok(await page.locator('#undo-btn').isDisabled(), 'Either no-op inserted an extra history entry');
      await page.locator('#redo-btn').click(); await point(page, .3, .22, initial, 'x');
      await page.locator('#redo-btn').click(); await point(page, .6, .22, initial, 'x');
      await saved(page); log.beforeReload = await readState(page);
      await page.reload({ waitUntil: 'load' });
      await page.waitForFunction(() => Boolean(window.__MOA_QA__));
      await point(page, .6, .22, initial, 'x');
      assert.deepEqual((await readState(page)).document, log.beforeReload.document, 'Reopening changed the saved document');
      return;
    }
    case 'ALIGN-10': {
      assert.ok(buttons.every(b => b.disabled), 'All six actions must be disabled with no layer');
      const before = await readState(page);
      await page.locator('#stage-canvas').focus();
      for (let i = 0; i < 40; i++) {
        await page.keyboard.press('Tab');
        const active = await page.evaluate(() => {
          const el = document.activeElement;
          return el?.getAttribute('aria-label') || el?.textContent?.trim();
        });
        assert.ok(!NAMES.includes(active), 'Disabled alignment button remains in Tab order');
      }
      await page.locator('#stage-canvas').press('Enter'); await page.locator('#stage-canvas').press('Space');
      await sleep(1000);
      const after = await readState(page);
      assert.deepEqual(after.document, initial); assert.deepEqual(after.stored, initial);
      assert.equal(after.storage.puts, before.storage.puts, 'Disabled actions wrote to storage');
      assert.equal(after.selected, null); return;
    }
    default: assert.fail('Unknown fixed case');
  }
  const persisted = await saved(page);
  assert.deepEqual(persisted.stored, persisted.document);
}

async function main() {
  const opt = options(process.argv.slice(2));
  if (opt.help) {
    console.log('npm run test:alignment -- [--phase preparation|A|B] [--port 4191] [--base-url http://127.0.0.1:4191/] [--out ../task5-results/new-run] [--browser-path PATH] [--process-record REAL_ID] [--manifest-sha256 S0_MANIFEST_SHA]');
    return;
  }
  // Output paths are new, external directories; never overwrite a prior round.
  await prepareOutputDirectory(ROOT, opt.out);
  const started = performance.now();
  const report = {
    format: 'moa-alignment-round-v1', phase: opt.phase,
    preparationOnly: opt.phase === 'preparation', platformRecordProvided: opt['process-record'] || null,
    platformRecordVerifiedByRunner: false, aiSessionUsageMeasured: false,
    startedAt: new Date().toISOString(), baseUrl: opt.url,
    environment: { node: process.version, os: `${os.platform()} ${os.release()}`, playwright: null, browser: null },
    source: { head: git('rev-parse', 'HEAD'), status: git('status', '--porcelain=v1', '--untracked-files=all') },
    cases: CASE_IDS.map(id => ({ id, status: 'NOT_RUN', reason: 'Not started', observations: null })),
    runnerErrors: [],
  };
  let ownedServer; let browser; let browserServer; let activeContext; let activeCaseAbort; let interrupted = false;
  const stop = signal => {
    interrupted = true; report.runnerErrors.push({ type: 'interrupted', signal });
    activeCaseAbort?.abort(new Error(`Operator interrupted: ${signal}`));
    void activeContext?.close().catch(() => {});
  };
  const onInt = () => stop('SIGINT'); const onTerm = () => stop('SIGTERM');
  process.once('SIGINT', onInt); process.once('SIGTERM', onTerm);
  try {
    report.fixedAssets = await verifiedAssets();
    if (opt.phase !== 'preparation') assert.equal(report.fixedAssets.manifest_sha256, opt['manifest-sha256'], 'Manifest differs from the S0 value recorded outside this checkout');
    const pkg = JSON.parse(await fs.readFile(path.join(ROOT, 'node_modules/playwright/package.json'), 'utf8'));
    report.environment.playwright = pkg.version;
    report.source.filesBefore = await fileManifest(await productFiles());
    if (opt.phase !== 'preparation') {
      assert.ok(report.source.head, 'Actual A/B run requires a source commit');
      assert.equal(report.source.status, '', 'Actual A/B run requires a clean repository; commit the exact tested source first');
      report.source.committedFiles = await verifyCommittedSource([...new Set([...Object.keys(report.source.filesBefore), ...Object.keys(report.fixedAssets.files), 'task5/manifest.json', 'scripts/serve.mjs'])]);
    }
    ownedServer = await openLocalServer(opt);
    await verifyServedFiles(opt.url, report.source.filesBefore);
    report.source.servedBytesMatch = true;
    const selectedBrowser = await browserExecutable(opt);
    report.environment.browserSelection = { mode: selectedBrowser.mode, executableName: path.basename(selectedBrowser.executable), executableSha256: sha(await fs.readFile(selectedBrowser.executable)) };
    browserServer = await chromium.launchServer({ executablePath: selectedBrowser.executable, headless: true, host: '127.0.0.1' });
    browser = await chromium.connect(browserServer.wsEndpoint(), { timeout: 10000 });
    report.environment.browser = browser.version();
    const inputs = JSON.parse(await fs.readFile(path.join(HERE, 'inputs.json'), 'utf8'));
    assert.deepEqual(inputs.scenarios.map(s => s.id), CASE_IDS);
    for (const result of report.cases) {
      if (interrupted) break;
      const t0 = performance.now(); const log = { noop: [], steps: [] }; result.startedAt = new Date().toISOString();
      let page; let context; let setupComplete = false; let appResponded = false; let caseTimedOut = false;
      const caseAbort = new AbortController(); activeCaseAbort = caseAbort;
      const pageErrors = []; const externalRequests = [];
      try {
        await withDeadline(async signal => {
          context = await browser.newContext({ viewport: { width: 1480, height: 1100 }, deviceScaleFactor: 1, acceptDownloads: false, serviceWorkers: 'block' });
          // A late context belongs to this case, never to a following case.
          if (signal.aborted) { void context.close().catch(() => {}); throw signal.reason; }
          activeContext = context;
          await context.addInitScript(instrumentStorage);
          await context.route('**/*', route => {
            if (new URL(route.request().url()).origin !== new URL(opt.url).origin) {
              externalRequests.push({ origin: new URL(route.request().url()).origin, method: route.request().method() });
              return route.abort();
            }
            return route.continue();
          });
          page = await context.newPage(); page.setDefaultTimeout(2500); page.setDefaultNavigationTimeout(10000);
          page.on('pageerror', error => pageErrors.push(error.message));
          const scenario = inputs.scenarios.find(s => s.id === result.id);
          await seeded(page, scenario, opt.url, () => { appResponded = true; }); setupComplete = true;
          log.initial = await readState(page);
          await runScenario(page, scenario, log);
          assert.deepEqual(pageErrors, [], 'Uncaught page exceptions');
          assert.deepEqual(externalRequests, [], 'Unexpected external API/model request');
        }, { timeoutMs: 30000, label: 'Fixed case setup and actions', signal: caseAbort.signal, onAbort: reason => {
          caseTimedOut = reason instanceof DeadlineError;
          void context?.close().catch(() => {});
        } });
        result.status = 'PASS'; delete result.reason;
      } catch (error) {
        result.status = classifyCaseFailure(error, { setupComplete, appResponded, pageErrorCount: pageErrors.length, interrupted });
        result.reason = error.message; result.errorType = error.name;
        result.setupComplete = setupComplete;
        if (error instanceof InputConditionError) report.runnerErrors.push({ case: result.id, type: 'input-condition-not-achieved', message: error.message });
        else if (!setupComplete || interrupted) report.runnerErrors.push({ case: result.id, type: appResponded && !interrupted ? 'app-bootstrap-or-seed-observation' : 'setup-or-interruption', message: error.message });
      } finally {
        result.endedAt = new Date().toISOString(); result.durationMs = Math.round(performance.now() - t0);
        result.pageErrors = pageErrors; result.externalRequests = externalRequests; result.timedOut = caseTimedOut;
        if (page && !page.isClosed()) {
          if (setupComplete && !caseTimedOut && !interrupted) {
            try { log.final = await withDeadline(() => readState(page), { timeoutMs: 2000, label: 'Final evidence read' }); }
            catch (error) { log.finalReadError = error.message; report.runnerErrors.push({ case: result.id, type: 'final-evidence-read', message: error.message }); }
            try { await page.screenshot({ path: path.join(opt.out, `${result.id}.png`), fullPage: true, timeout: 3000 }); result.screenshot = `${result.id}.png`; }
            catch (e) { result.screenshotError = e.message; report.runnerErrors.push({ case: result.id, type: 'screenshot-artifact', message: e.message }); }
          } else log.finalReadSkipped = 'Case did not finish setup, exceeded deadline, or was interrupted';
        }
        result.observations = `${result.id}.json`;
        await writeJSON(path.join(opt.out, result.observations), log);
        try { if (context) await withDeadline(() => context.close(), { timeoutMs: 3000, label: 'Owned case context cleanup' }); }
        catch (error) { report.runnerErrors.push({ case: result.id, type: 'context-cleanup', message: error.message }); }
        if (activeContext === context) activeContext = null;
        if (activeCaseAbort === caseAbort) activeCaseAbort = null;
        console.log(`${result.id}: ${result.status}${result.reason ? ` - ${result.reason.split('\n')[0]}` : ''}`);
        await writeJSON(path.join(opt.out, 'report.json'), report);
      }
    }
  } catch (error) {
    report.runnerErrors.push({ type: 'runner-startup-or-source', message: error.message });
  } finally {
    const closeOwned = async (label, fn) => {
      try { await withDeadline(fn, { timeoutMs: 3000, label }); }
      catch (error) { report.runnerErrors.push({ type: 'owned-resource-cleanup', resource: label, message: error.message }); }
    };
    if (activeContext) await closeOwned('Final context close', () => activeContext.close());
    if (browser) await closeOwned('Owned browser client close', () => browser.close());
    if (browserServer) {
      await closeOwned('Owned browser server close', () => browserServer.close());
      try {
        const ownedProcess = browserServer.process();
        if (ownedProcess.exitCode === null && ownedProcess.signalCode === null) {
          await closeOwned('Owned browser forced cleanup', () => browserServer.kill());
          if (ownedProcess.exitCode === null && ownedProcess.signalCode === null) ownedProcess.kill('SIGKILL');
        }
      } catch (error) { report.runnerErrors.push({ type: 'owned-process-cleanup', message: error.message }); }
    }
    if (ownedServer && ownedServer.exitCode === null) {
      ownedServer.kill();
      await Promise.race([new Promise(resolve => ownedServer.once('exit', resolve)), sleep(1500)]);
    }
    process.removeListener('SIGINT', onInt); process.removeListener('SIGTERM', onTerm);
    if (report.source.filesBefore) {
      try {
        report.source.filesAfter = await fileManifest(await productFiles());
        report.source.bytesUnchanged = isDeepStrictEqual(report.source.filesBefore, report.source.filesAfter);
        if (!report.source.bytesUnchanged) report.runnerErrors.push({ type: 'source-changed-during-run', message: 'Results are not one fixed source version' });
      } catch (error) { report.runnerErrors.push({ type: 'source-manifest-read', message: error.message }); }
    }
    try {
      report.source.headAfter = git('rev-parse', 'HEAD');
      report.source.statusAfter = git('status', '--porcelain=v1', '--untracked-files=all');
      if (report.source.headAfter !== report.source.head || report.source.statusAfter !== report.source.status) report.runnerErrors.push({ type: 'git-state-changed-during-run', message: 'HEAD/worktree status changed during this round' });
      if (report.fixedAssets) {
        const finalAssets = await verifiedAssets();
        report.fixedAssetsAfterMatch = isDeepStrictEqual(finalAssets, report.fixedAssets);
        if (!report.fixedAssetsAfterMatch) report.runnerErrors.push({ type: 'fixed-assets-changed-during-run', message: 'Frozen asset manifest changed during this round' });
      }
    } catch (error) { report.runnerErrors.push({ type: 'asset-final-check', message: error.message }); }
    report.endedAt = new Date().toISOString(); report.durationMs = Math.round(performance.now() - started);
    report.summary = summarize(report.cases);
    report.validRound = !report.runnerErrors.length && report.cases.every(c => c.status !== 'NOT_RUN');
    if (!report.validRound && report.summary.exitCode === 0) report.summary.exitCode = 2;
    report.aiExperimentResult = opt.phase === 'preparation' ? 'not an A/B experiment result' : 'declared test round only; session usage and platform records require separate evidence';
    await writeJSON(path.join(opt.out, 'report.json'), report);
    await fs.writeFile(path.join(opt.out, 'summary.txt'), [
      `Phase: ${opt.phase}`, `PASS ${report.summary.pass} / FAIL ${report.summary.fail} / NOT_RUN ${report.summary.notRun}`,
      `Error round: ${report.summary.errorRound}`, `Valid execution: ${report.validRound}`,
      `HEAD: ${report.source.head || 'unavailable'}; dirty: ${Boolean(report.source.status)}`,
      `This is ${report.aiExperimentResult}.`,
    ].join('\n') + '\n', 'utf8');
    console.log(`PASS ${report.summary.pass} / FAIL ${report.summary.fail} / NOT_RUN ${report.summary.notRun}`);
    console.log(`Report: ${opt.out}`); process.exitCode = report.summary.exitCode;
  }
}

main().catch(error => { console.error(`Runner could not start: ${error.message}`); process.exitCode = 2; });
