import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const expected = [
  'app.js', 'favicon.svg', 'index.html', 'styles.css',
  'src/background-config.js', 'src/background-state.js', 'src/background-worker.js', 'src/background.js',
  'src/alignment.js', 'src/model.js', 'src/renderer.js', 'src/storage.js', 'src/zip.js',
  'vendor/ASSET_MANIFEST.json', 'vendor/onnxruntime-web-1.23.2/LICENSE',
  'vendor/onnxruntime-web-1.23.2/ThirdPartyNotices.txt',
  'vendor/onnxruntime-web-1.23.2/ort.wasm.min.mjs', 'vendor/onnxruntime-web-1.23.2/ort-wasm-simd-threaded.mjs',
  'vendor/onnxruntime-web-1.23.2/ort-wasm-simd-threaded.wasm',
  'models/README.md', 'models/U2NET-LICENSE.txt', 'models/u2netp.onnx',
].sort();
async function walk(directory, prefix = '') {
  const names = [];
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const relative = prefix + entry.name;
    if (entry.isSymbolicLink()) throw new Error(`공개 산출물에 링크가 있습니다: ${relative}`);
    if (entry.isDirectory()) names.push(...await walk(path.join(directory, entry.name), `${relative}/`));
    else names.push(relative);
  }
  return names.sort();
}
const actual = await walk(out);
assert.deepEqual(actual, expected, 'dist에는 선언한 공개 파일21개만 있어야 합니다. npm run build를 다시 실행하세요.');
const assets = [];
const patterns = [
  ['private-key', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
  ['aws-access-key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ['github-token', /\bgh[pousr]_[A-Za-z0-9]{30,}\b/],
  ['openai-token', /\bsk-(?:proj-)?[A-Za-z0-9_-]{30,}\b/],
];
const findings = [];
for (const name of actual) {
  const [source, built] = await Promise.all([fs.readFile(path.join(root, name)), fs.readFile(path.join(out, name))]);
  assert.ok(source.equals(built), `소스와 빌드가 다릅니다: ${name}`);
  assets.push({ name, bytes: built.length, sha256: sha(built) });
  if (!/\.(?:wasm|onnx)$/.test(name)) for (const [rule, pattern] of patterns) if (pattern.test(built.toString('utf8'))) findings.push({ file: name, rule });
}
const manifest = JSON.parse(await fs.readFile(path.join(out, 'vendor/ASSET_MANIFEST.json'), 'utf8'));
const vendorFiles = [...manifest.runtime.files, ...manifest.model.files];
for (const asset of vendorFiles) {
  const built = await fs.readFile(path.join(out, asset.path));
  assert.equal(built.length, asset.bytes, asset.path); assert.equal(sha(built), asset.sha256, asset.path);
}
assert.deepEqual(findings, [], '비밀값 후보가 있습니다. 원문을 출력하지 않고 파일/규칙만 확인하세요.');
console.log(JSON.stringify({ count: assets.length, allSourceBytesEqual: true, vendorModelHashesMatched: vendorFiles.length, highConfidenceSecretCandidates: findings.length, scope: 'Local static build only. Pattern scan does not replace manual public UI/submission/privacy review.', assets }, null, 2));
