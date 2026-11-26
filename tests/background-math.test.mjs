import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePixels, normalizeMask } from '../src/background-worker.js';

const SIZE = 320, COUNT = SIZE * SIZE;

test('model input is detached CHW float data normalized by observed RGB maximum', () => {
  const rgba = new Uint8ClampedArray(COUNT * 4);
  rgba.set([128, 64, 32, 255], 0);
  rgba.set([255, 0, 0, 0], 4);
  const original = rgba.slice();
  const result = normalizePixels(rgba);
  assert.ok(result instanceof Float32Array);
  assert.equal(result.length, COUNT * 3);
  const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} != ${expected}`);
  near(result[0], (128 / 255 - .485) / .229);
  near(result[COUNT], (64 / 255 - .456) / .224);
  near(result[COUNT * 2], (32 / 255 - .406) / .225);
  near(result[1], (1 - .485) / .229);
  assert.deepEqual(rgba, original);
});

test('black input has finite channels and wrong input representations are rejected', () => {
  const black = new Uint8ClampedArray(COUNT * 4);
  const normalized = normalizePixels(black);
  assert.ok(normalized.every(Number.isFinite));
  assert.throws(() => normalizePixels(new Uint8Array(COUNT * 4)), /사진/);
  assert.throws(() => normalizePixels(new Uint8ClampedArray(4)), /사진/);
});

test('a nonuniform model mask spans byte alpha without mutating model output', () => {
  const data = new Float32Array(COUNT).fill(2);
  data[0] = -2; data[1] = 0; data[2] = 2;
  const original = data.slice();
  const result = normalizeMask({ dims: [1, 1, SIZE, SIZE], data });
  assert.ok(result instanceof Uint8ClampedArray);
  assert.equal(result.length, COUNT);
  assert.deepEqual(Array.from(result.slice(0, 3)), [0, 127, 255]);
  assert.deepEqual(data, original);
});

test('flat, nonfinite and incorrectly shaped model outputs cannot become successful cutouts', () => {
  const goodShape = [1, 1, SIZE, SIZE];
  assert.throws(() => normalizeMask({ dims: goodShape, data: new Float32Array(COUNT) }), /피사체/);
  for (const invalid of [NaN, Infinity, -Infinity]) {
    const data = new Float32Array(COUNT); data[1] = 1; data[0] = invalid;
    assert.throws(() => normalizeMask({ dims: goodShape, data }), /분석/);
  }
  assert.throws(() => normalizeMask({ dims: [1, 3, SIZE, SIZE], data: new Float32Array(COUNT) }), /분석/);
  assert.throws(() => normalizeMask({ dims: goodShape, data: new Float32Array(COUNT - 1) }), /분석/);
});
