// Builds the deployable artefact: dist/ with one server.js (all JS dependencies
// bundled, CommonJS so Passenger, plain node and containers all load it),
// migrations, a static public/ folder and a dependency-free package.json.
// Nothing is installed or compiled on the target machine.
import { build } from 'esbuild';
import { parse } from 'yaml';
import { servedSpec } from '../packages/sdk/scripts/served-spec.mjs';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'dist');
const version = process.env.FC_VERSION ?? '0.9.0-dev';
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'migrations'), { recursive: true });

const result = await build({
  entryPoints: [join(here, 'src/main.ts')],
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
const ddl = join(here, 'migrations');
for (const f of readdirSync(ddl).filter((f) => /^\d{3}_.*\.sql$/.test(f))) cpSync(join(ddl, f), join(out, 'migrations', f));
// The web UI (apps/web) is built first by the root `npm run build`; without it the server shows a short notice.
const web = join(here, '../apps/web/dist');
mkdirSync(join(out, 'public'));
if (existsSync(join(web, 'index.html'))) cpSync(web, join(out, 'public'), { recursive: true });
else console.warn('warning: apps/web/dist not found; building the server without the web UI (run npm run build at the repository root).');
// The API document (planned operations left out) and Swagger UI, served at /api/v1/openapi.json and /api/docs/ (FC-P10-001).
const docs = join(out, 'apidocs');
mkdirSync(docs);
const { spec, planned } = servedSpec(parse(readFileSync(join(here, '../docs/phase-4/openapi/fibercore-v1.yaml'), 'utf8')), version);
writeFileSync(join(docs, 'openapi.json'), JSON.stringify(spec));
const swagger = join(here, 'node_modules/swagger-ui-dist');
for (const f of ['swagger-ui-bundle.js', 'swagger-ui.css', 'favicon-32x32.png', 'LICENSE', 'NOTICE']) cpSync(join(swagger, f), join(docs, f === 'LICENSE' || f === 'NOTICE' ? `swagger-ui-${f}.txt` : f));
for (const f of readdirSync(join(here, 'src/modules/apidocs/static'))) cpSync(join(here, 'src/modules/apidocs/static', f), join(docs, f));
writeFileSync(join(out, 'package.json'), JSON.stringify({ name: 'fibercore', version, private: true, main: 'server.js', type: 'commonjs', engines: { node: '>=22' }, dependencies: {} }, null, 2) + '\n');
mkdirSync(join(out, 'tmp')); // Passenger: touch tmp/restart.txt to restart the app
writeFileSync(join(out, '.env.example'), readFileSync(join(here, 'deploy/env.example'), 'utf8'));

const inputs = Object.keys(result.metafile.inputs);
const pkgs = new Set(inputs.filter((i) => i.includes('node_modules/')).map((i) => { const m = /node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(i); return m[1]; }));
const size = statSync(join(out, 'server.js')).size;
console.log(`built dist/server.js: ${(size / 1024).toFixed(0)} KiB, ${pkgs.size} packages bundled, ${readdirSync(join(out, 'migrations')).length} migrations, web UI ${existsSync(join(out, 'public/index.html')) ? 'included' : 'missing'}, API document ${Object.keys(spec.paths).length} paths (${planned} planned operations left out)`);
writeFileSync(join(out, 'BUNDLED_PACKAGES.txt'), [...pkgs].sort().join('\n') + '\n');
