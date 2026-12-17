// The OpenAPI document is the contract: every route under /api/v1 is documented with the
// permission it enforces, and every documented operation exists unless marked as planned (FR-API-001, D138).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { RouteOptions } from 'fastify';
import { parse } from 'yaml';
import { MODULES } from '../src/modules/index.ts';
import { buildTestApp } from './helpers/app.ts';
import { openDb } from './helpers/db.ts';

const SPEC = fileURLToPath(new URL('../../docs/phase-4/openapi/fibercore-v1.yaml', import.meta.url));
const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
/** `/sites/:id` and `/sites/{site_id}` both become `/sites/{}`. */
const shape = (path: string) => path.replace(/:[A-Za-z_]+|\{[^}]+\}/g, '{}');

type Schema = { $ref?: string; allOf?: Schema[]; anyOf?: Schema[]; oneOf?: Schema[]; properties?: Record<string, unknown>; required?: string[] };
type PathItem = { parameters?: Op['parameters'] } & Record<string, Op>;
type Op = { 'x-permission'?: string; 'x-release'?: string; operationId?: string; parameters?: ({ $ref?: string; name?: string; in?: string })[];
  requestBody?: { $ref?: string; content?: Record<string, { schema?: Schema }> } };
type RouteSchema = { body?: Schema; querystring?: Schema };
export function loadSpec(): { paths: Record<string, PathItem> } & Record<string, unknown> {
  return parse(readFileSync(SPEC, 'utf8'));
}

test('every /api/v1 route is documented with its permission, and every documented operation exists', async () => {
  const db = openDb(1);
  const routes = new Map<string, string>();
  const schemas = new Map<string, RouteSchema>();
  try {
    const app = await buildTestApp(db, [...MODULES], undefined, (r: RouteOptions) => {
      const url = r.url ?? '';
      if (!url.startsWith('/api/v1/') || url.startsWith('/api/v1/__test')) return;
      const perm = (r.config as { permission?: string } | undefined)?.permission ?? '';
      for (const m of [r.method].flat()) if (m !== 'HEAD' && m !== 'OPTIONS') {
        const key = `${m.toLowerCase()} ${shape(url.slice('/api/v1'.length))}`;
        routes.set(key, perm);
        schemas.set(key, (r.schema ?? {}) as RouteSchema);
      }
    });
    await app.close();
  } finally { await db.close(); }

  const spec = loadSpec();
  const components = (spec as unknown as { components: { schemas: Record<string, Schema>; parameters: Record<string, { name: string; in: string }>; requestBodies: Record<string, NonNullable<Op['requestBody']>> } }).components;
  /** Top-level property names and required names of a schema, following $ref and allOf. */
  const fields = (sch: Schema | undefined): { props: string[]; required: string[] } => {
    if (!sch) return { props: [], required: [] };
    if (sch.$ref) return fields(components.schemas[sch.$ref.split('/').pop()!]);
    // allOf parts all apply; anyOf/oneOf alternatives contribute their fields, none of them required.
    const alt = [...(sch.anyOf ?? []), ...(sch.oneOf ?? [])].map((x) => ({ ...fields(x), required: [] }));
    const parts = [sch, ...(sch.allOf ?? []).map((x) => fields(x)), ...alt];
    const props = new Set<string>(); const required = new Set<string>();
    for (const part of parts) {
      for (const k of 'props' in part ? (part as { props: string[] }).props : Object.keys((part as Schema).properties ?? {})) props.add(k);
      for (const k of 'props' in part ? (part as { required: string[] }).required : ((part as Schema).required ?? [])) required.add(k);
    }
    return { props: [...props].sort(), required: [...required].sort() };
  };
  const shapeDrift: string[] = [];
  const documented = new Map<string, string>();
  const planned = new Set<string>();
  const ids = new Set<string>();
  for (const [path, item] of Object.entries(spec.paths)) for (const m of METHODS) {
    const op = item[m] as Op | undefined;
    if (!op) continue;
    const key = `${m} ${shape(path)}`;
    const rs = schemas.get(key);
    if (rs && !op['x-release']) {
      // The request body and query parameters match what the route validates.
      const rb = op.requestBody?.$ref ? components.requestBodies[op.requestBody.$ref.split('/').pop()!] : op.requestBody;
      const docBody = fields(rb?.content?.['application/json']?.schema);
      const codeBody = fields(rs.body);
      if (JSON.stringify(docBody) !== JSON.stringify(codeBody)) shapeDrift.push(`${key} body: document ${JSON.stringify(docBody)}, route ${JSON.stringify(codeBody)}`);
      const params = [...(item.parameters ?? []), ...(op.parameters ?? [])].map((x) => (x.$ref ? components.parameters[x.$ref.split('/').pop()!]! : x));
      const docQuery = params.filter((x) => x.in === 'query').map((x) => x.name!).sort();
      const codeQuery = Object.keys(rs.querystring?.properties ?? {}).sort();
      if (JSON.stringify(docQuery) !== JSON.stringify(codeQuery)) shapeDrift.push(`${key} query: document ${docQuery.join(',')}, route ${codeQuery.join(',')}`);
    }
    if (op['x-release']) planned.add(`${m} ${shape(path)}`);
    else documented.set(`${m} ${shape(path)}`, op['x-permission'] ?? '');
    assert.ok(op.operationId, `${m} ${path} has no operationId`);
    assert.ok(!ids.has(op.operationId), `operationId ${op.operationId} is used twice`);
    ids.add(op.operationId);
  }
  const undocumented = [...routes.keys()].filter((k) => !documented.has(k)).sort();
  const missing = [...documented.keys()].filter((k) => !routes.has(k)).sort();
  // `x-release` marks an operation that is designed but not built yet; once built, the marker goes.
  const stalePlan = [...planned].filter((k) => routes.has(k)).sort();
  const wrongPermission = [...routes].filter(([k, p]) => documented.has(k) && documented.get(k) !== p).map(([k, p]) => `${k}: route ${p}, document ${documented.get(k)}`).sort();
  assert.deepEqual({ undocumented, missing, wrongPermission, stalePlan }, { undocumented: [], missing: [], wrongPermission: [], stalePlan: [] });
  assert.ok(routes.size > 100, `only ${routes.size} routes seen`);
  assert.deepEqual(shapeDrift, []);
});
