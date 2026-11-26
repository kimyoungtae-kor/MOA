import { RATIOS, getLayer, validateDocument } from './model.js';

const imageCache = new Map();
const revisions = new WeakMap();
const FONTS = {
  sans: '"Pretendard", "Noto Sans KR", "Malgun Gothic", "Apple SD Gothic Neo", sans-serif',
  serif: '"Noto Serif KR", "Batang", "AppleMyungjo", Georgia, serif',
};
const LABELS = { eyebrow: '작은 제목', title: '제목', subtitle: '설명', footer: '하단 문구', custom: '추가 문구' };
const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('ko', { granularity: 'grapheme' }) : null;
const graphemes = value => segmenter ? Array.from(segmenter.segment(value), item => item.segment) : Array.from(value);

export function clearImageCache() { imageCache.clear(); }
function loadImage(source) {
  if (!source) return Promise.resolve(null);
  if (imageCache.has(source)) return imageCache.get(source);
  const promise = new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => image.naturalWidth && image.naturalHeight ? resolve(image) : reject(new Error('이미지 크기를 읽을 수 없습니다.'));
    image.onerror = () => { imageCache.delete(source); reject(new Error('이미지를 해석하지 못했습니다. PNG/JPEG 파일을 다시 확인해 주세요.')); };
    image.src = source;
  });
  imageCache.set(source, promise);
  if (imageCache.size > 10) imageCache.delete(imageCache.keys().next().value);
  return promise;
}
function fontString(layer, pixels) { return `${layer.fontWeight} ${pixels}px ${FONTS[layer.font]}`; }
async function readyFonts(layers) {
  const fonts = globalThis.document?.fonts;
  if (!fonts) return;
  await fonts.ready;
  await Promise.all([...new Set(layers.map(layer => fontString(layer, 32)))].map(font => fonts.load(font)));
}

function paintGraphic(ctx, background, width, height) {
  const unit = width / 1080;
  ctx.fillStyle = background.color; ctx.fillRect(0, 0, width, height);
  if (background.style === 'plain') return;
  ctx.save(); ctx.strokeStyle = background.accent; ctx.fillStyle = background.accent;
  if (background.style === 'orbit') {
    const centerX = width * .88, centerY = height * .76, radius = width * .36;
    ctx.globalAlpha = .18; ctx.beginPath(); ctx.arc(centerX, centerY, radius, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = .5; ctx.lineWidth = 2 * unit;
    for (let ring = 0; ring < 3; ring += 1) {
      ctx.beginPath(); ctx.ellipse(centerX - radius * .1, centerY, radius * (1.1 + ring * .19), radius * (.42 + ring * .09), -.6, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.globalAlpha = .9; ctx.beginPath(); ctx.arc(width * .87, height * .18, 7 * unit, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = .15; ctx.lineWidth = 1 * unit;
    ctx.beginPath(); ctx.moveTo(width * .075, height * .105); ctx.lineTo(width * .925, height * .105); ctx.stroke();
  } else if (background.style === 'grid') {
    ctx.globalAlpha = .11; ctx.lineWidth = 1 * unit;
    for (let x = width * .075; x < width; x += width / 12) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, height); ctx.stroke(); }
    for (let y = height * .11; y < height; y += width / 12) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(width, y); ctx.stroke(); }
    ctx.globalAlpha = .9; ctx.fillRect(width * .91, height * .14, width * .015, height * .38);
    ctx.globalAlpha = .18; ctx.beginPath(); ctx.arc(width * 1.02, height * .75, width * .29, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = .6; ctx.fillRect(width * .075, height * .84, width * .08, 5 * unit);
  } else {
    ctx.globalAlpha = .42; ctx.lineWidth = 1 * unit;
    ctx.beginPath(); ctx.moveTo(width * .075, height * .14); ctx.lineTo(width * .925, height * .14); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(width * .075, height * .85); ctx.lineTo(width * .925, height * .85); ctx.stroke();
    ctx.globalAlpha = .16; ctx.beginPath(); ctx.arc(width * .89, height * .73, width * .21, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = .6; ctx.beginPath(); ctx.arc(width * .89, height * .73, width * .27, 0, Math.PI * 2); ctx.stroke();
  }
  ctx.restore();
}

function paintImage(ctx, image, background, width, height) {
  const scale = background.fit === 'contain' ? Math.min(width / image.naturalWidth, height / image.naturalHeight) : Math.max(width / image.naturalWidth, height / image.naturalHeight);
  const drawnWidth = image.naturalWidth * scale, drawnHeight = image.naturalHeight * scale;
  ctx.drawImage(image, (width - drawnWidth) * background.focalX, (height - drawnHeight) * background.focalY, drawnWidth, drawnHeight);
}

/** Explicit newlines and grapheme clusters survive wrapping, including emoji ZWJ. */
export function wrapText(ctx, text, width, maxLines = Infinity) {
  if (text === '') return [];
  const lines = [];
  for (const paragraph of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (paragraph === '') { lines.push(''); if (lines.length > maxLines) return lines; continue; }
    let current = [], breakAt = -1;
    for (const glyph of graphemes(paragraph)) {
      if (current.length && ctx.measureText(current.join('') + glyph).width > width) {
        if (breakAt > 0) {
          lines.push(current.slice(0, breakAt).join('').trimEnd());
          current = current.slice(breakAt).join('').trimStart() ? graphemes(current.slice(breakAt).join('').trimStart()) : [];
          if (current.length && ctx.measureText(current.join('') + glyph).width > width) { lines.push(current.join('').trimEnd()); current = []; }
        } else { lines.push(current.join('').trimEnd()); current = []; }
        breakAt = -1;
        for (let index = 0; index < current.length; index += 1) if (/\s/u.test(current[index])) breakAt = index + 1;
        if (lines.length > maxLines) return lines;
      }
      if (!current.length && /\s/u.test(glyph)) continue;
      current.push(glyph);
      if (/\s/u.test(glyph)) breakAt = current.length;
    }
    lines.push(current.join('').trimEnd());
    if (lines.length > maxLines) return lines;
  }
  return lines;
}

function textLayout(ctx, layer, box, unit) {
  function calculate(baseSize, short = false) {
    const fontSize = baseSize * unit, lineHeight = fontSize * layer.lineHeight;
    ctx.font = fontString(layer, fontSize);
    const lines = wrapText(ctx, layer.text, box.width, short ? Math.floor(box.height / lineHeight) + 1 : Infinity);
    return { fontSize, lineHeight, lines, fits: lines.length * lineHeight <= box.height + .01 && lines.every(line => ctx.measureText(line).width <= box.width + .01) };
  }
  let size = layer.fontSize, result = calculate(size, true);
  if (layer.autoFit && !result.fits && size > 24) {
    let low = 24, high = size;
    if (calculate(low, true).fits) {
      for (let iteration = 0; iteration < 9; iteration += 1) {
        const middle = (low + high) / 2;
        if (calculate(middle, true).fits) low = middle; else high = middle;
      }
      size = low;
    } else size = 24;
  }
  result = calculate(size);
  ctx.font = fontString(layer, result.fontSize);
  return result;
}

export async function renderDocument(canvas, documentValue, { ratio = documentValue.ratio, selection = null, scale = 1 } = {}) {
  const doc = validateDocument(documentValue);
  if (!RATIOS[ratio]) throw new Error('지원하지 않는 화면 비율입니다.');
  if (typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0 || scale > 2) throw new Error('렌더링 배율은 0보다 크고 2 이하여야 합니다.');
  if (!canvas || typeof canvas.getContext !== 'function') throw new Error('이미지를 그릴 캔버스가 없습니다.');
  const revision = (revisions.get(canvas) || 0) + 1; revisions.set(canvas, revision);
  const layers = doc.layers.map(layer => getLayer(doc, layer.id, ratio)).filter(layer => layer.visible);
  const [, backgroundImage, logo] = await Promise.all([readyFonts(layers), loadImage(doc.background.image), loadImage(doc.brand.logo)]);
  if (revisions.get(canvas) !== revision) return { warnings: [], bounds: [], cancelled: true };
  const format = RATIOS[ratio], width = Math.round(format.width * scale), height = Math.round(format.height * scale), unit = width / 1080;
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('이 브라우저에서 2D 캔버스를 사용할 수 없습니다.');
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  if (!doc.background.transparent) paintGraphic(ctx, doc.background, width, height);
  if (backgroundImage) {
    if (doc.background.transparent && doc.background.dim > 0) {
      const photo = canvas.ownerDocument.createElement('canvas'); photo.width = width; photo.height = height;
      const photoContext = photo.getContext('2d'); paintImage(photoContext, backgroundImage, doc.background, width, height);
      photoContext.globalCompositeOperation = 'source-atop'; photoContext.fillStyle = `rgba(0,0,0,${doc.background.dim})`; photoContext.fillRect(0, 0, width, height);
      ctx.drawImage(photo, 0, 0);
    } else paintImage(ctx, backgroundImage, doc.background, width, height);
  }
  if (!doc.background.transparent && doc.background.dim > 0) { ctx.fillStyle = `rgba(0,0,0,${doc.background.dim})`; ctx.fillRect(0, 0, width, height); }
  // Branding lives on its own small top line, separate from editable content roles.
  ctx.save(); ctx.fillStyle = doc.brand.color; ctx.textBaseline = 'top';
  let brandX = width * .075;
  if (logo) {
    const maxWidth = width * .11, maxHeight = Math.min(height * .055, width * .055);
    const factor = Math.min(maxWidth / logo.naturalWidth, maxHeight / logo.naturalHeight);
    const lw = logo.naturalWidth * factor, lh = logo.naturalHeight * factor;
    ctx.drawImage(logo, brandX, height * .055, lw, lh); brandX += lw + width * .018;
  }
  if (doc.brand.name) {
    ctx.font = `600 ${22 * unit}px ${FONTS.sans}`;
    ctx.fillText(doc.brand.name, brandX, height * .06, width * .7);
  }
  ctx.restore();
  const warnings = [], bounds = [];
  for (const layer of layers) {
    const box = { id: layer.id, x: layer.x * width, y: layer.y * height, width: layer.width * width, height: layer.height * height };
    bounds.push(box);
    const layout = textLayout(ctx, layer, box, unit);
    if (!layout.fits) warnings.push(`${LABELS[layer.role]}: 문구가 영역을 넘습니다. 글자 크기·문구 길이·영역 높이를 조정해 주세요. 원문은 유지되며 영역 밖은 잘립니다.`);
    if (layer.x + layer.width > 1.000001 || layer.y + layer.height > 1.000001) warnings.push(`${LABELS[layer.role]}: 문구 영역이 이미지 밖으로 나갑니다. 위치와 크기를 확인해 주세요.`);
    ctx.save(); ctx.beginPath(); ctx.rect(box.x, box.y, box.width, box.height); ctx.clip();
    ctx.fillStyle = layer.color; ctx.textAlign = layer.align; ctx.textBaseline = 'top';
    if (layer.shadow) { ctx.shadowColor = 'rgba(0,0,0,.4)'; ctx.shadowBlur = 7 * unit; ctx.shadowOffsetY = 3 * unit; }
    const x = layer.align === 'center' ? box.x + box.width / 2 : layer.align === 'right' ? box.x + box.width : box.x;
    layout.lines.forEach((line, index) => { if (index * layout.lineHeight < box.height) ctx.fillText(line, x, box.y + index * layout.lineHeight); });
    ctx.restore();
  }
  const selected = typeof selection === 'string' ? selection : selection?.id;
  const selectedBox = bounds.find(box => box.id === selected);
  if (selectedBox) {
    ctx.save(); ctx.strokeStyle = '#577DFF'; ctx.lineWidth = 2 * scale; ctx.setLineDash([8 * scale, 5 * scale]);
    ctx.strokeRect(selectedBox.x, selectedBox.y, selectedBox.width, selectedBox.height); ctx.restore();
  }
  return { warnings: [...new Set(warnings)], bounds };
}
