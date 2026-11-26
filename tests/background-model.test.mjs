import test from 'node:test';
import assert from 'node:assert/strict';
import { clone, createDocument, makeBundle, validateBundle, validateDocument } from '../src/model.js';

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jw1sAAAAASUVORK5CYII=';
const template = document => ({ id: 'qa-background-original', name: '원본 보존 검사', updatedAt: '2026-11-24T00:00:00Z', document });

test('legacy version-one documents and bundles without originalImage remain accepted', () => {
  const legacy = createDocument(); delete legacy.background.originalImage;
  const checked = validateDocument(legacy);
  assert.equal(checked.version, 1);
  assert.equal(checked.background.image, null);
  assert.equal(checked.background.originalImage ?? null, null);
  const restored = validateBundle(makeBundle([template(legacy)]));
  assert.equal(restored[0].document.version, 1);
});

test('a saved PNG source survives document and JSON validation without modifying its input', () => {
  const document = createDocument();
  document.background.image = png;
  document.background.originalImage = png;
  const before = clone(document), checked = validateDocument(document);
  assert.equal(checked.background.originalImage, png);
  checked.background.color = '#001122';
  assert.deepEqual(document, before);
  const imported = validateBundle(JSON.parse(JSON.stringify(makeBundle([template(document)]))));
  assert.equal(imported[0].document.background.originalImage, png);
  assert.equal(imported[0].document.background.image, png);
});

test('an invalid original image rejects the whole imported bundle before caller data changes', () => {
  for (const source of ['https://example.invalid/photo.png', 'data:image/svg+xml;base64,PHN2Zz4=', 42]) {
    const document = createDocument(); document.background.originalImage = source;
    const raw = { format: 'moa-studio', version: 1, templates: [template(createDocument()), { ...template(document), id: 'qa-last-invalid' }] };
    const before = clone(raw);
    assert.throws(() => validateBundle(raw), Error);
    assert.deepEqual(raw, before);
  }
});
