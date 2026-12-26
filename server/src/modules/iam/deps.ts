import type { Keyring } from '../../platform/crypto.ts';
import type { Database } from '../../platform/db.ts';
import type { Cursors } from '../../platform/pagination.ts';
import type { AuthService } from './auth.ts';
import type { Authenticator } from './authenticator.ts';
import type { Hasher } from './passwords.ts';
import type { SigningKeys } from './tokens.ts';
import type { SsoService } from './sso.ts';

/** Everything the IAM routes need, built once in the module's register(). */
export interface IamDeps {
  readonly db: Database;
  readonly auth: AuthService;
  readonly authn: Authenticator;
  readonly keys: SigningKeys;
  readonly hasher: Hasher;
  readonly cursors: Cursors;
  readonly master: Keyring;
  readonly secureCookies: boolean;
  readonly issuerName: string;
  readonly limits: { readonly loginPerMinute: number };
  /** Single sign-on through OpenID Connect (FC-P10-011). */
  readonly sso: SsoService;
  /** HMAC(master, installation id): proves server access during first-run setup. */
  readonly setupToken: () => Promise<string>;
}
