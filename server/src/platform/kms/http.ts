/** HTTP for the key-store adapters: JSON in and out, a timeout, and errors that say what to fix without echoing a credential. */

export class KmsError extends Error {
  /** True when trying again may work: the network, 429, 5xx. */
  readonly retryable: boolean;
  constructor(message: string, retryable: boolean) { super(message); this.name = 'KmsError'; this.retryable = retryable; }
}

export interface Reply { status: number; body: any; text: string }

export async function request(url: string, init: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number; what: string }): Promise<Reply> {
  let r: Response;
  try {
    r = await fetch(url, { method: init.method ?? 'POST', headers: init.headers, body: init.body, signal: AbortSignal.timeout(init.timeoutMs ?? 10_000), redirect: 'error' });
  } catch (e) {
    const cause = (e as { cause?: { code?: string; message?: string } }).cause;
    throw new KmsError(`${init.what}: ${new URL(url).host} could not be reached (${cause?.code ?? cause?.message ?? (e as Error).message}).`, true);
  }
  const text = await r.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* XML or plain text: kept in `text` */ }
  return { status: r.status, body, text };
}

/** Throws unless 2xx, with the service's own reason (Vault `errors`, AWS `message`, Google and Azure `error`). */
export function ok(r: Reply, what: string): any {
  if (r.status >= 200 && r.status < 300) return r.body;
  const b = r.body ?? {};
  const reason = (Array.isArray(b.errors) ? b.errors.join('; ') : null) ?? b.message ?? b.Message ?? b.error?.message ?? b.error_description
    ?? (typeof b.error === 'string' ? b.error : null) ?? (/<Message>([^<]*)<\/Message>/.exec(r.text)?.[1]) ?? r.text.slice(0, 200);
  const type = b.__type ? ` ${String(b.__type).split('#').pop()}` : '';
  throw new KmsError(`${what}: HTTP ${r.status}${type}: ${String(reason).replace(/\s+/g, ' ').trim()}`, r.status === 429 || r.status >= 500);
}

export const form = (o: Record<string, string>) => new URLSearchParams(o).toString();
export const b64url = (b: Buffer) => b.toString('base64url');

/** Wraps and unwraps the master key; the wrapped form is opaque text without the `kms:` prefix. */
export interface KeyWrapper {
  wrap(key: Buffer): Promise<string>;
  unwrap(wrapped: string): Promise<Buffer>;
}

/** Reads a variable (and NAME_FILE) the way the configuration does. */
export type Read = { str(name: string): string | null; secret(name: string): string | null };

/** An HTTPS URL, or http to this machine (a local Vault agent, a test). */
export function endpointProblem(name: string, url: string): string | null {
  let u: URL;
  try { u = new URL(url); } catch { return `${name} must be an absolute URL (got "${url}").`; }
  if (u.protocol === 'https:') return null;
  if (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) return null;
  return `${name} must use https:// (http:// is accepted only for localhost).`;
}
