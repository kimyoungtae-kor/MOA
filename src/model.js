export const RATIOS = Object.freeze({
  square: Object.freeze({ label: '정사각형', ratio: '1:1', width: 1080, height: 1080 }),
  portrait: Object.freeze({ label: '세로 피드', ratio: '4:5', width: 1080, height: 1350 }),
  story: Object.freeze({ label: '스토리', ratio: '9:16', width: 1080, height: 1920 }),
  wide: Object.freeze({ label: '썸네일', ratio: '16:9', width: 1920, height: 1080 }),
});

export const PRESETS = Object.freeze([
  { id: 'launch', name: '새로운 시즌', category: 'SNS · 홍보', description: '짙은 초록과 라임 컬러의 시즌 런칭' },
  { id: 'event', name: '주말의 초대', category: '행사', description: '선명한 블루로 전하는 행사와 이벤트' },
  { id: 'notice', name: '차분한 공지', category: '공지', description: '밝은 바탕과 오렌지 포인트의 안내' },
  { id: 'thumbnail', name: '한 줄의 임팩트', category: '썸네일', description: '검정 배경에 크게 담는 콘텐츠 제목' },
  { id: 'recruit', name: '함께하는 다음', category: '홍보', description: '보랏빛 그래픽으로 전하는 모집 소식' },
  { id: 'minimal', name: '간결한 이야기', category: 'SNS', description: '여백과 세리프 글자로 만드는 미니멀 카드' },
].map(Object.freeze));

export const MAX_BUNDLE_BYTES = 20 * 1024 * 1024;
const DEFAULT_RIGHTS = 'MOA 제공 도형 견본';
const ROLES = ['eyebrow', 'title', 'subtitle', 'footer', 'custom'];
const LAYER_KEYS = ['id', 'role', 'text', 'x', 'y', 'width', 'height', 'fontSize', 'font', 'fontWeight', 'lineHeight', 'color', 'align', 'autoFit', 'shadow', 'visible'];
const DANGEROUS = new Set(['__proto__', 'prototype', 'constructor']);
const has = (value, key) => Object.hasOwn(value, key);
const plain = value => value !== null && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const fail = message => { throw new Error(message); };
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function clone(value) { return JSON.parse(JSON.stringify(value)); }
export function createId(prefix = 'doc') {
  const suffix = globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}-${suffix}`;
}
export const uid = createId;

function keys(value, required, allowed, label) {
  if (!plain(value)) fail(`${label} 형식이 올바르지 않습니다.`);
  if (required.some(key => !has(value, key))) fail(`${label}의 필수 항목이 빠져 있습니다.`);
  if (Object.keys(value).some(key => DANGEROUS.has(key) || !allowed.includes(key))) fail(`${label}에 지원하지 않는 항목이 있습니다.`);
}
function text(value, max, label, nonempty = false) {
  if (typeof value !== 'string' || value.length > max || (nonempty && !value.trim())) fail(`${label}은 ${max.toLocaleString('ko-KR')}자 이내의${nonempty ? ' 비어 있지 않은' : ''} 문자열이어야 합니다.`);
  return value;
}
function number(value, min, max, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(`${label}은 유한한 숫자여야 합니다.`);
  return clamp(value, min, max);
}
function choice(value, values, label) {
  if (!values.includes(value)) fail(`${label} 값이 지원되지 않습니다.`);
  return value;
}
function boolean(value, label) {
  if (typeof value !== 'boolean') fail(`${label}은 참 또는 거짓이어야 합니다.`);
  return value;
}
function color(value, label) {
  if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) fail(`${label}은 #RRGGBB 형식이어야 합니다.`);
  return value.toUpperCase();
}
function id(value, label) {
  text(value, 120, label, true);
  if (DANGEROUS.has(value)) fail(`${label} 값이 올바르지 않습니다.`);
  return value;
}
function jsonBytes(value) {
  try { return new TextEncoder().encode(JSON.stringify(value)).length; }
  catch { fail('JSON에 순환 참조 등 지원하지 않는 값이 있습니다.'); }
}
function image(value, label) {
  if (value === null) return null;
  if (typeof value !== 'string' || value.length > MAX_BUNDLE_BYTES) fail(`${label} 크기 또는 형식이 올바르지 않습니다.`);
  const match = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]*={0,2})$/.exec(value);
  if (!match || !match[2] || match[2].length % 4 !== 0) fail(`${label}은 PNG 또는 JPEG 데이터만 사용할 수 있습니다.`);
  let bytes;
  try { bytes = atob(match[2].slice(0, 32)); } catch { fail(`${label}의 이미지 데이터가 손상되었습니다.`); }
  const png = bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes.charCodeAt(index) === byte);
  const jpeg = bytes.length >= 3 && bytes.charCodeAt(0) === 255 && bytes.charCodeAt(1) === 216 && bytes.charCodeAt(2) === 255;
  if (match[1] === 'png' ? !png : !jpeg) fail(`${label}의 실제 파일 형식이 PNG/JPEG 표기와 다릅니다.`);
  return value;
}

function cleanLayer(value, partial = false, base = null) {
  keys(value, partial ? [] : LAYER_KEYS, LAYER_KEYS, '문구 레이어');
  const result = {};
  for (const key of LAYER_KEYS) {
    if (!has(value, key)) continue;
    const v = value[key];
    if (key === 'id') result.id = id(v, '문구 ID');
    else if (key === 'role') result.role = choice(v, ROLES, '문구 역할');
    else if (key === 'text') result.text = text(v, 10000, '문구');
    else if (key === 'x' || key === 'y') result[key] = number(v, 0, 1, '문구 위치');
    else if (key === 'width' || key === 'height') result[key] = number(v, 0.02, 1, '문구 영역');
    else if (key === 'fontSize') result.fontSize = number(v, 24, 360, '글자 크기');
    else if (key === 'lineHeight') result.lineHeight = number(v, 0.8, 2.5, '줄 간격');
    else if (key === 'font') result.font = choice(v, ['sans', 'serif'], '글꼴');
    else if (key === 'fontWeight') result.fontWeight = choice(v, [400, 600, 800], '글자 굵기');
    else if (key === 'color') result.color = color(v, '문구 색상');
    else if (key === 'align') result.align = choice(v, ['left', 'center', 'right'], '문구 정렬');
    else result[key] = boolean(v, '문구 표시 옵션');
  }
  if (base && ((has(result, 'id') && result.id !== base.id) || (has(result, 'role') && result.role !== base.role))) fail('비율별 설정에서 문구 ID나 역할을 바꿀 수 없습니다.');
  return result;
}

export function validateDocument(value) {
  const required = ['version', 'id', 'name', 'ratio', 'presetId', 'background', 'brand', 'layers', 'overrides'];
  keys(value, required, [...required, 'assetRights'], '편집 문서');
  if (value.version !== 1) fail('지원하지 않는 편집 문서 버전입니다.');
  const ratio = choice(value.ratio, Object.keys(RATIOS), '화면 비율');
  const presetId = choice(value.presetId, [...PRESETS.map(p => p.id), 'blank'], '양식');
  const bg = value.background, brand = value.brand;
  const bgKeys = ['color', 'accent', 'style', 'image', 'fit', 'focalX', 'focalY', 'dim'];
  keys(bg, bgKeys, [...bgKeys, 'originalImage', 'transparent'], '배경');
  keys(brand, ['name', 'color', 'logo'], ['name', 'color', 'logo'], '브랜드');
  if (!Array.isArray(value.layers) || value.layers.length > 24) fail('문구 레이어는 0~24개여야 합니다.');
  const layers = value.layers.map(layer => cleanLayer(layer));
  if (new Set(layers.map(layer => layer.id)).size !== layers.length) fail('문구 ID가 중복되었습니다.');
  keys(value.overrides, [], Object.keys(RATIOS), '비율별 설정');
  const overrides = {};
  for (const [ratioId, mapping] of Object.entries(value.overrides)) {
    keys(mapping, [], layers.map(layer => layer.id), '비율별 문구 설정');
    overrides[ratioId] = {};
    for (const [layerId, override] of Object.entries(mapping)) overrides[ratioId][layerId] = cleanLayer(override, true, layers.find(layer => layer.id === layerId));
  }
  const result = { version: 1, id: id(value.id, '문서 ID'), name: text(value.name, 120, '문서 이름', true), ratio, presetId,
    background: { color: color(bg.color, '배경색'), accent: color(bg.accent, '강조색'),
      style: choice(bg.style, ['orbit', 'grid', 'minimal', 'plain'], '배경 양식'), image: image(bg.image, '배경 이미지'),
      fit: choice(bg.fit, ['cover', 'contain'], '이미지 배치'), focalX: number(bg.focalX, 0, 1, '이미지 가로 초점'),
      focalY: number(bg.focalY, 0, 1, '이미지 세로 초점'), dim: number(bg.dim, 0, .9, '이미지 어둡기') },
    brand: { name: text(brand.name, 120, '브랜드 이름'), color: color(brand.color, '브랜드 색상'), logo: image(brand.logo, '브랜드 로고') },
    layers, overrides, assetRights: has(value, 'assetRights') ? text(value.assetRights, 2000, '사용 권한 근거') : DEFAULT_RIGHTS };
  if (has(bg, 'transparent')) result.background.transparent = boolean(bg.transparent, '투명 배경');
  if (has(bg, 'originalImage')) {
    result.background.originalImage = image(bg.originalImage, '배경 제거 전 원본');
    if (result.background.originalImage && !result.background.image) fail('배경 제거 결과 없이 원본 정보만 저장할 수 없습니다.');
  }
  if (jsonBytes(result) > MAX_BUNDLE_BYTES) fail('편집 문서가 20MB 제한을 넘었습니다.');
  return result;
}

export function getLayer(doc, layerId, ratio = doc.ratio) {
  const layer = doc.layers.find(item => item.id === layerId);
  if (!layer) return null;
  return { ...layer, ...(doc.overrides?.[ratio]?.[layerId] || {}) };
}

export function validateBundle(value) {
  keys(value, ['format', 'version', 'templates'], ['format', 'version', 'templates'], '템플릿 JSON');
  if (value.format !== 'moa-studio' || value.version !== 1) fail('MOA 템플릿 JSON 형식 또는 버전이 올바르지 않습니다.');
  if (!Array.isArray(value.templates) || value.templates.length > 40) fail('템플릿은 최대 40개까지 가져올 수 있습니다.');
  if (jsonBytes(value) > MAX_BUNDLE_BYTES) fail('템플릿 JSON이 20MB 제한을 넘었습니다.');
  const templates = value.templates.map(template => {
    keys(template, ['id', 'name', 'updatedAt', 'document'], ['id', 'name', 'updatedAt', 'document'], '템플릿');
    const timestamp = template.updatedAt;
    if (!((typeof timestamp === 'string' && timestamp.length <= 80 && Number.isFinite(Date.parse(timestamp)))
      || (typeof timestamp === 'number' && Number.isFinite(timestamp) && timestamp >= 0 && timestamp <= 8640000000000000))) fail('템플릿 수정 시간이 올바르지 않습니다.');
    return { id: id(template.id, '템플릿 ID'), name: text(template.name, 120, '템플릿 이름', true),
      updatedAt: new Date(timestamp).toISOString(), document: validateDocument(template.document) };
  });
  if (new Set(templates.map(template => template.id)).size !== templates.length) fail('템플릿 ID가 중복되었습니다.');
  return templates;
}
export function makeBundle(templates) {
  return { format: 'moa-studio', version: 1, templates: validateBundle({ format: 'moa-studio', version: 1, templates }) };
}

const THEMES = {
  launch: { color: '#174C35', accent: '#D6FF73', ink: '#E1FF99', style: 'orbit', title: '새로운 계절,\n새로운 한 잔.', subtitle: '당신의 일상에 싱그러운 변화를 더해 보세요.', eyebrow: 'A FRESH START', footer: '시즌 소식 · 새로운 메뉴를 만나보세요' },
  event: { color: '#2148EB', accent: '#A6D6FF', ink: '#FFFFFF', style: 'orbit', title: '이번 주말,\n함께 만나요.', subtitle: '반가운 사람들과 나누는 특별한 시간.', eyebrow: 'WEEKEND SPECIAL', footer: '행사 일정과 장소를 입력해 주세요' },
  notice: { color: '#F8F5ED', accent: '#EF713A', ink: '#252B29', style: 'grid', title: '잠깐,\n안내드려요.', subtitle: '놓치지 말아야 할 소식을 간결하게 전하세요.', eyebrow: 'NOTICE & UPDATE', footer: '운영 시간과 변경 사항을 확인해 주세요' },
  thumbnail: { color: '#141819', accent: '#E6FF66', ink: '#F4F7F2', style: 'grid', title: '눈에 띄는\n한 줄의 차이', subtitle: '오늘의 이야기를 더 선명하게 전하세요.', eyebrow: 'MAKE IT STAND OUT', footer: '지금, 당신의 콘텐츠를 시작하세요' },
  recruit: { color: '#49319C', accent: '#D2B7FF', ink: '#FFFFFF', style: 'orbit', title: '우리의 다음을\n함께 만들어요.', subtitle: '가능성을 발견하고, 새로운 길을 함께 열어요.', eyebrow: 'WE ARE HIRING', footer: '모집 분야와 지원 방법을 입력해 주세요' },
  minimal: { color: '#F7F6F0', accent: '#B0BEAB', ink: '#253C32', style: 'minimal', title: '좋은 이야기는\n간결하게.', subtitle: '필요한 말만 남기고, 여유를 더합니다.', eyebrow: 'LESS, BUT BETTER', footer: '작은 소식에서 시작되는 새로운 이야기' },
};

export function createDocument(presetId = 'launch') {
  const preset = PRESETS.find(item => item.id === presetId) || PRESETS[0], theme = THEMES[preset.id];
  const layer = (role, content, layout) => ({ id: role, role, text: content, x: .075, y: .2,
    width: .85, height: .12, fontSize: 34, font: 'sans', fontWeight: 400, lineHeight: 1.24,
    color: theme.ink, align: 'left', autoFit: true, shadow: false, visible: true, ...layout });
  return validateDocument({ version: 1, id: createId(), name: preset.name, ratio: 'square', presetId: preset.id,
    background: { color: theme.color, accent: theme.accent, style: theme.style, image: null, fit: 'cover', focalX: .5, focalY: .5, dim: 0 },
    brand: { name: 'YOUR BRAND', color: theme.ink, logo: null }, assetRights: DEFAULT_RIGHTS,
    layers: [layer('eyebrow', theme.eyebrow, { y: .185, height: .06, fontSize: 25, fontWeight: 600 }),
      layer('title', theme.title, { y: .285, height: .365, fontSize: preset.id === 'recruit' ? 94 : 108, fontWeight: 800, font: preset.id === 'minimal' ? 'serif' : 'sans', lineHeight: 1.2 }),
      layer('subtitle', theme.subtitle, { y: .695, height: .11, fontSize: 32, lineHeight: 1.4 }),
      layer('footer', theme.footer, { y: .89, height: .06, fontSize: 24 })],
    overrides: { story: { title: { y: .25, height: .38 }, subtitle: { y: .68, height: .12 }, footer: { y: .91 } },
      wide: { eyebrow: { y: .16 }, title: { y: .265, height: .42, fontSize: 88 }, subtitle: { y: .74, height: .10, fontSize: 26 }, footer: { y: .90, fontSize: 24 } } } });
}

/** A photo-only workspace deliberately skips the saved brand and preset copy. */
export function createBlankDocument(source = null) {
  const blank = createDocument();
  blank.name = '사진 작업'; blank.presetId = 'blank';
  blank.layers = []; blank.overrides = {};
  blank.brand = { name: '', color: '#253C32', logo: null };
  Object.assign(blank.background, { color: '#FFFFFF', style: 'plain', transparent: true, fit: 'contain', dim: 0 });
  blank.assetRights = '';
  if (source) {
    const valid = validateDocument(source);
    blank.ratio = valid.ratio;
    if (valid.background.image) {
      blank.background.image = valid.background.image;
      if (valid.background.originalImage) blank.background.originalImage = valid.background.originalImage;
      blank.assetRights = valid.assetRights;
    }
  }
  return validateDocument(blank);
}

export function createTextLayer() {
  return { id: createId('text'), role: 'custom', text: '새 문구를 입력하세요', x: .075, y: .285,
    width: .85, height: .15, fontSize: 44, font: 'sans', fontWeight: 600, lineHeight: 1.24,
    color: '#253C32', align: 'left', autoFit: true, shadow: false, visible: true };
}

export function parseCSV(input) {
  if (typeof input !== 'string' || input.length > 2 * 1024 * 1024) fail('CSV는 2MB 이내의 텍스트여야 합니다.');
  const source = input.replace(/^\uFEFF/, ''), rows = [];
  let row = [], field = '', quoted = false, closedQuote = false;
  const addField = () => { row.push(field); field = ''; closedQuote = false; };
  const addRow = () => { addField(); if (row.some(value => value.trim())) rows.push(row); row = []; };
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === '"') { if (source[index + 1] === '"') { field += '"'; index += 1; } else { quoted = false; closedQuote = true; } }
      else field += char;
    } else if (char === '"') {
      if (field || closedQuote) fail('CSV의 따옴표 위치가 올바르지 않습니다.');
      quoted = true;
    } else if (char === ',') addField();
    else if (char === '\r' || char === '\n') { if (char === '\r' && source[index + 1] === '\n') index += 1; addRow(); }
    else {
      if (closedQuote && !/\s/.test(char)) fail('CSV의 닫는 따옴표 뒤에는 쉼표 또는 줄바꿈이 필요합니다.');
      if (!closedQuote) field += char;
    }
  }
  if (quoted) fail('CSV의 따옴표가 닫히지 않았습니다.');
  if (field || row.length || closedQuote) addRow();
  if (!rows.length) fail('CSV에 머리글과 문구를 입력해 주세요.');
  const headers = rows.shift().map(value => value.trim().toLowerCase());
  if (!headers.includes('title')) fail('CSV 첫 줄에는 title 열이 필요합니다.');
  if (new Set(headers).size !== headers.length) fail('CSV 열 이름이 중복되었습니다.');
  if (rows.length > 200) fail('CSV는 한 번에 200행까지 사용할 수 있습니다.');
  const fields = ['title', 'subtitle', 'eyebrow', 'footer', 'name'];
  return rows.map(values => {
    if (values.length > headers.length && values.slice(headers.length).some(value => value.trim())) fail('CSV의 열 개수가 머리글과 다릅니다. 쉼표가 있는 문구는 따옴표로 감싸 주세요.');
    return Object.fromEntries(fields.map(key => [key, text(values[headers.indexOf(key)] ?? '', key === 'name' ? 120 : 10000, `CSV ${key}`)]));
  });
}
