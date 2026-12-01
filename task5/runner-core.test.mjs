import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CASE_IDS, EPS, effective, assertCoordinate, assertUnchangedExceptAxis, assertSixButtons, summarize,
  assertCurrentRatioOnly, matchesSaved,
  InputConditionError, classifyCaseFailure,
} from './runner-core.mjs';

const names = ['박스 왼쪽', '박스 가로 가운데', '박스 오른쪽', '박스 위쪽', '박스 세로 가운데', '박스 아래쪽'];
const copy = value => structuredClone(value);
function document() {
  return {
    version: 1, id: 'T05-DOC', ratio: 'square', name: 'fixture',
    background: { image: null, color: '#FFFFFF' }, brand: { name: '' },
    layers: [
      { id: 'L1', text: '정렬 확인', x: .18, y: .22, width: .4, height: .2, visible: true },
      { id: 'L2', text: '유지 확인', x: .08, y: .72, width: .22, height: .08, visible: true },
    ],
    overrides: { portrait: { L1: { width: .6, height: .3 } } },
  };
}
function freezeDeep(value) {
  for (const child of Object.values(value)) if (child && typeof child === 'object') freezeDeep(child);
  return Object.freeze(value);
}

test('fixed case list is exactly ten unique IDs and cannot be changed', () => {
  assert.deepEqual(CASE_IDS, Array.from({ length: 10 }, (_, i) => `ALIGN-${String(i + 1).padStart(2, '0')}`));
  assert.equal(new Set(CASE_IDS).size, 10);
  assert.throws(() => CASE_IDS.push('ALIGN-11'), TypeError);
});

test('effective reads the active or explicit ratio and returns an independent merge', () => {
  const doc = freezeDeep(document());
  assert.equal(effective(doc, 'L1').width, .4);
  const layer = effective(doc, 'L1', 'portrait');
  assert.equal(layer.width, .6);
  assert.equal(layer.height, .3);
  assert.equal(layer.x, .18);
  layer.x = .99;
  assert.equal(doc.layers[0].x, .18);
  assert.equal(effective(doc, 'missing'), null);
});

test('coordinate observation accepts exact values and the inclusive EPS boundary', () => {
  assertCoordinate(.3, .3, 'x');
  assertCoordinate(.3 + EPS / 2, .3, 'x');
  assertCoordinate(EPS, 0, 'x');
  assertCoordinate(-EPS, 0, 'x');
  assert.throws(() => assertCoordinate(EPS * 1.001, 0, 'x'), /absolute tolerance/);
});

for (const invalid of [NaN, Infinity, -Infinity, '.3', null, undefined, true]) {
  test(`coordinate observation rejects non-finite/coerced actual and expected: ${String(invalid)}`, () => {
    assert.throws(() => assertCoordinate(invalid, .3, 'x'), /actual must be a finite number/);
    assert.throws(() => assertCoordinate(.3, invalid, 'x'), /expected must be a finite number/);
  });
}

test('axis assertion allows base and ratio-only axis changes without mutating either input', () => {
  const before = freezeDeep(document());
  const after = document();
  after.layers[0].x = .3;
  after.overrides.square = { L1: { x: .3 } };
  after.overrides.portrait.L1.x = .2;
  const snapshot = copy(after);
  assertUnchangedExceptAxis(before, after, 'L1', 'x');
  assert.deepEqual(after, snapshot);
  after.overrides.square = { L1: {} };
  assertUnchangedExceptAxis(before, after, 'L1', 'x');
});

test('axis assertion permits removal of only a redundant changed-axis override', () => {
  const before = document();
  before.overrides.square = { L1: { x: .18 } };
  const after = copy(before);
  after.layers[0].x = .3;
  delete after.overrides.square;
  assertUnchangedExceptAxis(before, after, 'L1', 'x');
});

for (const [field, value] of [['y', .23], ['width', .6], ['height', .4], ['text', 'changed'], ['visible', false]]) {
  test(`axis assertion rejects selected layer ${field} changes`, () => {
    const before = document();
    const after = copy(before);
    after.layers[0].x = .3;
    after.layers[0][field] = value;
    assert.throws(() => assertUnchangedExceptAxis(before, after, 'L1', 'x'), /Data outside/);
  });
}

test('axis assertion rejects changes in other layers, override sizes, and document metadata', () => {
  const before = document();
  const mutations = [
    doc => { doc.layers[1].x = .3; },
    doc => { doc.overrides.portrait.L1.width = .4; },
    doc => { doc.overrides.square = { L2: { x: .3 } }; },
    doc => { doc.brand.name = 'changed'; },
    doc => { doc.background.image = 'changed'; },
    doc => { doc.ratio = 'portrait'; },
    doc => { doc.layers.reverse(); },
  ];
  for (const mutate of mutations) {
    const after = copy(before);
    mutate(after);
    assert.throws(() => assertUnchangedExceptAxis(before, after, 'L1', 'x'), /Data outside/);
  }
});

test('opposite-axis representation is exact by default but may be equivalent in the manual-key step', () => {
  const before = document();
  const after = copy(before);
  after.overrides.square = { L1: { x: .978, y: .22 } };
  assert.throws(() => assertUnchangedExceptAxis(before, after, 'L1', 'x'), /Data outside/);
  assertUnchangedExceptAxis(before, after, 'L1', 'x', { effectiveOnlyOpposite: true });
  after.overrides.square.L1.y = .23;
  assert.throws(() => assertUnchangedExceptAxis(before, after, 'L1', 'x', { effectiveOnlyOpposite: true }), /unchanged effective y/);
});

test('manual-key allowance checks all ratios and still protects sizes and other layers', () => {
  const before = document();
  const after = copy(before);
  after.layers[0].y = .978;
  after.overrides.story = { L1: { x: .18 } };
  assertUnchangedExceptAxis(before, after, 'L1', 'y', { effectiveOnlyOpposite: true });
  after.overrides.story.L1.x = .19;
  assert.throws(() => assertUnchangedExceptAxis(before, after, 'L1', 'y', { effectiveOnlyOpposite: true }), /story.*unchanged effective x/);
  after.overrides.story.L1.x = .18;
  after.layers[1].text = 'changed';
  assert.throws(() => assertUnchangedExceptAxis(before, after, 'L1', 'y', { effectiveOnlyOpposite: true }), /Data outside/);
});

test('axis assertion cannot pass vacuously for absent/duplicate layers or malformed overrides', () => {
  const before = document();
  const after = copy(before);
  after.layers = [];
  assert.throws(() => assertUnchangedExceptAxis(before, after, 'L1', 'x'), /exactly one layer/);
  assert.throws(() => assertUnchangedExceptAxis(after, after, 'L1', 'x'), /exactly one layer/);
  after.layers = [copy(before.layers[0]), copy(before.layers[0])];
  assert.throws(() => assertUnchangedExceptAxis(before, after, 'L1', 'x'), /exactly one layer/);
  after.layers = copy(before.layers);
  after.overrides.square = { L1: null };
  assert.throws(() => assertUnchangedExceptAxis(before, after, 'L1', 'x'), /override must be an object/);
  after.overrides = { invented: { L1: { x: .3 } } };
  assert.throws(() => assertUnchangedExceptAxis(before, after, 'L1', 'x'), /unsupported override ratio/);
  assert.throws(() => assertUnchangedExceptAxis(before, before, 'L1', 'width'), /axis must be x or y/);
});

test('current-ratio assertion allows only the active override and leaves its inputs untouched', () => {
  const before = freezeDeep(document());
  const after = document();
  after.overrides.square = { L1: { x: .3 } };
  const expected = copy(after);
  assertCurrentRatioOnly(before, freezeDeep(after), 'L1', 'x');
  assert.deepEqual(after, expected);

  const portraitBefore = document();
  portraitBefore.ratio = 'portrait';
  const portraitAfter = copy(portraitBefore);
  portraitAfter.overrides.portrait.L1.x = .4;
  assertCurrentRatioOnly(portraitBefore, portraitAfter, 'L1', 'x');
});

test('current-ratio assertion rejects a base-axis mutation hidden by a correct active override', () => {
  const before = document();
  const after = copy(before);
  after.layers[0].x = .3;
  after.overrides.square = { L1: { x: .3 } };
  assert.throws(() => assertCurrentRatioOnly(before, after, 'L1', 'x'), /changed the base layers/);
});

test('current-ratio assertion rejects noncurrent axis mutation despite correct active coordinates', () => {
  const before = document();
  for (const ratio of ['portrait', 'story', 'wide']) {
    const after = copy(before);
    after.overrides.square = { L1: { x: .3 } };
    after.overrides[ratio] ||= {};
    after.overrides[ratio].L1 = { ...after.overrides[ratio].L1, x: .3 };
    assert.throws(() => assertCurrentRatioOnly(before, after, 'L1', 'x'), /Other ratio mutated/);
  }
});

test('current-ratio manual-key allowance does not relax base or other-ratio protection', () => {
  const before = document();
  const after = copy(before);
  after.overrides.square = { L1: { x: .978, y: .22 } };
  assert.throws(() => assertCurrentRatioOnly(before, after, 'L1', 'x'), /Data outside/);
  assertCurrentRatioOnly(before, after, 'L1', 'x', { effectiveOnlyOpposite: true });
  after.overrides.story = { L1: { y: .22 } };
  assert.throws(() => assertCurrentRatioOnly(before, after, 'L1', 'x', { effectiveOnlyOpposite: true }), /Other ratio mutated/);
  delete after.overrides.story;
  after.layers[0].x = .978;
  assert.throws(() => assertCurrentRatioOnly(before, after, 'L1', 'x', { effectiveOnlyOpposite: true }), /changed the base layers/);
});

test('save matching requires both observed documents to equal the intended edit', () => {
  const intended = document();
  intended.overrides.square = { L1: { x: .3 } };
  const good = { saveStatus: '이 브라우저에 저장됨', document: copy(intended), stored: copy(intended) };
  assert.equal(matchesSaved(good, intended), true);

  const rolledBack = document();
  const falseSuccess = { saveStatus: good.saveStatus, document: copy(rolledBack), stored: copy(rolledBack) };
  assert.equal(matchesSaved(falseSuccess, intended), false);
  assert.equal(matchesSaved({ ...good, document: rolledBack }, intended), false);
  assert.equal(matchesSaved({ ...good, stored: rolledBack }, intended), false);
});

test('save matching ignores object-key order without relaxing field values or array order', () => {
  const intended = document();
  const reordered = Object.fromEntries(Object.entries(intended).reverse());
  reordered.overrides = { portrait: { L1: { height: .3, width: .6 } } };
  const state = { saveStatus: '이 브라우저에 저장됨', document: reordered, stored: copy(intended) };
  assert.equal(matchesSaved(state, intended), true);
  state.document = copy(intended);
  state.document.layers.reverse();
  assert.equal(matchesSaved(state, intended), false);
});

test('save matching rejects pending/error/missing status and absent expected snapshots', () => {
  const expected = document();
  for (const saveStatus of ['저장 중…', '이 브라우저에 저장', '저장 실패 · JSON 백업 필요', undefined]) {
    assert.equal(matchesSaved({ saveStatus, document: copy(expected), stored: copy(expected) }, expected), false);
  }
  assert.equal(matchesSaved({ saveStatus: '이 브라우저에 저장됨' }, undefined), false);
  assert.equal(matchesSaved(null, expected), false);
  assert.equal(matchesSaved({ saveStatus: '이 브라우저에 저장됨', document: expected }, expected), false);
});

test('six-button assertion accepts observed objects or exact names in any order', () => {
  assertSixButtons(names);
  assertSixButtons([...names].reverse().map(name => ({ name, disabled: true })));
});

test('six-button assertion rejects empty, absent, duplicate, wrong, or unobserved controls', () => {
  for (const buttons of [[], names.slice(0, 5), [...names, names[0]], Array(6).fill(names[0]),
    [...names.slice(0, 5), '아래쪽'], Array(6).fill({ disabled: true }), null]) {
    assert.throws(() => assertSixButtons(buttons));
  }
});

test('summary returns zero only for the same ten unique PASS cases', () => {
  const result = summarize(CASE_IDS.map(id => ({ id, status: 'PASS' })));
  assert.deepEqual(result, { pass: 10, fail: 0, notRun: 0, PASS: 10, FAIL: 0, NOT_RUN: 0, errorRound: false, exitCode: 0 });
});

test('summary preserves unexecuted cases and cannot promote a partial run to success', () => {
  assert.deepEqual(summarize([]), { pass: 0, fail: 0, notRun: 10, PASS: 0, FAIL: 0, NOT_RUN: 10, errorRound: false, exitCode: 2 });
  const result = summarize(CASE_IDS.slice(0, 9).map(id => ({ id, status: 'PASS' })));
  assert.equal(result.pass, 9);
  assert.equal(result.notRun, 1);
  assert.equal(result.errorRound, false);
  assert.equal(result.exitCode, 2);
});

test('any observed FAIL marks one error round even when the rest did not run', () => {
  const result = summarize([{ id: CASE_IDS[0], status: 'FAIL' }, { id: CASE_IDS[1], status: 'NOT_RUN' }]);
  assert.equal(result.fail, 1);
  assert.equal(result.notRun, 9);
  assert.equal(result.errorRound, true);
  assert.equal(result.exitCode, 1);
});

test('summary rejects duplicate IDs, unknown IDs and invented statuses instead of inflating PASS', () => {
  assert.throws(() => summarize(Array(10).fill({ id: CASE_IDS[0], status: 'PASS' })), /Duplicate/);
  assert.throws(() => summarize([{ id: 'ALIGN-11', status: 'PASS' }]), /fixed ALIGN case/);
  assert.throws(() => summarize([{ id: CASE_IDS[0], status: 'SKIP' }]), /Invalid result status/);
  assert.throws(() => summarize(null), /must be an array/);
});

test('undelivered fixed input remains NOT_RUN after setup and does not create an error round', () => {
  const error = new InputConditionError('Required input evidence was not delivered');
  assert.ok(error instanceof Error);
  assert.equal(error.name, 'InputConditionError');
  const status = classifyCaseFailure(error, { setupComplete: true, appResponded: true, pageErrorCount: 1 });
  assert.equal(status, 'NOT_RUN');
  const result = summarize([{ id: CASE_IDS[8], status }]);
  assert.equal(result.errorRound, false);
  assert.equal(result.exitCode, 2);
});

test('failure classification distinguishes observed product failures and interrupted/unstarted cases', () => {
  const error = new Error('Failure');
  assert.equal(classifyCaseFailure(error), 'NOT_RUN');
  for (const observation of [{ setupComplete: true }, { appResponded: true }, { pageErrorCount: 1 }]) {
    assert.equal(classifyCaseFailure(error, observation), 'FAIL');
    assert.equal(classifyCaseFailure(error, { ...observation, interrupted: true }), 'NOT_RUN');
  }
  assert.equal(classifyCaseFailure(error, { pageErrorCount: 0 }), 'NOT_RUN');
});
