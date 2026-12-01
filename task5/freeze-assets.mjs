import assert from 'node:assert/strict';
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
assert.ok(process.argv.includes('--preparation'), 'Only use --preparation before the real A start. Never replace frozen tests during an experiment.');
const names = (await readdir(here)).filter(name => /\.(?:mjs|json|md|txt)$/.test(name) && name !== 'manifest.json').sort();
const files = {};
for (const name of [...names.map(name => `task5/${name}`), 'package.json', 'package-lock.json', '.gitattributes']) {
  files[name] = createHash('sha256').update(await readFile(path.join(root, name))).digest('hex');
}
const manifest = {
  format: 'moa-alignment-fixed-assets-v1', version: '1.1',
  scope: 'Test assets prepared before the experiment; not a platform start record or a source commit.',
  case_ids: Array.from({ length: 10 }, (_, i) => `ALIGN-${String(i + 1).padStart(2, '0')}`),
  files,
};
await writeFile(path.join(here, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
console.log(`Prepared ${Object.keys(files).length} fixed file hashes. Commit this source before recording the real A start.`);
