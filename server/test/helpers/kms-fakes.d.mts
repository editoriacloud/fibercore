/** Types for the key-store stand-ins (kms-fakes.mjs). */
import type { KeyObject } from 'node:crypto';
export interface Logged { method: string; path: string; query: Record<string, string>; headers: Record<string, string>; body: string }
export interface Fake { url: string; log: Logged[]; stop(): Promise<void> }
export function fakeGcp(o: { publicKey: KeyObject; clientEmail: string; keyName: string }): Promise<Fake & { failNext(n: number): void }>;
export function fakeAzure(o: { tenantId: string; clientId: string; clientSecret: string; federatedToken: string; identityHeader: string; keyName: string }): Promise<Fake & { rotate(): void }>;
export function fakeAws(o: { keyId: string; creds: { accessKeyId: string; secretAccessKey: string; sessionToken?: string }; verify(headers: Record<string, string>, body: string): boolean }): Promise<Fake>;
