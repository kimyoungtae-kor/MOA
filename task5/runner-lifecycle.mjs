import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

export class DeadlineError extends Error {
  constructor(label, timeoutMs) { super(`${label} exceeded ${timeoutMs}ms`); this.name = 'DeadlineError'; }
}

/** Bound both setup and execution, including a promise that never settles. */
export async function withDeadline(work, { timeoutMs, label = 'Operation', signal, onAbort } = {}) {
  assert.ok(Number.isFinite(timeoutMs) && timeoutMs > 0, 'A positive finite deadline is required');
  if (signal?.aborted) throw signal.reason || new Error(`${label} interrupted`);
  const controller = new AbortController();
  let timer; let rejectGate;
  const gate = new Promise((_, reject) => { rejectGate = reject; });
  const abort = reason => {
    if (controller.signal.aborted) return;
    controller.abort(reason);
    rejectGate(reason);
    try { Promise.resolve(onAbort?.(reason)).catch(() => {}); } catch {}
  };
  const externalAbort = () => abort(signal.reason || new Error(`${label} interrupted`));
  signal?.addEventListener('abort', externalAbort, { once: true });
  timer = setTimeout(() => abort(new DeadlineError(label, timeoutMs)), timeoutMs);
  try { return await Promise.race([Promise.resolve().then(() => work(controller.signal)), gate]); }
  finally { clearTimeout(timer); signal?.removeEventListener('abort', externalAbort); }
}

export function assertOutsideRepository(root, output) {
  const relative = path.relative(path.resolve(root), path.resolve(output));
  assert.ok(relative && (relative.startsWith('..' + path.sep) || path.isAbsolute(relative)), 'Output must be outside the product repository');
}

/** Resolve existing ancestors before writing, so a link cannot redirect output into the repo. */
export async function prepareOutputDirectory(root, output) {
  assertOutsideRepository(root, output);
  const realRoot = await fs.realpath(root);
  let ancestor = path.dirname(output);
  const suffix = [path.basename(output)];
  let realAncestor;
  for (;;) {
    try { realAncestor = await fs.realpath(ancestor); break; }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const parent = path.dirname(ancestor);
      assert.notEqual(parent, ancestor, 'No existing output ancestor');
      suffix.unshift(path.basename(ancestor)); ancestor = parent;
    }
  }
  assertOutsideRepository(realRoot, path.resolve(realAncestor, ...suffix));
  await fs.mkdir(path.dirname(output), { recursive: true });
  const finalParent = await fs.realpath(path.dirname(output));
  assertOutsideRepository(realRoot, path.join(finalParent, path.basename(output)));
  await fs.mkdir(output); // Refuse existing directories and preserve earlier evidence.
}
