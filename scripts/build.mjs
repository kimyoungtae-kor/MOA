import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist');
// Rebuild only this project's generated directory; never retain old public files.
if (path.relative(root, out) !== 'dist') throw new Error('빌드 출력 경로가 프로젝트 dist가 아닙니다.');
const previous = await fs.lstat(out).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
if (previous && (!previous.isDirectory() || previous.isSymbolicLink())) throw new Error('dist는 링크가 아닌 일반 폴더여야 합니다.');
const publicFiles = [
  'index.html', 'styles.css', 'app.js', 'favicon.svg',
  'src/background-config.js', 'src/background-state.js', 'src/background-worker.js', 'src/background.js',
  'src/alignment.js', 'src/model.js', 'src/renderer.js', 'src/storage.js', 'src/zip.js',
  'vendor/ASSET_MANIFEST.json', 'vendor/onnxruntime-web-1.23.2/ort.wasm.min.mjs',
  'vendor/onnxruntime-web-1.23.2/ort-wasm-simd-threaded.mjs', 'vendor/onnxruntime-web-1.23.2/ort-wasm-simd-threaded.wasm',
  'vendor/onnxruntime-web-1.23.2/LICENSE', 'vendor/onnxruntime-web-1.23.2/ThirdPartyNotices.txt',
  'models/u2netp.onnx', 'models/U2NET-LICENSE.txt', 'models/README.md',
];
// Check all inputs before replacing a previous build.
for (const file of publicFiles) {
  const input = await fs.lstat(path.join(root, file));
  if (!input.isFile() || input.isSymbolicLink()) throw new Error(`공개 파일을 확인하세요: ${file}`);
}
await fs.rm(out, { recursive: true, force: true });
await fs.mkdir(out, { recursive: true });
for (const file of publicFiles) {
  await fs.mkdir(path.dirname(path.join(out, file)), { recursive: true });
  await fs.copyFile(path.join(root, file), path.join(out, file));
}
console.log(`dist/를 새로 만들고 공개용 ${publicFiles.length}개 파일만 복사했습니다.`);
