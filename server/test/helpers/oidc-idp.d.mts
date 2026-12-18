/** Types for the test OpenID Connect provider (oidc-idp.mjs). */
export interface Identity {
  sub?: string; email?: string; email_verified?: boolean; name?: string; groups?: string[]; amr?: string[];
  [claim: string]: unknown;
  error?: string; tamper?: boolean; userinfoOnly?: string[]; claims?: Record<string, unknown>;
}
export interface TestIdp {
  issuer: string;
  log: string[];
  next(id: Identity): void;
  always(id: Identity | null): void;
  rotate(): void;
  stop(): Promise<void>;
}
export function startIdp(o: { clientId: string; clientSecret?: string | null; port?: number; alg?: 'RS256' | 'ES256'; authMethods?: string[] }): Promise<TestIdp>;
