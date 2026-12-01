import { RATIOS, getLayer } from './model.js';

export const ALIGNMENT_COMMANDS = Object.freeze({
  left: Object.freeze({ axis: 'x', edge: 'start' }),
  'center-x': Object.freeze({ axis: 'x', edge: 'center' }),
  right: Object.freeze({ axis: 'x', edge: 'end' }),
  top: Object.freeze({ axis: 'y', edge: 'start' }),
  'center-y': Object.freeze({ axis: 'y', edge: 'center' }),
  bottom: Object.freeze({ axis: 'y', edge: 'end' }),
});

function finite(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError(`${label}은 유한한 숫자여야 합니다.`);
  return value;
}

function targetFor(layer, axis, edge) {
  // Use the model's finite-number/clamping policy; this does not change its schema.
  const extent = Math.max(.02, Math.min(1, finite(layer[axis === 'x' ? 'width' : 'height'], '문구 영역')));
  if (edge === 'start') return 0;
  if (edge === 'center') return (1 - extent) / 2;
  return 1 - extent;
}

/**
 * Pure change plan for an existing model document. Never writes to the document.
 * The caller must apply basePatch and overridePatches together in one undo step.
 * Each override patch has { set: {x|y: value}, remove: ['x'|'y'] }.
 * A disabled/no-op plan has no writes: do not call change/remember/save for it.
 */
export function planLayerAlignment(doc, { layerId, command, ratioOnly = false } = {}) {
  if (!Object.hasOwn(ALIGNMENT_COMMANDS, command)) throw new RangeError('지원하지 않는 박스 정렬 명령입니다.');
  if (typeof ratioOnly !== 'boolean') throw new TypeError('비율 한정은 참 또는 거짓이어야 합니다.');
  if (!Array.isArray(doc?.layers) || !Object.hasOwn(RATIOS, doc.ratio)) throw new TypeError('유효한 편집 문서가 필요합니다.');
  const { axis, edge } = ALIGNMENT_COMMANDS[command];
  const plan = {
    enabled: false, changed: false, command, layerId: layerId ?? null,
    axis, scope: ratioOnly ? 'current' : 'all', currentRatio: doc.ratio,
    targets: {}, basePatch: null, overridePatches: {}, reason: 'no-selection',
  };
  const base = doc.layers.find(layer => layer.id === layerId);
  if (!base) return plan;
  plan.enabled = true;
  const ratios = ratioOnly ? [doc.ratio] : Object.keys(RATIOS);
  // Read every effective geometry before producing any base/override edits.
  const before = {};
  for (const ratio of ratios) {
    const layer = getLayer(doc, layerId, ratio);
    before[ratio] = finite(layer[axis], '문구 위치');
    plan.targets[ratio] = targetFor(layer, axis, edge);
  }
  plan.changed = ratios.some(ratio => before[ratio] !== plan.targets[ratio]);
  if (!plan.changed) { plan.reason = 'already-aligned'; return plan; }
  plan.reason = null;
  if (ratioOnly) {
    plan.overridePatches[doc.ratio] = { set: { [axis]: plan.targets[doc.ratio] }, remove: [] };
    return plan;
  }
  const baseTarget = plan.targets.square;
  if (finite(base[axis], '기본 문구 위치') !== baseTarget) plan.basePatch = { [axis]: baseTarget };
  for (const ratio of ratios) {
    const override = doc.overrides?.[ratio]?.[layerId];
    const hasAxis = Boolean(override && Object.hasOwn(override, axis));
    if (plan.targets[ratio] === baseTarget) {
      if (hasAxis) plan.overridePatches[ratio] = { set: {}, remove: [axis] };
    } else if (!hasAxis || override[axis] !== plan.targets[ratio]) {
      plan.overridePatches[ratio] = { set: { [axis]: plan.targets[ratio] }, remove: [] };
    }
  }
  return plan;
}
