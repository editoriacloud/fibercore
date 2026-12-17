// The API document as served by a build (FC-P10-001, D138): operations marked
// `x-release` are designed but not built yet, so they are left out, and so is
// OAuth2 until its token endpoint exists. Used by the server build and the SDK
// generator, so both describe exactly what the server answers.
const METHODS = ['get', 'put', 'post', 'patch', 'delete'];

/** Mutates and returns `spec` (a parsed OpenAPI object); `planned` is how many operations were dropped. */
export function servedSpec(spec, version) {
  let planned = 0;
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const m of METHODS) if (item[m]?.['x-release']) { delete item[m]; planned++; }
    if (!METHODS.some((m) => item[m])) delete spec.paths[path];
  }
  // Planned parameters and response headers (`x-release` on the component) are left out too.
  const plannedRef = (kind) => new Set(Object.entries(spec.components?.[kind] ?? {}).filter(([, v]) => v?.['x-release']).map(([k]) => `#/components/${kind}/${k}`));
  const params = plannedRef('parameters');
  const headers = plannedRef('headers');
  const dropHeaders = (responses) => { for (const r of Object.values(responses ?? {})) if (r?.headers) for (const [h, v] of Object.entries(r.headers)) if (headers.has(v?.$ref)) delete r.headers[h]; };
  for (const item of Object.values(spec.paths)) {
    if (Array.isArray(item.parameters)) item.parameters = item.parameters.filter((x) => !params.has(x.$ref));
    for (const m of METHODS) {
      const op = item[m];
      if (!op) continue;
      if (Array.isArray(op.parameters)) op.parameters = op.parameters.filter((x) => !params.has(x.$ref));
      dropHeaders(op.responses);
    }
  }
  dropHeaders(spec.components?.responses);
  for (const ref of [...params, ...headers]) { const [, , kind, name] = ref.split('/'); delete spec.components[kind][name]; }
  if (!spec.paths['/oauth/token'] && spec.components?.securitySchemes?.oauth2) {
    delete spec.components.securitySchemes.oauth2;
    const keep = (list) => list.filter((s) => !('oauth2' in s));
    if (Array.isArray(spec.security)) spec.security = keep(spec.security);
    for (const item of Object.values(spec.paths)) for (const op of Object.values(item)) if (Array.isArray(op?.security)) op.security = keep(op.security);
  }
  if (version) spec.info['x-fibercore-version'] = version;
  return { spec, planned };
}
