// Copies the ONNX Runtime Web wasm binary into public/ so the face scorer loads
// it from this origin (no third-party host sees a request for it). The file is
// about 15 MB and is not committed: this runs after install and before a build.
// The destination carries the package version, which lib/characters/scorer/browser.ts
// builds its URL from, so an updated runtime is never paired with a stale binary.
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const packageDir = path.join(root, 'node_modules', 'onnxruntime-web');
const FILE = 'ort-wasm-simd-threaded.wasm';

if (!existsSync(path.join(packageDir, 'package.json'))) {
  // Dependencies are not installed here (for example a docs-only checkout). Nothing to copy.
  console.warn('copy-ort-wasm: onnxruntime-web is not installed; skipped.');
  process.exit(0);
}
const { version } = JSON.parse(readFileSync(path.join(packageDir, 'package.json'), 'utf8'));
const source = path.join(packageDir, 'dist', FILE);
const targetDir = path.join(root, 'public', 'ort', version);
const target = path.join(targetDir, FILE);
if (existsSync(target) && statSync(target).size === statSync(source).size) process.exit(0);
mkdirSync(targetDir, { recursive: true });
copyFileSync(source, target);
console.log(`copy-ort-wasm: public/ort/${version}/${FILE}`);
