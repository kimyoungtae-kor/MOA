import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planLayerAlignment } from '../src/alignment.js';

const inputs = JSON.parse(readFileSync(new URL('../task5/inputs.json', import.meta.url), 'utf8'));
const fixture = id => structuredClone(inputs.scenarios.find(s => s.id === id).document);
const plan = (doc, command, ratioOnly = true, layerId = 'L1') => planLayerAlignment(doc, { layerId, command, ratioOnly });

for (const [command, axis, target] of [
  ['left', 'x', 0], ['center-x', 'x', .3], ['right', 'x', .6],
  ['top', 'y', 0], ['center-y', 'y', .4], ['bottom', 'y', .8],
]) {
  test(`current ratio: ${command} plans only ${axis}`, () => {
    const doc = fixture('ALIGN-01'); const before = structuredClone(doc);
    const result = plan(doc, command);
    assert.equal(result.enabled, true); assert.equal(result.changed, true);
    assert.deepEqual(result.targets, { square: target });
    assert.equal(result.basePatch, null);
    assert.deepEqual(result.overridePatches, { square: { set: { [axis]: target }, remove: [] } });
    assert.deepEqual(doc, before);
  });
}

test('current portrait uses its override size and leaves the base unplanned', () => {
  const doc = fixture('ALIGN-07'); const before = structuredClone(doc);
  const result = plan(doc, 'right');
  assert.deepEqual(result.targets, { portrait: .4 });
  assert.equal(result.basePatch, null);
  assert.deepEqual(result.overridePatches, { portrait: { set: { x: .4 }, remove: [] } });
  assert.deepEqual(doc, before);
});

test('all ratios use their own pre-change widths; base follows square', () => {
  const doc = fixture('ALIGN-08'); const before = structuredClone(doc);
  const result = plan(doc, 'center-x', false);
  assert.deepEqual(result.targets, { square: .3, portrait: .2, story: .3, wide: .3 });
  assert.deepEqual(result.basePatch, { x: .3 });
  assert.deepEqual(result.overridePatches, { portrait: { set: { x: .2 }, remove: [] } });
  assert.deepEqual(doc, before);
});

test('all-ratio vertical plan removes only redundant y and keeps other attributes untouched', () => {
  const doc = fixture('ALIGN-08');
  doc.overrides.square = { L1: { y: .9, x: .1, width: .8 } };
  doc.overrides.wide = { L1: { y: .22, fontSize: 48 } };
  const before = structuredClone(doc); const result = plan(doc, 'center-y', false);
  assert.deepEqual(result.targets, { square: .4, portrait: .35, story: .4, wide: .4 });
  assert.deepEqual(result.basePatch, { y: .4 });
  assert.deepEqual(result.overridePatches.square, { set: {}, remove: ['y'] });
  assert.deepEqual(result.overridePatches.wide, { set: {}, remove: ['y'] });
  assert.deepEqual(result.overridePatches.portrait, { set: { y: .35 }, remove: [] });
  assert.deepEqual(doc, before);
});

test('minimum .02 extent can reach .98 without a .95 clamp', () => {
  assert.equal(plan(fixture('ALIGN-03'), 'right').targets.square, .98);
  assert.equal(plan(fixture('ALIGN-06'), 'bottom').targets.square, .98);
});

test('full width/height has zero targets in either center or end', () => {
  const doc = fixture('ALIGN-01'); doc.layers[0].width = 1; doc.layers[0].height = 1;
  for (const command of ['center-x', 'right', 'center-y', 'bottom']) assert.equal(plan(doc, command).targets.square, 0);
});

test('current no-op keeps existing redundant overrides exactly and plans no writes', () => {
  const doc = fixture('ALIGN-01'); doc.overrides.square = { L1: { x: .3 } };
  const before = structuredClone(doc); const result = plan(doc, 'center-x');
  assert.equal(result.changed, false); assert.equal(result.reason, 'already-aligned');
  assert.equal(result.basePatch, null); assert.deepEqual(result.overridePatches, {});
  assert.deepEqual(doc, before);
});

test('all-ratio no-op never canonicalizes base or removes overrides', () => {
  const doc = fixture('ALIGN-01');
  for (const ratio of ['square', 'portrait', 'story', 'wide']) doc.overrides[ratio] = { L1: { x: .3 } };
  const before = structuredClone(doc); const result = plan(doc, 'center-x', false);
  assert.equal(result.changed, false); assert.equal(result.basePatch, null);
  assert.deepEqual(result.overridePatches, {}); assert.deepEqual(doc, before);
});

test('near equality within test tolerance is still an actual canonicalizing change', () => {
  const doc = fixture('ALIGN-01'); doc.layers[0].x = .3 + 1e-10;
  assert.equal(plan(doc, 'center-x').changed, true);
  assert.equal(plan(doc, 'center-x').overridePatches.square.set.x, .3);
});

test('empty or missing selection disables planning without mutation', () => {
  for (const doc of [fixture('ALIGN-10'), fixture('ALIGN-01')]) {
    const before = structuredClone(doc); const result = plan(doc, 'left', true, null);
    assert.equal(result.enabled, false); assert.equal(result.changed, false);
    assert.deepEqual(result.targets, {}); assert.deepEqual(result.overridePatches, {});
    assert.deepEqual(doc, before);
  }
  assert.equal(plan(fixture('ALIGN-01'), 'left', true, 'missing').enabled, false);
});

test('empty text and hidden layer remain valid targets without being shown', () => {
  const doc = fixture('ALIGN-01'); doc.layers[0].text = ''; doc.layers[0].visible = false;
  const before = structuredClone(doc);
  assert.equal(plan(doc, 'left').changed, true); assert.deepEqual(doc, before);
});

test('finite out-of-range extent uses existing model clamp policy without changing input', () => {
  const doc = fixture('ALIGN-01'); doc.layers[0].width = 2;
  const before = structuredClone(doc); assert.equal(plan(doc, 'right').targets.square, 0);
  assert.deepEqual(doc, before);
});

test('invalid command/options and non-finite geometry never produce a write plan', () => {
  assert.throws(() => plan(fixture('ALIGN-01'), 'unknown'), RangeError);
  assert.throws(() => plan(fixture('ALIGN-01'), 'left', 'yes'), TypeError);
  for (const value of [NaN, Infinity, '0.4']) {
    const doc = fixture('ALIGN-01'); doc.layers[0].width = value;
    assert.throws(() => plan(doc, 'right'), TypeError);
  }
});
