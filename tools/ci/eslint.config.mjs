// CI check: syntax errors and names that are used but never defined (e.g. a helper missing in one file).
// The app files are plain <script> files, so names one file defines for the others are collected here.
import { readFileSync, readdirSync } from 'node:fs';
import globals from 'globals';

const shared = {};
for (const f of readdirSync('v2/js').filter((n) => n.endsWith('.js'))) {
  const s = readFileSync('v2/js/' + f, 'utf8');
  for (const m of s.matchAll(/\b(?:window|self)\.([A-Za-z_$][\w$]*)\s*=(?!=)/g)) shared[m[1]] = 'writable';
  for (const m of s.matchAll(/^(?:async )?(?:function|var|let|const|class)\s+([A-Za-z_$][\w$]*)/gm)) shared[m[1]] = 'writable';
}

export default [
  { ignores: ['**/vendor/**', 'node_modules/**', 'tools/ci/**'] },
  {
    files: ['**/*.js'],
    languageOptions: { ecmaVersion: 'latest', sourceType: 'script', globals: { ...globals.browser, ...shared, XLSX: 'readonly' } },
    rules: { 'no-undef': 'error' },
  },
  { files: ['**/service-worker.js'], languageOptions: { globals: { ...globals.serviceworker } } },
  { files: ['v2/js/import-map.js'], languageOptions: { globals: { module: 'readonly' } } },   // also loaded by Node tests
  { files: ['cloudflare/**/*.js'], languageOptions: { sourceType: 'module', globals: { ...globals.serviceworker } } },
  { files: ['tools/iay-pi-sync/**/*.js'], languageOptions: { sourceType: 'commonjs', globals: { ...globals.node, ...globals.browser } } },
  { files: ['tools/tampermonkey/**/*.js'], languageOptions: { globals: { ...globals.greasemonkey, unsafeWindow: 'readonly' } } },
];
