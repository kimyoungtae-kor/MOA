import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RATIOS, PRESETS, clone, createBlankDocument, createDocument, createTextLayer,
  getLayer, makeBundle, validateBundle, validateDocument,
} from '../src/model.js';

// Model checks use PNG/JPEG signatures; image decoding belongs to browser QA.
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jw1sAAAAASUVORK5CYII=';
const jpeg = `data:image/jpeg;base64,${Buffer.from([255, 216, 255, 224, 0, 2, 255, 217]).toString('base64')}`;
const template = (id, document) => ({ id, name: `사진 검사 ${id}`, updatedAt: '2026-11-26T00:00:00.000Z', document });

test('photo-only creation starts with no text, brand, decoration or implicit photo rights', () => {
  const blank = createBlankDocument();
  assert.equal(blank.presetId, 'blank');
  assert.deepEqual(blank.layers, []);
  assert.deepEqual(blank.overrides, {});
  assert.equal(blank.brand.name, '');
  assert.equal(blank.brand.logo, null);
  assert.equal(blank.background.style, 'plain');
  assert.equal(blank.background.transparent, true);
  assert.equal(blank.background.image, null);
  assert.equal(blank.background.fit, 'contain');
  assert.equal(blank.background.dim, 0);
  assert.equal(blank.assetRights, '');
  assert.deepEqual(validateDocument(blank), blank);
});

test('conversion preserves the selected photo, original, rights and every supported ratio only in a detached document', () => {
  for (const ratio of Object.keys(RATIOS)) {
    const source = createDocument('event');
    Object.assign(source.background, { image: png, originalImage: jpeg, dim: .4, style: 'orbit' });
    Object.assign(source.brand, { name: '이전 브랜드', logo: png });
    source.ratio = ratio;
    source.assetRights = '직접 촬영한 시험 이미지 · 원본과 결과의 사용 근거';
    const before = clone(source), blank = createBlankDocument(source);
    assert.notEqual(blank.id, source.id);
    assert.equal(blank.ratio, ratio);
    assert.equal(blank.background.image, png);
    assert.equal(blank.background.originalImage, jpeg);
    assert.equal(blank.assetRights, source.assetRights);
    assert.equal(blank.brand.name, '');
    assert.equal(blank.brand.logo, null);
    assert.deepEqual(blank.layers, []);
    assert.deepEqual(blank.overrides, {});
    for (const key of ['background', 'brand', 'layers', 'overrides']) assert.notEqual(blank[key], source[key]);
    blank.background.image = null;
    blank.brand.name = '새 문서에서만 변경';
    blank.layers.push(createTextLayer());
    blank.overrides.story = {};
    assert.deepEqual(source, before);
  }
});

test('a photo without an original image or supplied rights does not invent either value', () => {
  const source = createDocument(); source.background.image = jpeg; source.assetRights = '';
  const blank = createBlankDocument(source);
  assert.equal(blank.background.image, jpeg);
  assert.equal(Object.hasOwn(blank.background, 'originalImage'), false);
  assert.equal(blank.assetRights, '');
  assert.notEqual(createBlankDocument(source).id, blank.id);
});

test('brand-only source rights and logo are not copied into a photo-only workspace', () => {
  const source = createDocument(); source.ratio = 'wide'; source.brand.logo = png;
  source.brand.name = '로고만 있는 브랜드'; source.assetRights = '브랜드 로고에만 허가된 사용 근거';
  const before = clone(source), blank = createBlankDocument(source);
  assert.equal(blank.ratio, 'wide');
  assert.equal(blank.background.image, null);
  assert.equal(Object.hasOwn(blank.background, 'originalImage'), false);
  assert.equal(blank.brand.name, '');
  assert.equal(blank.brand.logo, null);
  assert.equal(blank.assetRights, '');
  assert.deepEqual(source, before);
});

test('zero-layer photo templates survive JSON export/import with transparent output and original photo intact', () => {
  const source = createDocument(); Object.assign(source.background, { image: png, originalImage: jpeg });
  source.assetRights = '시험 사진 출처';
  const originals = [template('empty', createBlankDocument()), template('photo', createBlankDocument(source))];
  const before = clone(originals), json = JSON.stringify(makeBundle(originals));
  const restored = validateBundle(JSON.parse(json));
  assert.deepEqual(restored, originals);
  assert.deepEqual(restored.map(item => item.document.layers.length), [0, 0]);
  assert.equal(restored[1].document.background.transparent, true);
  assert.equal(restored[1].document.background.originalImage, jpeg);
  restored[1].document.assetRights = '복원한 문서만 변경';
  assert.deepEqual(originals, before);
});

test('existing version-one presets without new optional fields remain valid alongside a blank template', () => {
  const legacy = PRESETS.map((preset, index) => {
    const doc = createDocument(preset.id);
    delete doc.background.transparent; delete doc.background.originalImage;
    const before = clone(doc), checked = validateDocument(doc);
    assert.deepEqual(checked, before);
    assert.equal(checked.layers.length, 4);
    assert.equal(checked.brand.name, 'YOUR BRAND');
    assert.equal(Object.hasOwn(checked.background, 'transparent'), false);
    assert.deepEqual(doc, before);
    return template(`legacy-${index}`, doc);
  });
  const mixed = [...legacy, template('new-blank', createBlankDocument())];
  assert.deepEqual(validateBundle(JSON.parse(JSON.stringify(makeBundle(mixed)))), mixed);
});

test('transparent accepts real booleans and rejects misleading values before accepting a blank document', () => {
  for (const value of [true, false]) {
    const doc = createBlankDocument(); doc.background.transparent = value;
    assert.equal(validateDocument(doc).background.transparent, value);
  }
  for (const value of ['true', 'false', 0, 1, null, {}, [], undefined]) {
    const doc = createBlankDocument(); doc.background.transparent = value;
    assert.throws(() => validateDocument(doc), Error);
    assert.equal(doc.background.transparent, value);
  }
});

test('unknown preset and background style values still reject photo-only documents without mutation', () => {
  for (const value of ['', 'photo', '../blank', null, true]) {
    const doc = createBlankDocument(); doc.presetId = value; const before = clone(doc);
    assert.throws(() => validateDocument(doc), Error);
    assert.deepEqual(doc, before);
  }
  for (const value of ['', 'transparent', 'remote-style', null, true]) {
    const doc = createBlankDocument(); doc.background.style = value; const before = clone(doc);
    assert.throws(() => validateDocument(doc), Error);
    assert.deepEqual(doc, before);
  }
});

test('a new text layer can be added to an empty photo workspace and edited through ratio overrides', () => {
  const doc = createBlankDocument(), first = createTextLayer(), second = createTextLayer();
  assert.notEqual(first.id, second.id);
  assert.equal(first.role, 'custom');
  doc.layers.push(first, second);
  doc.overrides.story = { [first.id]: { text: '스토리에서만 표시하는 문구', x: .2 } };
  const checked = validateDocument(doc), before = clone(checked);
  assert.equal(getLayer(checked, first.id, 'story').text, '스토리에서만 표시하는 문구');
  assert.equal(getLayer(checked, first.id, 'square').text, first.text);
  getLayer(checked, first.id, 'story').text = '반환값만 수정';
  assert.deepEqual(checked, before);
});

test('the 24-layer ceiling applies equally to photo-only documents and rejects the twenty-fifth', () => {
  const doc = createBlankDocument(); doc.layers = Array.from({ length: 24 }, createTextLayer);
  assert.equal(validateDocument(doc).layers.length, 24);
  doc.layers.push(createTextLayer()); const before = clone(doc);
  assert.throws(() => validateDocument(doc), Error);
  assert.deepEqual(doc, before);
});

test('zero layers do not permit orphan overrides, and deleting the last text must remove its overrides', () => {
  const empty = createBlankDocument(); empty.overrides.story = { title: { x: .1 } };
  assert.throws(() => validateDocument(empty), Error);
  const doc = createBlankDocument(), layer = createTextLayer(); doc.layers.push(layer);
  doc.overrides.story = { [layer.id]: { x: .1 } };
  assert.equal(validateDocument(doc).layers.length, 1);
  doc.layers = []; const before = clone(doc);
  assert.throws(() => validateDocument(doc), Error);
  assert.deepEqual(doc, before);
  doc.overrides = {};
  assert.deepEqual(validateDocument(doc).layers, []);
});

test('invalid source photo data is rejected before conversion can mutate or conceal it', () => {
  const source = createDocument(); source.background.image = 'https://example.invalid/photo.jpg';
  const before = clone(source);
  assert.throws(() => createBlankDocument(source), Error);
  assert.deepEqual(source, before);
});
