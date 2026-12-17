/**
 * Serves the built web UI (apps/web, copied to dist/public) same-origin
 * (FC-P6-001 §12, FC-P9-001 §3): files are read once at start, text files are
 * gzipped once, hashed assets are cached for a year, every other path that is
 * not an API, health or metrics path gets index.html (SPA fallback).
 */
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { Problem } from './errors.ts';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.map': 'application/json',
};
const COMPRESS = new Set(['.html', '.js', '.mjs', '.css', '.json', '.webmanifest', '.svg', '.txt', '.map']);
const MAX_FILES = 2000;

/** No inline script, no eval; styles only from files (React sets styles through the CSSOM, which CSP allows). */
export const UI_CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; worker-src 'self'; manifest-src 'self'";

/** Browser features the UI may use: the camera (label scanning) and location (field view), nothing else (FC-P9-004). */
export const UI_PERMISSIONS = 'camera=(self), geolocation=(self), microphone=(), payment=(), usb=(), serial=()';

/** The CSP with extra image origins (the configured map tile server, FC-P9-004). */
export function uiCsp(imgOrigins: readonly string[] = []): string {
  return imgOrigins.length ? UI_CSP.replace("img-src 'self' data: blob:", `img-src 'self' data: blob: ${imgOrigins.join(' ')}`) : UI_CSP;
}

interface Asset { body: Buffer; gz: Buffer | null; type: string; etag: string; immutable: boolean }

export function loadAssets(dir: string): Map<string, Asset> {
  const out = new Map<string, Asset>();
  if (!existsSync(dir)) return out;
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) { walk(p); continue; }
      if (out.size >= MAX_FILES) return;
      const ext = extname(name).toLowerCase();
      const body = readFileSync(p);
      const url = '/' + relative(dir, p).split(sep).join('/');
      const gz = COMPRESS.has(ext) && body.length > 1024 ? gzipSync(body, { level: 9 }) : null;
      out.set(url, { body, gz: gz && gz.length < body.length ? gz : null, type: TYPES[ext] ?? 'application/octet-stream',
        etag: `"${createHash('sha256').update(body).digest('base64url').slice(0, 22)}"`, immutable: url.startsWith('/assets/') });
    }
  };
  walk(dir);
  return out;
}

const RESERVED = /^\/(api|health|metrics)(\/|$)/;

export function installWebUi(app: FastifyInstance, dir: string, opts: { imgOrigins?: readonly string[] } = {}) {
  const csp = uiCsp(opts.imgOrigins);
  const assets = loadAssets(dir);
  const fallback: Asset = assets.get('/index.html') ?? {
    body: Buffer.from('<!doctype html><html lang="en"><meta charset="utf-8"><title>FiberCore</title><p>FiberCore is running. The web UI was not built into this artefact (run <code>npm run build</code> at the repository root).</p></html>\n'),
    gz: null, type: 'text/html; charset=utf-8', etag: '"none"', immutable: false,
  };
  const send = (req: FastifyRequest, reply: FastifyReply, a: Asset) => {
    reply.type(a.type).header('etag', a.etag).header('vary', 'accept-encoding');
    reply.header('cache-control', a.immutable ? 'public, max-age=31536000, immutable' : 'no-cache');
    if (a.type.startsWith('text/html')) reply.header('content-security-policy', csp).header('permissions-policy', UI_PERMISSIONS);
    if (req.headers['if-none-match'] === a.etag) return reply.code(304).send();
    const gzipOk = /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''));
    if (a.gz && gzipOk) return reply.header('content-encoding', 'gzip').send(a.gz);
    return reply.send(a.body);
  };
  const handler = async (req: FastifyRequest, reply: FastifyReply) => {
    let path: string;
    try { path = decodeURIComponent(req.url.split('?')[0]!); } catch { throw new Problem('not_found', 'Malformed path.'); }
    if (RESERVED.test(path)) throw new Problem('not_found', `No route for ${req.method} ${path}.`);
    const a = assets.get(path);
    if (a && path !== '/index.html') return send(req, reply, a);
    // A missing hashed asset is a real 404 (an old tab after a deploy), never index.html.
    if (path.startsWith('/assets/') || extname(path) !== '') throw new Problem('not_found', `No file ${path}.`);
    return send(req, reply, fallback);
  };
  app.get('/', handler);
  app.get('/*', handler);
  return { files: assets.size, built: assets.has('/index.html') };
}
