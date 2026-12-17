/**
 * The API document and its reference page (FR-API-001, FC-P10-001, D138–D139):
 * `GET /api/v1/openapi.json` is the OpenAPI 3.1 document of this build
 * (operations marked as planned are left out), `GET /api/docs/` is Swagger UI
 * served from the artefact. Both are public: the document describes the API,
 * it holds no data, and every operation in it still needs its own permission.
 */
import { resolve } from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { Problem } from '../../platform/errors.ts';
import type { FcModule } from '../../platform/modules.ts';
import { loadAssets } from '../../platform/webui.ts';

/** Swagger UI needs no inline script or style; it may show data: images (icons in its stylesheet). */
export const DOCS_CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

export function apiDocsRoutes(dir: string) {
  const assets = loadAssets(dir);
  const send = (req: FastifyRequest, reply: FastifyReply, path: string) => {
    const a = assets.get(path);
    if (!a) throw new Problem('not_found', path === '/openapi.json' ? 'The API document is not built into this artefact (run npm run build at the repository root).' : `No file ${path}.`);
    reply.type(a.type).header('etag', a.etag).header('vary', 'accept-encoding').header('cache-control', 'no-cache').header('x-content-type-options', 'nosniff');
    if (a.type.startsWith('text/html')) reply.header('content-security-policy', DOCS_CSP);
    if (req.headers['if-none-match'] === a.etag) return reply.code(304).send();
    if (a.gz && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) return reply.header('content-encoding', 'gzip').send(a.gz);
    return reply.send(a.body);
  };
  return {
    api: async (api: FastifyInstance) => {
      api.get('/openapi.json', { config: { permission: 'public' } }, async (req, reply) => send(req, reply, '/openapi.json'));
    },
    root: async (app: FastifyInstance) => {
      app.get('/api/docs', async (_req, reply) => reply.redirect('/api/docs/', 301));
      app.get('/api/docs/', async (req, reply) => send(req, reply, '/index.html'));
      app.get('/api/docs/:file', async (req, reply) => {
        const file = (req.params as { file: string }).file;
        if (file === 'openapi.json' || !/^[A-Za-z0-9._-]+$/.test(file)) throw new Problem('not_found', `No file ${file}.`);
        return send(req, reply, '/' + file);
      });
    },
  };
}

export const apiDocsModule: FcModule = {
  name: 'apidocs',
  register(ctx) {
    const r = apiDocsRoutes(resolve(ctx.cfg.appDir, 'apidocs'));
    ctx.routes(r.api);
    ctx.routes(r.root, { root: true });
  },
};
