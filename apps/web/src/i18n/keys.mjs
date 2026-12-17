// Lists every message passed to t() or tk() in src/ (FC-P9-004 §7). Used by the
// catalog test and by translators: node src/i18n/keys.mjs > messages.txt
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const RE = /\bt[k]?\(\s*'((?:[^'\\]|\\.)*)'/g;

export function extractKeys(dir) {
  const out = new Set();
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) { if (n !== 'i18n') walk(p); continue; }
      if (!/\.(ts|tsx)$/.test(n)) continue;
      for (const m of readFileSync(p, 'utf8').matchAll(RE)) out.add(m[1].replace(/\\'/g, "'"));
    }
  };
  walk(dir);
  return [...out].sort();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  for (const k of extractKeys(new URL('..', import.meta.url).pathname)) console.log(k);
}
