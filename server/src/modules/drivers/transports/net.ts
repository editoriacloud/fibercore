/** Where the runtime may connect: the inventory host check, repeated on the resolved address (FC-P8-004 D74). */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { deviceHostProblem } from '../../inventory/index.ts';
import { DriverError } from '../sdk.ts';

export async function resolveDevice(host: string): Promise<string> {
  const allowed = (process.env.FC_DEVICE_HOST_ALLOW ?? '').split(',').map((s) => s.trim()).includes(host);
  const why = deviceHostProblem(host);
  if (why) throw new DriverError('invalid_parameter', `Refusing to connect to ${host}: ${why}.`, { retryable: false });
  if (isIP(host.replace(/^\[|\]$/g, ''))) return host.replace(/^\[|\]$/g, '');
  let ip: string;
  try { ip = (await lookup(host)).address; } catch (e) { throw new DriverError('device_unreachable', `Cannot resolve ${host}: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`); }
  if (!allowed) { const w = deviceHostProblem(ip); if (w) throw new DriverError('invalid_parameter', `Refusing to connect to ${host} (${ip}): ${w}.`, { retryable: false }); }
  return ip;
}
