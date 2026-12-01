import { RATIOS, PRESETS, createDocument, createBlankDocument, createTextLayer, clone, validateDocument, validateBundle, makeBundle, parseCSV, getLayer } from './src/model.js';
import { renderDocument } from './src/renderer.js';
import { zipFiles } from './src/zip.js';
import { readRecord, writeRecord } from './src/storage.js';
import { createBackgroundController, backgroundSupport } from './src/background.js';
import { planLayerAlignment } from './src/alignment.js';

const $ = (id) => document.getElementById(id);
const uid = () => globalThis.crypto?.randomUUID?.() || `moa-${Date.now()}-${Math.random().toString(36).slice(2)}`;
let doc = createDocument();
const initialSelection = (value) => value.layers.find((layer) => layer.role === 'title')?.id || value.layers[0]?.id || null;
let selected = initialSelection(doc);
let templates = [];
let activeTemplateId = null;
let library = 'presets';
let category = 'all';
let multi = false;
let bounds = [];
let history = [];
let future = [];
let batch = [];
let drag = null;
let renderVersion = 0;
let frame;
let saveTimer;
let toastTimer;
let lastEdit = { key: '', time: 0 };
let saveQueue = Promise.resolve();
let templateQueue = Promise.resolve();
let savedBrand = null;
const DEFAULT_RIGHTS = 'MOA 제공 도형 견본';
const AI_MARKER = 'moa:bg:last-attempt:v1';
let aiMarkedJob = null;
let pageClosing = false;
let aiCapabilityError = null;
const imageLoadTickets = { background: 0, logo: 0 };
const backgroundAI = createBackgroundController({ onState: renderBackgroundState });

function writeAIMarker(value) {
  try { localStorage.setItem(AI_MARKER, JSON.stringify(value)); } catch { /* Storage status is independent of AI inference status. */ }
}
function renderBackgroundState(state = backgroundAI.snapshot()) {
  const hasImage = Boolean(doc.background.image);
  const hasOriginal = Boolean(doc.background.originalImage);
  const names = { idle: hasImage ? '사진이 선택됐습니다' : '사진을 선택해 주세요', 'runtime-loading': 'AI 작업 준비 중', downloading: '모델 다운로드 중', verifying: '모델 파일 확인 중', initializing: '이 기기에서 모델 준비 중', inferencing: '피사체 분석 중', compositing: '결과 적용 중', ready: '배경 제거 완료', error: '작업을 완료하지 못했습니다', cancelled: '작업을 중단했습니다', unsupported: '이 브라우저에서 실행할 수 없습니다' };
  $('bg-status-title').textContent = names[state.phase] || 'AI 상태 확인 중';
  $('bg-status-detail').textContent = state.phase === 'idle' ? hasImage ? hasOriginal ? '배경 제거 결과가 있습니다. 원본 복구 또는 투명 PNG 저장이 가능합니다.' : '버튼을 누르면 이 기기에서 모델을 준비합니다. 처음에는 모델 파일을 내려받습니다.' : '사진을 불러온 뒤 사용할 수 있습니다.' : state.detail;
  if (state.phase === 'downloading' && state.loaded !== null) $('bg-status-detail').textContent += ` ${(state.loaded / 1048576).toFixed(1)}${state.total ? ` / ${(state.total / 1048576).toFixed(1)}` : ''} MB`;
  if (state.busy && document.hidden) $('bg-status-detail').textContent += ' 다른 탭이나 절전 상태에서는 작업이 지연될 수 있습니다.';
  $('bg-tool').dataset.phase = state.phase;
  $('bg-remove-btn').disabled = state.busy || !hasImage || Boolean(aiCapabilityError);
  $('bg-remove-btn').textContent = hasOriginal ? '배경 다시 지우기' : '배경 지우기';
  $('bg-cancel-btn').hidden = !state.busy;
  $('bg-result-actions').hidden = !hasOriginal;
  $('bg-restore-btn').disabled = state.busy || !hasOriginal;
  $('bg-download-btn').disabled = state.busy || !hasOriginal;
  const progress = $('bg-progress'); progress.hidden = !state.busy;
  if (state.progress === null) progress.removeAttribute('value'); else progress.value = state.progress;
  progress.setAttribute('aria-label', state.phase === 'downloading' ? 'AI 모델 다운로드 진행' : 'AI 작업 진행 중');
  if (state.busy && state.jobId !== aiMarkedJob) {
    aiMarkedJob = state.jobId; $('bg-notice').hidden = true;
    writeAIMarker({ state: 'running', jobId: state.jobId, startedAt: Date.now() });
  } else if (!state.busy && state.jobId && state.jobId === aiMarkedJob) {
    writeAIMarker({ state: pageClosing ? 'interrupted' : state.phase, jobId: state.jobId, endedAt: Date.now() });
  }
}
function invalidateBackground() {
  backgroundAI.reset();
  if (aiCapabilityError) backgroundAI.unsupported(aiCapabilityError);
}
async function flushWorkspace(snapshot = clone(doc), signal, shouldCommit) {
  clearTimeout(saveTimer); setStatus('저장 중…');
  const operation = saveQueue.catch(() => {}).then(() => writeRecord('workspace', validateDocument(snapshot), { signal, shouldCommit }));
  saveQueue = operation;
  try { await operation; if (JSON.stringify(snapshot) === JSON.stringify(doc)) setStatus('이 브라우저에 저장됨'); }
  catch (error) { setStatus('저장 실패 · JSON 백업 필요', true); throw error; }
}
async function removeBackground() {
  if (!doc.background.image || backgroundAI.snapshot().busy) return;
  if (aiCapabilityError) { backgroundAI.unsupported(aiCapabilityError); return; }
  const documentId = doc.id; const displayImage = doc.background.image;
  const sourceImage = doc.background.originalImage || displayImage;
  let appliedImage = null;
  const isCurrent = () => doc.id === documentId && (doc.background.image === displayImage || (appliedImage !== null && doc.background.image === appliedImage));
  const outcome = await backgroundAI.run({
    isCurrent,
    prepare: async () => {
      await flushWorkspace();
      const image = await decodeImage(sourceImage); const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d', { willReadFrequently: true }); context.drawImage(image, 0, 0);
      return { width: canvas.width, height: canvas.height, pixels: context.getImageData(0, 0, canvas.width, canvas.height).data.buffer };
    },
    apply: async (result, stillCurrent, signal) => {
      if (!stillCurrent()) return;
      const canvas = document.createElement('canvas'); canvas.width = result.width; canvas.height = result.height;
      const context = canvas.getContext('2d'); context.putImageData(new ImageData(new Uint8ClampedArray(result.pixels), result.width, result.height), 0, 0);
      const cutout = canvas.toDataURL('image/png');
      const candidate = clone(doc); candidate.background.image = cutout; candidate.background.originalImage = sourceImage;
      await flushWorkspace(validateDocument(candidate), signal, stillCurrent);
      const committedAt = Date.now();
      if (!stillCurrent()) { await flushWorkspace(); return; }
      appliedImage = cutout;
      change(() => { doc.background.image = cutout; doc.background.originalImage = sourceImage; }, '', true);
      return { committedAt, message: '배경 제거와 저장이 완료됐습니다. 사진 원본으로 복구하거나 투명 PNG를 저장할 수 있습니다.' };
    },
  });
  if (outcome.status === 'ready') say('배경을 제거했습니다. 투명 PNG로 저장할 수 있어요.');
}
function restoreBackgroundPhoto() {
  const original = doc.background.originalImage; if (!original) return;
  invalidateBackground();
  change(() => { doc.background.image = original; delete doc.background.originalImage; }, '', true);
  say('배경 제거 전 사진으로 복구했습니다.');
}
function downloadCutout() {
  if (!doc.background.originalImage || !doc.background.image?.startsWith('data:image/png;base64,')) return;
  const binary = atob(doc.background.image.split(',')[1]);
  download(Uint8Array.from(binary, (value) => value.charCodeAt(0)), `${safeName(doc.name)}-배경제거.png`, 'image/png');
}
function recoverAIStatus() {
  try {
    const marker = JSON.parse(localStorage.getItem(AI_MARKER) || 'null');
    if (marker && ['running', 'interrupted'].includes(marker.state)) {
      $('bg-notice').textContent = '이전 배경 제거가 완료되지 않았습니다. 브라우저를 닫았거나 작업이 중단됐을 수 있습니다. 저장된 사진에서 다시 실행해 주세요.';
      $('bg-notice').hidden = false;
    }
  } catch { /* A corrupt marker never changes the document or marks a job complete. */ }
}

function node(tag, text, cls) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (cls) element.className = cls;
  return element;
}
function button(text, action, cls = 'button subtle') {
  const element = node('button', text, cls); element.type = 'button'; element.addEventListener('click', action); return element;
}
function say(message, error = false) {
  const toast = $('toast'); toast.textContent = message; toast.dataset.kind = error ? 'error' : 'success'; toast.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { toast.hidden = true; }, error ? 9000 : 4200);
}
function setStatus(text, error = false) { $('save-status').textContent = text; $('save-status').dataset.error = String(error); }
function handle(error) { say(error.message || '작업 중 문제가 생겼습니다. 다시 시도해 주세요.', true); }
function enqueueSave() {
  clearTimeout(saveTimer); setStatus('저장 중…');
  saveTimer = setTimeout(() => {
    const snapshot = clone(doc);
    saveQueue = saveQueue.catch(() => {}).then(() => writeRecord('workspace', validateDocument(snapshot))).then(() => {
      if (JSON.stringify(snapshot) === JSON.stringify(doc)) setStatus('이 브라우저에 저장됨');
    }).catch((error) => { setStatus('저장 실패 · JSON 백업 필요', true); handle(error); });
  }, 450);
}
function remember(key = '') {
  const now = Date.now();
  if (!key || lastEdit.key !== key || now - lastEdit.time > 700) {
    history.push(clone(doc)); if (history.length > 40) history.shift();
  }
  future = []; lastEdit = { key, time: now };
}
function change(fn, key = '', sync = false) {
  remember(key); fn(doc); enqueueSave(); queueRender();
  if (sync) syncControls(); else syncHistory();
}
function selectLayer(id) { if (!doc.layers.some((layer) => layer.id === id)) return; selected = id; syncControls(); updateSelection(); }
function currentLayer() { return getLayer(doc, selected, doc.ratio); }
function layerChange(patch, key) {
  if (!currentLayer()) return;
  change(() => {
    const layer = doc.layers.find((item) => item.id === selected);
    const spatial = ['x', 'y', 'width', 'height', 'fontSize', 'align'];
    for (const [field, value] of Object.entries(patch)) {
      if ($('ratio-only').checked && spatial.includes(field)) {
        doc.overrides[doc.ratio] ||= {}; doc.overrides[doc.ratio][selected] ||= {}; doc.overrides[doc.ratio][selected][field] = value;
      } else {
        layer[field] = value;
        for (const override of Object.values(doc.overrides)) if (override[selected]) delete override[selected][field];
      }
    }
  }, key);
  if (Object.hasOwn(patch, 'text')) {
    const role = doc.layers.find((item) => item.id === selected)?.role;
    const input = document.querySelector(`[data-form-role="${role}"]`);
    if (input) input.value = patch.text;
  }
}
function applyAlignment(command) {
  const plan = planLayerAlignment(doc, { layerId: selected, command, ratioOnly: $('ratio-only').checked });
  if (!plan.enabled) { $('alignment-status').textContent = '문구를 선택해 주세요.'; return; }
  if (!plan.changed) { $('alignment-status').textContent = '이미 해당 위치에 있습니다.'; return; }
  // One direct history entry per alignment, regardless of how quickly buttons are pressed.
  history.push(clone(doc)); if (history.length > 40) history.shift(); future = []; lastEdit = { key: '', time: 0 };
  if (plan.basePatch) Object.assign(doc.layers.find(layer => layer.id === selected), plan.basePatch);
  for (const [ratio, patch] of Object.entries(plan.overridePatches)) {
    doc.overrides[ratio] ||= {}; doc.overrides[ratio][selected] ||= {};
    const target = doc.overrides[ratio][selected];
    for (const field of patch.remove) delete target[field];
    Object.assign(target, patch.set);
    if (!Object.keys(target).length) delete doc.overrides[ratio][selected];
    if (!Object.keys(doc.overrides[ratio]).length) delete doc.overrides[ratio];
  }
  enqueueSave(); queueRender(); syncControls();
  $('alignment-status').textContent = $('ratio-only').checked
    ? `${RATIOS[doc.ratio].label} 비율에서 문구박스를 정렬했습니다.`
    : '모든 비율에서 문구박스를 정렬했습니다.';
}
function replaceDocument(next, message, templateId = null) {
  drag = null;
  const valid = validateDocument(next); invalidateBackground(); ++imageLoadTickets.background; ++imageLoadTickets.logo; remember(); doc = valid; activeTemplateId = templateId;
  selected = initialSelection(doc);
  batch = []; renderBatch(); syncControls(); queueRender(); enqueueSave(); if (message) say(message);
}
function syncHistory() { $('undo-btn').disabled = !history.length; $('redo-btn').disabled = !future.length; }
function restore(direction) {
  const from = direction === 'undo' ? history : future;
  const to = direction === 'undo' ? future : history;
  if (!from.length) return; drag = null; invalidateBackground(); ++imageLoadTickets.background; ++imageLoadTickets.logo; to.push(clone(doc)); doc = from.pop();
  if (!doc.layers.some((layer) => layer.id === selected)) selected = initialSelection(doc);
  lastEdit = { key: '', time: 0 }; syncControls(); queueRender(); enqueueSave();
}
function syncControls() {
  const chosen = currentLayer();
  const layer = chosen || { ...createTextLayer(), text: '' };
  $('project-name').value = doc.name;
  $('bg-color').value = doc.background.color; $('bg-fit').value = doc.background.fit;
  $('bg-surface').value = doc.background.transparent ? 'transparent' : doc.background.style === 'plain' ? 'solid' : 'design';
  $('bg-surface').querySelector('[value="design"]').disabled = doc.presetId === 'blank';
  $('bg-color').disabled = Boolean(doc.background.transparent);
  $('keep-photo-option').hidden = !doc.background.image;
  $('bg-dim').value = Math.round(doc.background.dim * 100);
  $('focal-x').value = Math.round(doc.background.focalX * 100); $('focal-y').value = Math.round(doc.background.focalY * 100);
  $('image-remove').disabled = !doc.background.image;
  $('asset-rights').value = doc.assetRights || '';
  $('rights-note').textContent = doc.background.image || doc.brand.logo ? '사용할 사진·로고의 출처·사용 허가를 기록해 두세요.' : '기본 배경은 이 도구에서 그린 도형 견본입니다.';
  $('brand-name').value = doc.brand.name; $('brand-color').value = doc.brand.color;
  $('brand-clear').disabled = !doc.brand.name && !doc.brand.logo;
  $('text-value').value = layer.text; $('text-font').value = layer.font; $('text-size').value = layer.fontSize;
  $('text-color').value = layer.color; $('text-x').value = (layer.x * 100).toString(); $('text-y').value = (layer.y * 100).toString();
  $('text-width').value = Math.round(layer.width * 100); $('text-align').value = layer.align;
  $('text-line-height').value = layer.lineHeight; $('text-fit').checked = layer.autoFit; $('text-shadow').checked = layer.shadow;
  document.querySelectorAll('[data-form-role]').forEach((input) => {
    const source = doc.layers.find((item) => item.role === input.dataset.formRole);
    input.disabled = !source; input.value = source?.text || '';
  });
  for (const id of ['text-value', 'text-font', 'text-size', 'text-color', 'text-x', 'text-y', 'text-width', 'text-align', 'text-line-height', 'text-fit', 'text-shadow', 'ratio-only', 'duplicate-layer', 'delete-layer', 'align-left', 'align-center-x', 'align-right', 'align-top', 'align-center-y', 'align-bottom']) $(id).disabled = !chosen;
  $('alignment-status').textContent = chosen ? chosen.visible === false ? '숨김 문구의 위치를 변경합니다.' : '' : '문구를 선택해 주세요.';
  $('alignment-scope').textContent = $('ratio-only').checked ? `적용: 현재 ${RATIOS[doc.ratio].label} 비율` : '적용: 모든 비율';
  const selectedIndex = doc.layers.findIndex((item) => item.id === selected);
  $('layer-down').disabled = selectedIndex <= 0;
  $('layer-up').disabled = selectedIndex < 0 || selectedIndex === doc.layers.length - 1;
  $('clear-copy').disabled = !doc.layers.length && !doc.brand.name && !doc.brand.logo;
  $('text-empty').hidden = Boolean(doc.layers.length);
  $('editor-hint').textContent = doc.layers.length ? '문구를 클릭해 선택하고, 끌어서 위치를 바꿔보세요.' : '문구 없이 사진만 저장하거나, 추가 버튼으로 문구를 넣을 수 있습니다.';
  $('layer-list').replaceChildren(...doc.layers.map((item, index) => {
    const b = button(item.text.trim().split('\n')[0].slice(0, 24) || '빈 문구', () => selectLayer(item.id), 'layer-item');
    b.dataset.layer = item.id; b.setAttribute('aria-pressed', String(item.id === selected));
    b.prepend(node('span', 'T', 'layer-type')); return b;
  }));
  document.querySelectorAll('[data-ratio]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.ratio === doc.ratio)));
  $('template-name').value = activeTemplateId ? templates.find((t) => t.id === activeTemplateId)?.name || doc.name : doc.name;
  syncHistory();
  renderBackgroundState();
}
function queueRender() { cancelAnimationFrame(frame); frame = requestAnimationFrame(paint); }
async function paint() {
  const version = ++renderVersion; const snapshot = clone(doc); const canvas = document.createElement('canvas');
  try {
    const result = await renderDocument(canvas, snapshot);
    if (version !== renderVersion) return;
    const stage = $('stage-canvas'); stage.width = canvas.width; stage.height = canvas.height; stage.getContext('2d').drawImage(canvas, 0, 0);
    stage.dataset.transparent = String(Boolean(snapshot.background.transparent));
    bounds = result.bounds; const ratio = RATIOS[doc.ratio];
    $('stage-wrap').style.aspectRatio = `${ratio.width}/${ratio.height}`;
    $('stage-wrap').dataset.ratio = doc.ratio;
    $('canvas-size').textContent = `${ratio.ratio} · ${ratio.width.toLocaleString()} × ${ratio.height.toLocaleString()} px`;
    const warnings = [...result.warnings];
    if ((snapshot.background.image || snapshot.brand.logo) && (!snapshot.assetRights?.trim() || snapshot.assetRights === DEFAULT_RIGHTS)) warnings.push('사진·로고의 출처·사용 허가를 기록해 주세요.');
    $('canvas-warnings').textContent = warnings.length ? [...new Set(warnings)].join(' · ') : '문구와 이미지가 출력 영역 안에 있습니다.';
    $('canvas-warnings').dataset.warning = String(warnings.length > 0);
    updateSelection();
    if (multi) await paintMulti(version, snapshot);
  } catch (error) { if (version === renderVersion) { $('canvas-warnings').textContent = error.message; say(error.message, true); } }
}
async function paintMulti(version, snapshot) {
  const cards = [];
  for (const ratioId of ['square', 'portrait', 'story', 'wide']) {
    const figure = node('figure', undefined, 'ratio-card'); const canvas = document.createElement('canvas');
    await renderDocument(canvas, snapshot, { ratio: ratioId });
    canvas.dataset.transparent = String(Boolean(snapshot.background.transparent));
    canvas.setAttribute('aria-label', `${RATIOS[ratioId].ratio} 미리보기`);
    const caption = node('figcaption'); caption.append(node('strong', RATIOS[ratioId].label), node('span', RATIOS[ratioId].ratio));
    const edit = button('이 비율 편집', () => { setRatio(ratioId); toggleMulti(false); }, 'ratio-edit');
    figure.append(canvas, caption, edit); cards.push(figure);
  }
  if (version === renderVersion && multi) $('multi-grid').replaceChildren(...cards);
}
function updateSelection() {
  const b = bounds.find((item) => item.id === selected); const box = $('selection-box');
  box.hidden = !b || multi; if (!b || multi) return;
  const ratio = RATIOS[doc.ratio];
  box.style.left = `${b.x / ratio.width * 100}%`; box.style.top = `${b.y / ratio.height * 100}%`;
  box.style.width = `${b.width / ratio.width * 100}%`; box.style.height = `${b.height / ratio.height * 100}%`;
}
function setRatio(ratio) { if (!RATIOS[ratio] || ratio === doc.ratio) return; change(() => { doc.ratio = ratio; }, '', true); }
function toggleMulti(next = !multi) {
  multi = next; $('multi-toggle').setAttribute('aria-pressed', String(multi));
  $('stage-wrap').hidden = multi; $('multi-grid').hidden = !multi; updateSelection(); queueRender();
}
function setLibrary(next) {
  library = next;
  for (const id of ['presets', 'saved', 'brand', 'batch']) $('library-' + id).hidden = id !== next;
  document.querySelectorAll('[data-library]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.library === next)));
  if (next === 'saved') renderSaved();
}
async function renderPresets() {
  const query = $('preset-search').value.trim().toLowerCase(); const list = $('preset-list'); list.replaceChildren();
  for (const preset of PRESETS.filter((p) => (category === 'all' || p.category === category || (category === '홍보' && !['공지', '썸네일'].includes(p.category))) && `${p.name} ${p.description}`.toLowerCase().includes(query))) {
    const b = button('', () => {
      const next = createDocument(preset.id);
      if (savedBrand) {
        next.brand = clone(savedBrand.brand); next.background.accent = savedBrand.brand.color;
        if (next.brand.logo) next.assetRights = savedBrand.assetRights;
      }
      const keepPhoto = $('keep-photo').checked && doc.background.image;
      if (keepPhoto) {
        for (const field of ['image', 'originalImage', 'fit', 'focalX', 'focalY', 'dim']) {
          if (Object.hasOwn(doc.background, field)) next.background[field] = doc.background[field];
        }
        next.ratio = doc.ratio;
        next.assetRights = [...new Set([doc.assetRights, next.brand.logo ? next.assetRights : ''].filter(Boolean))].join('\n').slice(0, 2000);
      }
      replaceDocument(next, keepPhoto ? `현재 사진을 유지하고 ${preset.name} 디자인을 적용했습니다.` : `${preset.name} 디자인을 열었습니다. 실행 취소로 돌아갈 수 있어요.`);
    }, 'preset-card');
    b.dataset.preset = preset.id; const thumb = document.createElement('canvas'); thumb.className = 'preset-thumb'; thumb.setAttribute('aria-hidden', 'true');
    const caption = node('span', undefined, 'preset-caption'); caption.append(node('strong', preset.name), node('small', preset.description));
    b.append(thumb, caption); list.append(b);
    renderDocument(thumb, createDocument(preset.id), { scale: 0.22 }).catch(handle);
  }
  if (!list.children.length) list.append(node('p', '검색 결과가 없습니다.', 'empty-state'));
}
function renderSaved() {
  const list = $('saved-list'); list.replaceChildren();
  if (!templates.length) { list.append(node('p', '지금 디자인을 저장하면 여기에 모입니다.', 'empty-state')); return; }
  for (const item of [...templates].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
    const card = node('article', undefined, 'saved-card');
    card.append(node('h3', item.name), node('p', `${RATIOS[item.document.ratio].ratio} · ${new Date(item.updatedAt).toLocaleDateString('ko-KR')}`));
    const actions = node('div', undefined, 'saved-actions');
    for (const [action, label] of [['load', '열기'], ['update', '현재 작업으로 수정'], ['delete', '삭제']]) {
      const b = button(label, () => templateAction(action, item.id)); b.dataset.action = action; b.dataset.id = item.id; actions.append(b);
    }
    card.append(actions); list.append(card);
  }
}
async function saveTemplate() {
  try {
    const name = ((library === 'saved' ? $('template-name').value.trim() : doc.name) || doc.name || '새 디자인').slice(0, 100);
    const item = { id: uid(), name, updatedAt: new Date().toISOString(), document: validateDocument(clone(doc)) };
    await mutateTemplates((current) => {
      if (current.length >= 40) throw new Error('템플릿은 40개까지 저장할 수 있습니다. JSON으로 백업 후 정리해 주세요.');
      return [...current, item];
    }); activeTemplateId = item.id;
    renderSaved(); setLibrary('saved'); say(`‘${name}’ 템플릿을 저장했습니다.`);
  } catch (error) { handle(error); }
}
function mutateTemplates(makeNext) {
  const operation = templateQueue.catch(() => {}).then(async () => {
    const next = makeNext(templates);
    await writeRecord('templates', next); templates = next;
  });
  templateQueue = operation; return operation;
}
async function templateAction(action, id) {
  const item = templates.find((t) => t.id === id); if (!item) return;
  if (action === 'load') { replaceDocument(clone(item.document), `‘${item.name}’ 템플릿을 불러왔습니다.`, id); return; }
  try {
    if (action === 'update') {
      const updated = { ...item, name: ($('template-name').value.trim() || doc.name).slice(0, 100), updatedAt: new Date().toISOString(), document: validateDocument(clone(doc)) };
      await mutateTemplates((current) => current.map((t) => t.id === id ? updated : t));
    } else await mutateTemplates((current) => current.filter((t) => t.id !== id));
    renderSaved();
    if (action === 'delete' && activeTemplateId === id) activeTemplateId = null;
    say(action === 'delete' ? '템플릿을 삭제했습니다. 현재 편집 내용은 유지됩니다.' : '템플릿을 현재 작업으로 수정했습니다.');
  } catch (error) { handle(error); }
}
function download(data, filename, type) {
  const blob = data instanceof Blob ? data : new Blob([data], { type }); const url = URL.createObjectURL(blob);
  const a = node('a'); a.href = url; a.download = filename; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000);
}
const safeName = (value) => (value || 'moa-design').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').slice(0, 70);
async function exportJSON() {
  const list = templates.length ? templates : [{ id: uid(), name: doc.name, updatedAt: new Date().toISOString(), document: clone(doc) }];
  download(JSON.stringify(makeBundle(list), null, 2), 'moa-templates.json', 'application/json'); say('이미지를 포함한 템플릿 JSON을 내려받았습니다.');
}
async function importJSON(file) {
  if (!file) return;
  try {
    if (file.size > 20 * 1024 * 1024) throw new Error('JSON 파일은 20MB 이하만 가져올 수 있습니다. 기존 템플릿은 유지됩니다.');
    let value; try { value = JSON.parse(await file.text()); } catch { throw new Error('JSON 문법을 확인해 주세요. 기존 템플릿은 유지됩니다.'); }
    const incoming = validateBundle(value);
    // Validate and decode every image before the single storage transaction.
    for (const item of incoming) {
      for (const source of [item.document.background.image, item.document.background.originalImage, item.document.brand.logo].filter(Boolean)) await decodeImage(source);
    }
    await mutateTemplates((current) => {
      const existing = new Map(current.map((t) => [t.id, t])); for (const item of incoming) existing.set(item.id, item);
      const next = [...existing.values()]; if (next.length > 40) throw new Error('가져온 결과가 템플릿 40개를 넘습니다. 기존 자료는 유지됩니다.');
      return next;
    }); renderSaved(); setLibrary('saved');
    say(`${incoming.length}개 템플릿을 가져왔습니다. 같은 ID는 갱신하고 나머지는 유지했습니다.`);
  } catch (error) { handle(error); } finally { $('import-json').value = ''; }
}
async function decodeImage(source) {
  const image = new Image(); image.src = source;
  try { await image.decode(); } catch { throw new Error('이미지를 읽을 수 없습니다. 기존 작업은 유지됩니다.'); }
  if (!image.naturalWidth || image.naturalWidth * image.naturalHeight > 24_000_000) throw new Error('이미지는 2,400만 화소 이하만 사용할 수 있습니다.');
  return image;
}
async function readImage(file) {
  if (!file) return null;
  if (file.size > 12 * 1024 * 1024) throw new Error('이미지는 12MB 이하의 PNG·JPEG만 사용할 수 있습니다. 기존 작업은 유지됩니다.');
  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const png = [137, 80, 78, 71, 13, 10, 26, 10].every((n, i) => head[i] === n);
  const jpeg = head[0] === 255 && head[1] === 216 && head[2] === 255;
  if (!png && !jpeg) throw new Error('PNG 또는 JPEG 이미지 파일만 지원합니다. 기존 작업은 유지됩니다.');
  const source = await new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = () => reject(new Error('파일을 읽을 수 없습니다.')); r.readAsDataURL(file); });
  const image = await decodeImage(source); const factor = Math.min(1, 2048 / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement('canvas'); canvas.width = Math.max(1, Math.round(image.naturalWidth * factor)); canvas.height = Math.max(1, Math.round(image.naturalHeight * factor));
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL(png ? 'image/png' : 'image/jpeg', 0.92);
}
async function uploadImage(file, logo = false) {
  if (!file) return;
  const key = logo ? 'logo' : 'background'; const ticket = ++imageLoadTickets[key];
  try {
    const data = await readImage(file);
    if (ticket !== imageLoadTickets[key]) return;
    const candidate = clone(doc);
    if (logo) candidate.brand.logo = data;
    else { candidate.background.image = data; candidate.background.dim = candidate.background.transparent || candidate.presetId === 'blank' ? 0 : 0.28; delete candidate.background.originalImage; }
    if (!candidate.assetRights?.trim() || candidate.assetRights === DEFAULT_RIGHTS) candidate.assetRights = '';
    const valid = validateDocument(candidate);
    if (!logo) invalidateBackground();
    change(() => { doc = valid; }, '', true);
    say(logo ? '로고를 추가했습니다. 출처·사용 허가를 기록하고 브랜드로 저장해 보세요.' : '이미지를 불러왔습니다. 위치와 어두운 정도를 조절해 보세요.');
  } catch (error) { handle(error); } finally { $(logo ? 'brand-logo' : 'image-file').value = ''; }
}
async function saveBrand() {
  try {
    const brand = { ...clone(doc.brand), name: $('brand-name').value.slice(0, 80), color: $('brand-color').value };
    const record = { brand, assetRights: doc.assetRights || '' };
    await writeRecord('brand', record); savedBrand = record;
    // The live inputs already changed the document. A late save must not
    // restore an old brand after clearing it or opening another workspace.
    $('brand-note').textContent = '이 브라우저에 저장했습니다. 새 디자인을 열 때 적용됩니다.'; say('내 브랜드를 저장했습니다.');
  } catch (error) { handle(error); }
}
async function imageBlob(snapshot, ratio, format) {
  const canvas = document.createElement('canvas'); await renderDocument(canvas, snapshot, { ratio });
  if (format === 'jpeg' && snapshot.background.transparent) {
    const ctx = canvas.getContext('2d'); ctx.save(); ctx.globalCompositeOperation = 'destination-over';
    ctx.fillStyle = '#FFFFFF'; ctx.fillRect(0, 0, canvas.width, canvas.height); ctx.restore();
  }
  return new Promise((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('이미지를 만들지 못했습니다.')), format === 'jpeg' ? 'image/jpeg' : 'image/png', 0.94));
}
async function exportImages(bundled) {
  const current = $('download-current'); const all = $('download-bundle'); current.disabled = all.disabled = true;
  const format = $('export-format').value; const extension = format === 'jpeg' ? 'jpg' : 'png';
  const snapshot = clone(doc); $('export-result').textContent = '이미지를 준비하고 있습니다…';
  try {
    const ratios = bundled ? [...document.querySelectorAll('input[name="export-ratio"]:checked')].map((el) => el.value) : [snapshot.ratio];
    if (!ratios.length) throw new Error('다운로드할 비율을 한 개 이상 선택해 주세요.');
    if (!bundled) download(await imageBlob(snapshot, ratios[0], format), `${safeName(snapshot.name)}-${RATIOS[ratios[0]].ratio.replace(':', 'x')}.${extension}`);
    else {
      const files = []; for (const ratio of ratios) files.push({ name: `${safeName(snapshot.name)}-${RATIOS[ratio].ratio.replace(':', 'x')}.${extension}`, data: new Uint8Array(await (await imageBlob(snapshot, ratio, format)).arrayBuffer()) });
      download(zipFiles(files), `${safeName(snapshot.name)}-이미지.zip`, 'application/zip');
    }
    $('export-result').textContent = `${ratios.length}개 이미지 다운로드를 시작했습니다.`; say('다운로드를 시작했습니다.');
  } catch (error) { $('export-result').textContent = error.message; handle(error); }
  finally { current.disabled = all.disabled = false; }
}
function planBatch() {
  try {
    if (!doc.layers.some((layer) => layer.role === 'title')) throw new Error('일괄 제작에 사용할 제목 문구가 없습니다. 문구를 추가하거나 템플릿을 먼저 선택해 주세요.');
    const rows = parseCSV($('batch-csv').value); if (!rows.length) throw new Error('표의 내용을 입력해 주세요.');
    if (rows.length > 30) throw new Error('한 번에 30개까지 만들 수 있습니다.');
    const snapshots = rows.map((row, i) => {
      const snapshot = clone(doc); snapshot.id = uid(); snapshot.name = row.name || row.title || `일괄 디자인 ${i + 1}`;
      for (const role of ['title', 'subtitle', 'eyebrow', 'footer']) {
        const layer = snapshot.layers.find((l) => l.role === role); if (layer && row[role] !== undefined) layer.text = row[role];
      }
      return validateDocument(snapshot);
    });
    batch = snapshots; renderBatch(); say(`${batch.length}개 디자인을 준비했습니다. 썸네일을 눌러 편집할 수 있어요.`);
  } catch (error) { handle(error); }
}
function renderBatch() {
  const list = $('batch-list'); list.replaceChildren(); $('batch-export').disabled = !batch.length;
  batch.forEach((snapshot, index) => {
    const item = button('', () => replaceDocument(snapshot, '선택한 일괄 디자인을 편집합니다.'), 'batch-card');
    const canvas = document.createElement('canvas'); item.append(canvas, node('span', `${index + 1}. ${snapshot.name}`)); list.append(item);
    renderDocument(canvas, snapshot, { scale: 0.15 }).catch(handle);
  });
}
async function exportBatch() {
  if (!batch.length) return; $('batch-export').disabled = true;
  try {
    const files = []; const snapshotBatch = batch.map(clone); const ratio = doc.ratio;
    for (let i = 0; i < snapshotBatch.length; i++) files.push({ name: `${String(i + 1).padStart(2, '0')}-${safeName(snapshotBatch[i].name)}.png`, data: new Uint8Array(await (await imageBlob(snapshotBatch[i], ratio, 'png')).arrayBuffer()) });
    download(zipFiles(files), 'moa-일괄제작.zip', 'application/zip'); say(`${files.length}개 이미지를 묶었습니다.`);
  } catch (error) { handle(error); } finally { $('batch-export').disabled = !batch.length; }
}
function addLayer(duplicate = false) {
  if (doc.layers.length >= 24) return say('문구는 24개까지 추가할 수 있습니다.', true);
  if (duplicate && !currentLayer()) return;
  change(() => {
    const source = currentLayer() ? clone(currentLayer()) : { ...createTextLayer(), color: doc.brand.color };
    source.id = uid(); source.role = !duplicate && !doc.layers.some((layer) => layer.role === 'title') ? 'title' : 'custom'; source.y = Math.min(0.9, source.y + 0.06);
    if (!duplicate) { source.text = '새 문구를 입력하세요'; source.fontSize = 44; source.height = 0.15; }
    doc.layers.push(source); selected = source.id;
  }, '', true);
}
function bind() {
  try { $('ratio-only').checked = sessionStorage.getItem('moa:ratio-only') === 'true'; } catch { /* The default remains OFF when session storage is unavailable. */ }
  $('blank-start').addEventListener('click', () => replaceDocument(createBlankDocument(doc), '문구·브랜드·배경 장식 없이 사진 작업을 시작합니다. 실행 취소로 돌아갈 수 있어요.'));
  $('clear-copy').addEventListener('click', () => {
    drag = null; ++imageLoadTickets.logo;
    change(() => { doc.layers = []; doc.overrides = {}; doc.brand.name = ''; doc.brand.logo = null; selected = null; }, '', true);
    say('모든 문구와 브랜드 이름·로고를 지웠습니다. 사진과 배경은 유지됩니다.');
  });
  $('project-name').addEventListener('input', (e) => change(() => { doc.name = e.target.value.trim() ? e.target.value.slice(0, 100) : '제목 없는 디자인'; }, 'name'));
  $('project-name').addEventListener('blur', () => { $('project-name').value = doc.name; });
  $('undo-btn').addEventListener('click', () => restore('undo')); $('redo-btn').addEventListener('click', () => restore('redo'));
  document.querySelectorAll('[data-library]').forEach((b) => b.addEventListener('click', () => setLibrary(b.dataset.library)));
  document.querySelectorAll('[data-category]').forEach((b) => b.addEventListener('click', () => {
    category = b.dataset.category; document.querySelectorAll('[data-category]').forEach((item) => item.setAttribute('aria-pressed', String(item === b))); renderPresets();
  }));
  document.querySelectorAll('[data-ratio]').forEach((b) => b.addEventListener('click', () => setRatio(b.dataset.ratio)));
  $('preset-search').addEventListener('input', renderPresets); $('multi-toggle').addEventListener('click', () => toggleMulti());
  document.querySelectorAll('[data-form-role]').forEach((input) => input.addEventListener('input', () => {
    const source = doc.layers.find((item) => item.role === input.dataset.formRole); if (!source) return;
    change(() => { source.text = input.value.slice(0, 10000); }, `form-${source.role}`);
    if (source.id === selected) $('text-value').value = source.text;
  }));
  $('save-template-btn').addEventListener('click', saveTemplate); $('export-json').addEventListener('click', () => exportJSON().catch(handle));
  $('import-json').addEventListener('change', (e) => importJSON(e.target.files[0]));
  $('image-file').addEventListener('change', (e) => uploadImage(e.target.files[0])); $('brand-logo').addEventListener('change', (e) => uploadImage(e.target.files[0], true));
  $('image-drop').addEventListener('dragover', (e) => { e.preventDefault(); $('image-drop').classList.add('drag-over'); });
  $('image-drop').addEventListener('dragleave', () => $('image-drop').classList.remove('drag-over'));
  $('image-drop').addEventListener('drop', (e) => { e.preventDefault(); $('image-drop').classList.remove('drag-over'); uploadImage(e.dataTransfer.files[0]); });
  $('image-remove').addEventListener('click', () => change(() => {
    invalidateBackground(); ++imageLoadTickets.background;
    doc.background.image = null;
    delete doc.background.originalImage;
    if (!doc.brand.logo && !doc.assetRights?.trim()) doc.assetRights = DEFAULT_RIGHTS;
  }, '', true));
  for (const [id, field, conversion] of [['bg-color', 'color', String], ['bg-fit', 'fit', String], ['bg-dim', 'dim', (v) => Number(v) / 100], ['focal-x', 'focalX', (v) => Number(v) / 100], ['focal-y', 'focalY', (v) => Number(v) / 100]]) {
    $(id).addEventListener('input', (e) => change(() => { doc.background[field] = conversion(e.target.value); }, id));
  }
  $('bg-surface').addEventListener('change', (e) => change(() => {
    doc.background.transparent = e.target.value === 'transparent';
    doc.background.style = e.target.value === 'design' ? createDocument(doc.presetId).background.style : 'plain';
  }, '', true));
  $('asset-rights').addEventListener('input', (e) => change(() => { doc.assetRights = e.target.value.slice(0, 1000); }, 'rights'));
  $('brand-name').addEventListener('input', (e) => change(() => { doc.brand.name = e.target.value.slice(0, 80); }, 'brand-name'));
  $('brand-color').addEventListener('input', (e) => change(() => { doc.brand.color = e.target.value; doc.background.accent = e.target.value; }, 'brand-color'));
  $('brand-save').addEventListener('click', saveBrand);
  $('brand-clear').addEventListener('click', () => {
    ++imageLoadTickets.logo;
    change(() => { doc.brand.name = ''; doc.brand.logo = null; }, '', true);
    say('현재 작업의 브랜드 이름과 로고를 지웠습니다.');
  });
  $('bg-remove-btn').addEventListener('click', () => removeBackground().catch(handle));
  $('bg-cancel-btn').addEventListener('click', () => backgroundAI.cancel());
  $('bg-restore-btn').addEventListener('click', restoreBackgroundPhoto);
  $('bg-download-btn').addEventListener('click', downloadCutout);
  document.addEventListener('visibilitychange', () => { backgroundAI.checkTimeout(); renderBackgroundState(); });
  window.addEventListener('focus', () => { backgroundAI.checkTimeout(); renderBackgroundState(); });
  window.addEventListener('pagehide', () => { pageClosing = true; backgroundAI.cancel(); });
  window.addEventListener('pageshow', () => { pageClosing = false; recoverAIStatus(); });
  $('text-value').addEventListener('input', (e) => {
    const text = e.target.value;
    if (text.length > 10000) { e.target.value = currentLayer().text; return say('문구는 10,000자까지 입력할 수 있습니다. 기존 문구는 유지됩니다.', true); }
    layerChange({ text }, 'text');
  });
  for (const [id, field, min, max, scale] of [['text-size', 'fontSize', 24, 240, 1], ['text-x', 'x', 0, 100, 0.01], ['text-y', 'y', 0, 100, 0.01], ['text-width', 'width', 2, 100, 0.01], ['text-line-height', 'lineHeight', 0.8, 2, 1]]) {
    $(id).addEventListener('input', (e) => { if (e.target.value === '') return; const value = Number(e.target.value); if (!Number.isFinite(value)) return; layerChange({ [field]: Math.min(max, Math.max(min, value)) * scale }, id); });
  }
  $('ratio-only').addEventListener('change', () => {
    try { sessionStorage.setItem('moa:ratio-only', String($('ratio-only').checked)); } catch { /* Scope selection still works for this page. */ }
    syncControls();
  });
  for (const [id, command] of [['align-left', 'left'], ['align-center-x', 'center-x'], ['align-right', 'right'], ['align-top', 'top'], ['align-center-y', 'center-y'], ['align-bottom', 'bottom']]) {
    $(id).addEventListener('click', () => applyAlignment(command));
  }
  for (const [id, field] of [['text-color', 'color'], ['text-font', 'font'], ['text-align', 'align']]) $(id).addEventListener('input', (e) => layerChange({ [field]: e.target.value }, id));
  for (const [id, field] of [['text-fit', 'autoFit'], ['text-shadow', 'shadow']]) $(id).addEventListener('change', (e) => layerChange({ [field]: e.target.checked }, id));
  $('add-text').addEventListener('click', () => addLayer()); $('duplicate-layer').addEventListener('click', () => addLayer(true));
  $('delete-layer').addEventListener('click', () => { if (!currentLayer()) return; drag = null; change(() => { doc.layers = doc.layers.filter((l) => l.id !== selected); for (const value of Object.values(doc.overrides)) delete value[selected]; selected = initialSelection(doc); }, '', true); });
  for (const [id, delta] of [['layer-up', 1], ['layer-down', -1]]) $(id).addEventListener('click', () => {
    const index = doc.layers.findIndex((l) => l.id === selected); const next = index + delta; if (index < 0 || next < 0 || next >= doc.layers.length) return;
    change(() => { [doc.layers[index], doc.layers[next]] = [doc.layers[next], doc.layers[index]]; }, '', true);
  });
  $('export-btn').addEventListener('click', () => {
    $('export-result').textContent = ''; $('export-summary').textContent = `${doc.name} · 현재 ${RATIOS[doc.ratio].ratio} · 실제 출력 크기로 저장`;
    $('export-dialog').showModal();
  });
  $('export-close').addEventListener('click', () => $('export-dialog').close());
  $('download-current').addEventListener('click', () => exportImages(false)); $('download-bundle').addEventListener('click', () => exportImages(true));
  $('batch-preview').addEventListener('click', planBatch); $('batch-export').addEventListener('click', exportBatch);
  const canvas = $('stage-canvas');
  canvas.addEventListener('pointerdown', (e) => {
    if (multi) return; const rect = canvas.getBoundingClientRect(); const ratio = RATIOS[doc.ratio];
    const x = (e.clientX - rect.left) / rect.width * ratio.width; const y = (e.clientY - rect.top) / rect.height * ratio.height;
    const hit = [...bounds].reverse().find((b) => x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height);
    if (!hit) return; selectLayer(hit.id); const layer = currentLayer(); if (!layer) return; drag = { id: e.pointerId, layerId: layer.id, x: e.clientX, y: e.clientY, startX: layer.x, startY: layer.y, width: rect.width, height: rect.height, moved: false };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag || drag.id !== e.pointerId) return;
    const layer = doc.layers.find((l) => l.id === drag.layerId);
    if (!layer || selected !== drag.layerId) { drag = null; return; }
    if (!drag.moved) { remember(); drag.moved = true; }
    const patch = { x: Math.min(1, Math.max(0, drag.startX + (e.clientX - drag.x) / drag.width)), y: Math.min(1, Math.max(0, drag.startY + (e.clientY - drag.y) / drag.height)) };
    if ($('ratio-only').checked) { doc.overrides[doc.ratio] ||= {}; doc.overrides[doc.ratio][selected] = { ...doc.overrides[doc.ratio][selected], ...patch }; }
    else { Object.assign(layer, patch); for (const o of Object.values(doc.overrides)) if (o[selected]) { delete o[selected].x; delete o[selected].y; } }
    $('text-x').value = Math.round(patch.x * 100); $('text-y').value = Math.round(patch.y * 100); queueRender();
  });
  const endDrag = () => { if (drag?.moved) { enqueueSave(); syncHistory(); } drag = null; };
  canvas.addEventListener('pointerup', endDrag); canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('keydown', (e) => {
    const directions = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (!directions[e.key] || !currentLayer()) return; e.preventDefault(); const layer = currentLayer(); const [x, y] = directions[e.key]; const step = e.shiftKey ? 0.01 : 0.002;
    layerChange({ x: Math.max(0, Math.min(1, layer.x + x * step)), y: Math.max(0, Math.min(1, layer.y + y * step)) }, 'keyboard-position'); syncControls();
  });
  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    if (e.key.toLowerCase() === 's') { e.preventDefault(); saveTemplate(); }
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
    if (e.key.toLowerCase() === 'z') { e.preventDefault(); restore(e.shiftKey ? 'redo' : 'undo'); }
  });
}
async function init() {
  bind();
  try {
    const [workspace, saved, brand] = await Promise.all([readRecord('workspace'), readRecord('templates'), readRecord('brand')]);
    if (workspace) { try { doc = validateDocument(workspace); selected = initialSelection(doc); } catch { say('이전 작업을 읽지 못해 새 디자인을 열었습니다. 저장 원본은 변경하지 않았습니다.', true); } }
    if (saved) { try { templates = validateBundle({ format: 'moa-studio', version: 1, templates: saved }); } catch { say('저장한 템플릿 형식을 읽지 못했습니다. 저장 원본은 유지했습니다.', true); } }
    if (brand) {
      try {
        const candidate = createDocument(); candidate.brand = brand.brand || brand;
        const validated = validateDocument(candidate).brand;
        savedBrand = { brand: validated, assetRights: typeof brand.assetRights === 'string' ? brand.assetRights.slice(0, 2000) : validated.logo ? '' : DEFAULT_RIGHTS };
      } catch { savedBrand = null; }
    }
    setStatus('이 브라우저에 저장');
  } catch (error) { setStatus('저장 공간 사용 불가', true); handle(error); }
  syncControls(); renderPresets(); renderSaved(); renderBatch(); queueRender();
  aiCapabilityError = backgroundSupport();
  if (aiCapabilityError) backgroundAI.unsupported(aiCapabilityError); else renderBackgroundState();
  recoverAIStatus();
  window.__MOA_QA__ = Object.freeze({ snapshot: () => clone({ document: doc, templates, batchCount: batch.length, selected, multi, background: backgroundAI.snapshot() }), readRecord });
}
init().catch(handle);
