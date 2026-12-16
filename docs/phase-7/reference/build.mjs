// Builds the deployable artefact: dist/ with one server.js (all JS dependencies
// bundled, CommonJS so Passenger, plain node and containers all load it),
// migrations, a static public/ folder and a dependency-free package.json.
// Nothing is installed or compiled on the target machine.
import { build } from 'esbuild';
import { cpSync, mkdirSync, readdirSync, rmSync, writeFileSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'dist');
const version = process.env.FC_VERSION ?? '0.7.0-ref';
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'migrations'), { recursive: true });

const result = await build({
  entryPoints: [join(here, 'src/server.ts')],
  outfile: join(out, 'server.js'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  sourcemap: 'external',
  legalComments: 'linked',
  metafile: true,
  // Optional native accelerators: their require() is wrapped in try/catch by
  // ssh2, pg and ws, which fall back to pure JS. Never bundled, never needed.
  external: ['cpu-features', 'pg-native', 'bufferutil', 'utf-8-validate', '*.node'],
  define: { __FC_VERSION__: JSON.stringify(version), 'import.meta.url': '__fc_import_meta_url' },
  banner: { js: `/* FiberCore ${version}: single-file build. Third-party licences: server.js.LEGAL.txt */\nconst __fc_import_meta_url = require('url').pathToFileURL(__filename).href;` },
  logLevel: 'warning',
});

// Phase 3 reference DDL becomes the migration set (skip the verify script).
const ddl = join(here, '../../phase-3/ddl');
for (const f of readdirSync(ddl).filter((f) => /^\d{3}_.*\.sql$/.test(f))) cpSync(join(ddl, f), join(out, 'migrations', f));
mkdirSync(join(out, 'public'));
writeFileSync(join(out, 'public/index.html'), '<!doctype html><html lang="en"><meta charset="utf-8"><title>FiberCore</title><p>FiberCore reference build is running. The React UI (Phase 6) is served from this folder.</p></html>\n');
writeFileSync(join(out, 'package.json'), JSON.stringify({ name: 'fibercore', version, private: true, main: 'server.js', type: 'commonjs', engines: { node: '>=22' }, dependencies: {} }, null, 2) + '\n');
mkdirSync(join(out, 'tmp')); // Passenger: touch tmp/restart.txt to restart the app
writeFileSync(join(out, '.env.example'), readFileSync(join(here, 'deploy/env.example'), 'utf8'));

const inputs = Object.keys(result.metafile.inputs);
const pkgs = new Set(inputs.filter((i) => i.includes('node_modules/')).map((i) => { const m = /node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(i); return m[1]; }));
const size = statSync(join(out, 'server.js')).size;
console.log(`built dist/server.js: ${(size / 1024).toFixed(0)} KiB, ${pkgs.size} packages bundled, ${readdirSync(join(out, 'migrations')).length} migrations`);
writeFileSync(join(out, 'BUNDLED_PACKAGES.txt'), [...pkgs].sort().join('\n') + '\n');
