import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';

export const CASE_IDS = Object.freeze(
  Array.from({ length: 10 }, (_, index) => `ALIGN-${String(index + 1).padStart(2, '0')}`),
);
export const EPS = 1e-9;

export class InputConditionError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'InputConditionError';
  }
}

/** Failure to deliver the fixed input is not an observed product failure. */
export function classifyCaseFailure(error, {
  setupComplete = false, appResponded = false, pageErrorCount = 0, interrupted = false,
} = {}) {
  if (interrupted || error instanceof InputConditionError) return 'NOT_RUN';
  return setupComplete || appResponded || pageErrorCount > 0 ? 'FAIL' : 'NOT_RUN';
}

const RATIOS = Object.freeze(['square', 'portrait', 'story', 'wide']);
const BUTTON_NAMES = Object.freeze([
  '박스 왼쪽', '박스 가로 가운데', '박스 오른쪽',
  '박스 위쪽', '박스 세로 가운데', '박스 아래쪽',
]);
const own = (value, key) => Object.hasOwn(value, key);
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Read the existing base/override representation without changing the document. */
export function effective(doc, id, ratio = doc.ratio) {
  assert.ok(Array.isArray(doc?.layers), 'Document layers must be an array');
  const layer = doc.layers.find(item => item.id === id);
  if (!layer) return null;
  return structuredClone({ ...layer, ...(doc.overrides?.[ratio]?.[id] || {}) });
}

export function assertCoordinate(actual, expected, label = 'coordinate') {
  assert.ok(typeof actual === 'number' && Number.isFinite(actual), `${label}: actual must be a finite number`);
  assert.ok(typeof expected === 'number' && Number.isFinite(expected), `${label}: expected must be a finite number`);
  assert.ok(Math.abs(actual - expected) <= EPS,
    `${label}: expected ${expected}, observed ${actual} (absolute tolerance ${EPS})`);
}

function requireLayer(doc, id, label) {
  assert.ok(isRecord(doc), `${label}: document must be an object`);
  assert.ok(Array.isArray(doc.layers), `${label}: layers must be an array`);
  const matches = doc.layers.filter(layer => layer?.id === id);
  assert.equal(matches.length, 1, `${label}: expected exactly one layer ${id}`);
  assert.ok(isRecord(doc.overrides), `${label}: overrides must be an object`);
  for (const [ratio, mapping] of Object.entries(doc.overrides)) {
    assert.ok(RATIOS.includes(ratio), `${label}: unsupported override ratio ${ratio}`);
    assert.ok(isRecord(mapping), `${label}: ${ratio} overrides must be an object`);
    if (own(mapping, id)) assert.ok(isRecord(mapping[id]), `${label}: ${ratio}/${id} override must be an object`);
  }
}

function withoutAxes(doc, id, axes) {
  const projected = structuredClone(doc);
  const layer = projected.layers.find(item => item.id === id);
  for (const axis of axes) delete layer[axis];
  for (const [ratio, mapping] of Object.entries(projected.overrides)) {
    if (own(mapping, id)) {
      for (const axis of axes) delete mapping[id][axis];
      // A new axis-only override introduces these otherwise empty wrappers.
      if (Object.keys(mapping[id]).length === 0) delete mapping[id];
    }
    if (Object.keys(mapping).length === 0) delete projected.overrides[ratio];
  }
  return projected;
}

/** Ignore only the selected layer's permitted axis; all other data stays exact. */
export function assertUnchangedExceptAxis(before, after, id, axis, { effectiveOnlyOpposite = false } = {}) {
  assert.ok(axis === 'x' || axis === 'y', 'Changed axis must be x or y');
  assert.equal(typeof effectiveOnlyOpposite, 'boolean', 'effectiveOnlyOpposite must be boolean');
  requireLayer(before, id, 'before');
  requireLayer(after, id, 'after');
  const axes = [axis];
  if (effectiveOnlyOpposite) {
    const opposite = axis === 'x' ? 'y' : 'x';
    for (const ratio of RATIOS) {
      assertCoordinate(effective(after, id, ratio)[opposite], effective(before, id, ratio)[opposite],
        `${ratio}/${id}: unchanged effective ${opposite}`);
    }
    axes.push(opposite);
  }
  assert.deepStrictEqual(withoutAxes(after, id, axes), withoutAxes(before, id, axes),
    `Data outside ${id}.${axis} changed${effectiveOnlyOpposite ? ' (opposite-axis representation may differ)' : ''}`);
}

/** An ON action may change only the selected axis in the active ratio override. */
export function assertCurrentRatioOnly(before, after, id, axis, options = {}) {
  assertUnchangedExceptAxis(before, after, id, axis, options);
  assert.ok(RATIOS.includes(before.ratio), 'Current ratio must identify a supported canvas');
  assert.deepStrictEqual(after.layers, before.layers, 'Current-ratio action changed the base layers');
  for (const ratio of RATIOS) {
    if (ratio === before.ratio) continue;
    assert.deepStrictEqual(after.overrides[ratio], before.overrides[ratio], `Other ratio mutated: ${ratio}`);
  }
}

/** A matching live/store rollback is not proof that the intended edit was saved. */
export function matchesSaved(state, expectedDoc) {
  return isRecord(state) && isRecord(expectedDoc)
    && state.saveStatus === '이 브라우저에 저장됨'
    && isDeepStrictEqual(state.document, expectedDoc)
    && isDeepStrictEqual(state.stored, expectedDoc);
}

/** Assert the six observed controls exist; an empty list can never pass. */
export function assertSixButtons(buttons) {
  assert.ok(Array.isArray(buttons), 'Observed buttons must be an array');
  assert.equal(buttons.length, 6, 'Expected exactly six alignment buttons');
  const names = buttons.map(button => typeof button === 'string' ? button : button?.name);
  assert.ok(names.every(name => typeof name === 'string'), 'Every button must have an observed accessible name');
  assert.equal(new Set(names).size, 6, 'Alignment button names must be unique');
  assert.deepStrictEqual([...names].sort(), [...BUTTON_NAMES].sort(), 'Alignment button names do not match the fixed six controls');
}

/** Missing cases remain NOT_RUN; a partial run with any observed FAIL is an error round. */
export function summarize(cases) {
  assert.ok(Array.isArray(cases), 'Case results must be an array');
  const results = new Map();
  for (const item of cases) {
    assert.ok(isRecord(item) && CASE_IDS.includes(item.id), 'Result must identify one fixed ALIGN case');
    assert.ok(!results.has(item.id), `Duplicate result for ${item.id}`);
    assert.ok(['PASS', 'FAIL', 'NOT_RUN'].includes(item.status), `Invalid result status for ${item.id}`);
    results.set(item.id, item.status);
  }
  const counts = { pass: 0, fail: 0, notRun: 0 };
  for (const id of CASE_IDS) {
    const status = results.get(id) || 'NOT_RUN';
    counts[status === 'PASS' ? 'pass' : status === 'FAIL' ? 'fail' : 'notRun'] += 1;
  }
  const errorRound = counts.fail > 0;
  return {
    ...counts, PASS: counts.pass, FAIL: counts.fail, NOT_RUN: counts.notRun,
    errorRound, exitCode: errorRound ? 1 : counts.pass === CASE_IDS.length ? 0 : 2,
  };
}
