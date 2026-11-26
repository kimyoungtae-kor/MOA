import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RATIOS, PRESETS, MAX_BUNDLE_BYTES, clone, createDocument,
  validateDocument, validateBundle, makeBundle, getLayer, parseCSV,
} from '../src/model.js';

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jw1sAAAAASUVORK5CYII=';
const template = (id = 'qa-template', document = createDocument()) => ({
  id, name: `검사 ${id}`, updatedAt: '2026-11-24T00:00:00.000Z', document,
});
const bundle = templates => ({ format: 'moa-studio', version: 1, templates });

test('each preset starts as an independent valid editable document', () => {
  const docs = PRESETS.map(preset => createDocument(preset.id));
  assert.equal(docs.length, 6);
  assert.equal(new Set(docs.map(doc => doc.id)).size, docs.length);
  for (const doc of docs) {
    assert.deepEqual(validateDocument(doc), doc);
    assert.ok(doc.layers.some(layer => layer.role === 'title'));
    assert.ok(doc.layers.some(layer => layer.role === 'subtitle'));
  }
  docs[0].layers[0].text = '다른 문서에는 반영되면 안 됨';
  assert.notEqual(createDocument(PRESETS[0].id).layers[0].text, docs[0].layers[0].text);
});

test('required output ratios retain the declared pixel geometry', () => {
  for (const [key, width, height] of [['square', 1080, 1080], ['portrait', 1080, 1350], ['story', 1080, 1920]]) {
    assert.equal(RATIOS[key].width, width);
    assert.equal(RATIOS[key].height, height);
    assert.equal(validateDocument({ ...createDocument(), ratio: key }).ratio, key);
  }
});

test('clone and validation return detached documents without modifying their input', () => {
  const input = createDocument(), before = clone(input);
  const copied = clone(input), validated = validateDocument(input);
  copied.layers[0].text = 'clone 수정';
  validated.background.color = '#010203';
  validated.overrides.story.title.y = .6;
  assert.deepEqual(input, before);
});

test('finite out-of-range geometry is clamped in the result only', () => {
  const input = createDocument();
  Object.assign(input.layers[0], { x: -2, y: 3, width: 5, height: .001, fontSize: 999, lineHeight: .1 });
  const before = clone(input), clean = validateDocument(input).layers[0];
  assert.deepEqual({ x: clean.x, y: clean.y, width: clean.width, height: clean.height, fontSize: clean.fontSize, lineHeight: clean.lineHeight },
    { x: 0, y: 1, width: 1, height: .02, fontSize: 360, lineHeight: .8 });
  assert.deepEqual(input, before);
});

test('missing document/background/layer fields and non-finite numbers are rejected', () => {
  for (const key of ['version', 'id', 'name', 'ratio', 'background', 'brand', 'layers', 'overrides']) {
    const input = createDocument(); delete input[key];
    assert.throws(() => validateDocument(input), Error, key);
  }
  for (const key of ['color', 'image', 'fit']) {
    const input = createDocument(); delete input.background[key];
    assert.throws(() => validateDocument(input), Error, key);
  }
  for (const value of [NaN, Infinity, -Infinity, '0.5', null]) {
    const input = createDocument(); input.layers[0].x = value;
    assert.throws(() => validateDocument(input), Error);
  }
  const input = createDocument(); delete input.layers[0].text;
  assert.throws(() => validateDocument(input), Error);
});

test('unknown ratios, colors and enum values cannot enter a document', () => {
  for (const change of [
    doc => { doc.ratio = 'unknown'; },
    doc => { doc.background.color = 'red'; },
    doc => { doc.background.fit = 'stretch'; },
    doc => { doc.layers[0].align = 'justify'; },
    doc => { doc.layers[0].font = 'remote-font'; },
    doc => { doc.layers[0].visible = 'true'; },
  ]) { const doc = createDocument(); change(doc); assert.throws(() => validateDocument(doc), Error); }
});

test('empty text and exactly 10000 characters survive validation; overflow is rejected', () => {
  const doc = createDocument(); doc.layers[0].text = '';
  assert.equal(validateDocument(doc).layers[0].text, '');
  doc.layers[0].text = '한'.repeat(10000);
  assert.equal(validateDocument(doc).layers[0].text, doc.layers[0].text);
  doc.layers[0].text += '글';
  assert.throws(() => validateDocument(doc), Error);
});

test('duplicate layer identifiers and more than 24 layers are rejected', () => {
  const duplicate = createDocument(); duplicate.layers[1].id = duplicate.layers[0].id;
  assert.throws(() => validateDocument(duplicate), Error);
  const doc = createDocument();
  doc.overrides = {};
  doc.layers = Array.from({ length: 24 }, (_, i) => ({ ...doc.layers[0], id: `qa-layer-${i}` }));
  assert.equal(validateDocument(doc).layers.length, 24);
  doc.layers.push({ ...doc.layers[0], id: 'qa-layer-overflow' });
  assert.throws(() => validateDocument(doc), Error);
});

test('ratio overrides merge without mutating the base or changing identity', () => {
  const doc = createDocument(), before = clone(doc);
  const layer = getLayer(doc, 'title', 'story');
  assert.equal(layer.y, doc.overrides.story.title.y);
  assert.equal(layer.text, doc.layers.find(item => item.id === 'title').text);
  layer.text = '반환값만 수정';
  assert.deepEqual(doc, before);
  assert.equal(getLayer(doc, 'does-not-exist'), null);
  doc.overrides.story.title.id = 'different-id';
  assert.throws(() => validateDocument(doc), Error);
});

test('orphan override targets are rejected before a document is accepted', () => {
  const doc = createDocument(); doc.overrides.story.unknown = { x: .1 };
  assert.throws(() => validateDocument(doc), Error);
});

test('image references accept a PNG signature and reject remote/SVG/spoofed data', () => {
  const valid = createDocument(); valid.background.image = png; valid.brand.logo = png;
  assert.equal(validateDocument(valid).background.image, png);
  for (const image of ['https://example.com/qa.png', 'data:image/svg+xml;base64,PHN2Zy8+', 'data:image/png;base64,PHN2Zy8+', 'data:image/png;base64,%%%']) {
    const input = createDocument(); input.background.image = image;
    assert.throws(() => validateDocument(input), Error);
  }
  // Model validation checks representation/signatures. Actual image decoding is a browser test.
});

test('normal three-template JSON roundtrip preserves all documents and stable IDs', () => {
  const originals = ['one', 'two', 'three'].map((id, i) => template(`qa-${id}`, createDocument(PRESETS[i].id)));
  const before = clone(originals), json = JSON.stringify(makeBundle(originals));
  assert.deepEqual(validateBundle(JSON.parse(json)), originals);
  assert.deepEqual(originals, before);
  const exported = makeBundle(originals); exported.templates[0].document.layers[0].text = 'export 수정';
  assert.deepEqual(originals, before);
});

test('a missing required field in the last imported template rejects the entire bundle without mutation', () => {
  const input = bundle([template('qa-first'), template('qa-last')]);
  delete input.templates[1].document.layers;
  const before = clone(input);
  assert.throws(() => validateBundle(input), Error);
  assert.deepEqual(input, before);
});

test('bundle format/version, duplicate IDs and timestamps are validated', () => {
  for (const mutate of [
    value => { value.format = 'other'; },
    value => { value.version = 99; },
    value => { value.templates[1].id = value.templates[0].id; },
    value => { value.templates[0].updatedAt = 'not-a-date'; },
    value => { delete value.templates[0].document; },
  ]) {
    const input = bundle([template('qa-one'), template('qa-two')]); mutate(input);
    assert.throws(() => validateBundle(input), Error);
  }
});

test('schema-valid epoch timestamps normalize to sortable ISO strings', () => {
  const input = bundle([template('qa-epoch-one'), template('qa-epoch-two')]);
  input.templates[0].updatedAt = 1700000000000;
  input.templates[1].updatedAt = 1700000000100;
  const original = clone(input), result = validateBundle(input);
  assert.equal(result[0].updatedAt, new Date(1700000000000).toISOString());
  assert.equal(result[1].updatedAt, new Date(1700000000100).toISOString());
  assert.ok(result[1].updatedAt.localeCompare(result[0].updatedAt) > 0);
  assert.deepEqual(input, original);
});

test('forty templates are accepted and a forty-first is rejected', () => {
  const input = bundle(Array.from({ length: 40 }, (_, i) => template(`qa-${i}`)));
  assert.equal(validateBundle(input).length, 40);
  input.templates.push(template('qa-overflow'));
  assert.throws(() => validateBundle(input), Error);
});

test('the bundle byte limit is checked before accepting large embedded payloads', () => {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  // Synthetic header-only payload intentionally exercises the outer byte guard, not image decoding.
  const image = `data:image/png;base64,${Buffer.concat([signature, Buffer.alloc(8 * 1024 * 1024)]).toString('base64')}`;
  const first = createDocument(); first.background.image = image;
  const second = createDocument(); second.background.image = image;
  const input = bundle([template('qa-big-one', first), template('qa-big-two', second)]);
  assert.ok(Buffer.byteLength(JSON.stringify(input)) > MAX_BUNDLE_BYTES);
  assert.throws(() => validateBundle(input), Error);
  assert.equal(input.templates.length, 2);
});

test('prototype-bearing or dangerous JSON properties are rejected without polluting global objects', () => {
  const input = createDocument(); Object.setPrototypeOf(input, { inherited: true });
  assert.throws(() => validateDocument(input), Error);
  const malicious = JSON.parse(JSON.stringify(createDocument()).replace('"version":1', '"version":1,"__proto__":{"polluted":true}'));
  assert.throws(() => validateDocument(malicious), Error);
  assert.equal({}.polluted, undefined);
});

test('CSV preserves quoted commas, line breaks, escaped quotes and empty optional cells', () => {
  const rows = parseCSV('\uFEFFtitle,subtitle,name\r\n"메뉴, 새 소식","두 줄\n설명","QA \"\"제목\"\""\r\n두 번째,,\r\n');
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], { title: '메뉴, 새 소식', subtitle: '두 줄\n설명', eyebrow: '', footer: '', name: 'QA "제목"' });
  assert.deepEqual(rows[1], { title: '두 번째', subtitle: '', eyebrow: '', footer: '', name: '' });
});

test('CSV rejects missing/duplicate headings, malformed quoting and excessive rows', () => {
  for (const input of ['name\n제목없음', 'title,title\n중복,열', 'title\n"닫히지 않음', 'title\n"닫힘"문자', 'title\n첫째,추가열', `title\n${'한'.repeat(10001)}`]) {
    assert.throws(() => parseCSV(input), Error);
  }
  assert.throws(() => parseCSV(`title\n${Array.from({ length: 201 }, (_, i) => `제목${i}`).join('\n')}`), Error);
  assert.throws(() => parseCSV('x'.repeat(2 * 1024 * 1024 + 1)), Error);
});
