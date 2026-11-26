import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const portIndex = args.indexOf('--port');
const port = Number(portIndex >= 0 ? args[portIndex + 1] : process.env.PORT || 4180);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('올바른 포트를 입력하세요.');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8', '.wasm': 'application/wasm', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8' };
const allowed = new Set(['/index.html', '/styles.css', '/app.js', '/favicon.svg', '/vendor/onnxruntime-web-1.23.2/ort.wasm.min.mjs', '/vendor/onnxruntime-web-1.23.2/ort-wasm-simd-threaded.mjs', '/vendor/onnxruntime-web-1.23.2/ort-wasm-simd-threaded.wasm', '/vendor/onnxruntime-web-1.23.2/LICENSE', '/vendor/onnxruntime-web-1.23.2/ThirdPartyNotices.txt', '/vendor/ASSET_MANIFEST.json', '/models/u2netp.onnx', '/models/U2NET-LICENSE.txt', '/models/README.md']);
const server = http.createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    const relative = pathname === '/' ? '/index.html' : pathname;
    if (!['GET', 'HEAD'].includes(req.method) || !(allowed.has(relative) || /^\/src\/[a-z-]+\.js$/.test(relative))) {
      res.writeHead(404); return res.end('Not found');
    }
    const file = path.resolve(root, '.' + relative);
    if (!file.startsWith(root + path.sep)) { res.writeHead(403); return res.end('Forbidden'); }
    const stat = await fs.stat(file); if (!stat.isFile()) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Content-Length': stat.size, 'Cache-Control': relative.startsWith('/vendor/') ? 'public, max-age=86400' : 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
    if (req.method === 'HEAD') return res.end();
    const stream = createReadStream(file); stream.on('error', () => res.destroy()); res.on('close', () => stream.destroy()); stream.pipe(res);
  } catch { res.writeHead(404); res.end('Not found'); }
});
server.on('error', (error) => { console.error(error.code === 'EADDRINUSE' ? `${port} 포트가 사용 중입니다. npm run dev -- --port 4181 로 실행하세요.` : error.message); process.exitCode = 1; });
server.listen(port, '127.0.0.1', () => console.log(`MOA studio Local: http://127.0.0.1:${port}`));
