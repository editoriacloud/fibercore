// Generates src/schema.ts from the OpenAPI document (FC-P10-001, D140).
// `node scripts/generate.mjs --check` fails when the file is out of date (run in the tests).
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import openapiTS, { astToString } from 'openapi-typescript';
import { parse } from 'yaml';
import { servedSpec } from './served-spec.mjs';

const SPEC = fileURLToPath(new URL('../../../docs/phase-4/openapi/fibercore-v1.yaml', import.meta.url));
const OUT = fileURLToPath(new URL('../src/schema.ts', import.meta.url));

export async function generate() {
  const { spec } = servedSpec(parse(readFileSync(SPEC, 'utf8')));
  const body = astToString(await openapiTS(spec, { alphabetize: false, exportType: false }));
  return `/* Generated from docs/phase-4/openapi/fibercore-v1.yaml by scripts/generate.mjs. Do not edit: run \`npm run generate\`. */\n${body}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const text = await generate();
  if (process.argv.includes('--check')) {
    if (readFileSync(OUT, 'utf8') !== text) { console.error('src/schema.ts is out of date: run npm run generate in packages/sdk'); process.exit(1); }
  } else {
    writeFileSync(OUT, text);
    console.log(`wrote src/schema.ts (${Math.round(text.length / 1024)} KiB)`);
  }
}
