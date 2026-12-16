/**
 * Deny by default (FR-IAM-014). Every route under /api/v1 must declare
 * `config.permission` (a catalogue permission, `authenticated` or `public`);
 * a route without one stops the server from starting, so a forgotten check
 * can never ship. Every request to such a route is authenticated and
 * authorized before its handler runs.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Problem } from '../../platform/errors.ts';
import { isPermission, type RouteAccess } from './permissions.ts';
import type { Principal } from './grants.ts';
import { Authenticator } from './authenticator.ts';

declare module 'fastify' {
  interface FastifyContextConfig {
    permission?: RouteAccess;
    /** Reachable by a restricted session (MFA enrolment / password change). */
    allowRestricted?: boolean;
  }
  interface FastifyRequest { principal: Principal | null }
}

export function principalOf(req: FastifyRequest): Principal {
  if (!req.principal) throw new Problem('unauthenticated');
  return req.principal;
}

export function installGuard(app: FastifyInstance, auth: Authenticator) {
  app.decorateRequest('principal', null);
  app.addHook('onRoute', (route) => {
    if (!route.url.startsWith('/api/v1/')) return;
    const p = (route.config as { permission?: string } | undefined)?.permission;
    if (p === 'public' || p === 'authenticated' || (p && isPermission(p))) return;
    throw new Error(`route ${route.method} ${route.url} declares no valid permission (config.permission = ${String(p)}); every API route must (FR-IAM-014)`);
  });
  app.addHook('preValidation', async (req) => {
    const cfg = req.routeOptions.config as { permission?: RouteAccess; allowRestricted?: boolean } | undefined;
    const need = cfg?.permission;
    if (!need || need === 'public') return;
    const cred = Authenticator.credential(req.headers);
    if (!cred) throw new Problem('unauthenticated', 'Send a bearer token or an API key.');
    const p = await auth.authenticate(cred, req.ip ?? null);
    req.principal = p;
    if (p.restrict && !cfg?.allowRestricted) {
      // 403, not 401: the credential is good, so clients must not loop on refresh.
      if (p.restrict === 'mfa_enrolment') throw new Problem('permission_denied', 'Set up two-step verification to continue.', { action: 'enrol_totp' });
      throw new Problem('permission_denied', 'Change your password to continue.', { action: 'change_password' });
    }
    if (need !== 'authenticated' && !p.grants.can(need)) throw new Problem('permission_denied', `This needs the ${need} permission.`, { permission: need });
  });
}
