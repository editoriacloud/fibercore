/** Live state does not change an OLT's or ONU's version (FC-P10-008, migration 320). */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from 'kysely';
import { needsDb, resetDatabase, openDb, createTenant } from './helpers/db.ts';
import type { Database } from '../src/platform/db.ts';

let db: Database; let T: string;
before(async () => { if (needsDb.skip) return; await resetDatabase(); db = openDb(1); T = await createTenant(db, 'versions'); });
after(async () => { await db?.close(); });

test('polls and state changes keep the version; edits and real changes bump it', needsDb, async () => {
  await db.tenant(T, async (tx) => {
    const run = (q: ReturnType<typeof sql>) => q.execute(tx);
    const ver = async (table: 'olt' | 'onu', id: string) => (await sql<{ version: number; updated_at: Date }>`SELECT version, updated_at FROM ${sql.table(`inv.${table}`)} WHERE id = ${id}`.execute(tx)).rows[0]!;
    const olt = (await sql<{ id: string }>`INSERT INTO inv.olt (tenant_id, name, mgmt_host) VALUES (${T}, 'V-1', '192.0.2.9') RETURNING id`.execute(tx)).rows[0]!.id;
    const port = (await sql<{ id: string }>`INSERT INTO inv.olt_port (tenant_id, olt_id, kind, technology, slot, port, name) VALUES (${T}, ${olt}, 'pon', 'gpon', 1, 0, '1/0') RETURNING id`.execute(tx)).rows[0]!.id;
    const onu = (await sql<{ id: string }>`INSERT INTO inv.onu (tenant_id, olt_id, pon_port_id, onu_index, loid) VALUES (${T}, ${olt}, ${port}, 0, 'v0') RETURNING id`.execute(tx)).rows[0]!.id;
    const o0 = await ver('olt', olt); const u0 = await ver('onu', onu);
    // What polls write.
    await run(sql`UPDATE inv.olt SET reachability = 'reachable', reachability_changed_at = now(), last_seen_at = now() WHERE id = ${olt}`);
    await run(sql`UPDATE inv.olt SET last_inventory_sync_at = now(), last_backup_at = now(), version = version + 1, updated_at = now() WHERE id = ${olt}`);
    await run(sql`UPDATE inv.onu SET oper_state = 'los', oper_state_changed_at = now(), last_down_cause = 'los', last_offline_at = now() WHERE id = ${onu}`);
    assert.deepEqual(await ver('olt', olt), o0, 'live state and an explicit bump with nothing else changed keep the OLT version');
    assert.deepEqual(await ver('onu', onu), u0, 'an ONU state change keeps its version');
    // What edits and syncs that find something new write.
    await run(sql`UPDATE inv.olt SET name = 'V-2', last_seen_at = now() WHERE id = ${olt}`);
    await run(sql`UPDATE inv.olt SET firmware_version = 'V800R021' WHERE id = ${olt}`);
    await run(sql`UPDATE inv.onu SET description = 'Shop 4' WHERE id = ${onu}`);
    assert.equal((await ver('olt', olt)).version, o0.version + 2);
    assert.equal((await ver('onu', onu)).version, u0.version + 1);
  });
});
