import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';

/**
 * T-663 S-05 / S-01 rest - the publisher's failure path has an attempt cap: a transient failure is retried until the cap, a deterministic one (Firebase not configured) is final at once,
 * a row past the cap is not claimed again but IS counted (`exhausted`), so the job cannot read green over a stuck queue.
 */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} — name must contain "_test".`);

import { APP_ROLE, mirrorOutboxRepo, transaction, type Tx } from '@shareat/db';
import { drainOutbox, type MirrorDriver } from '@shareat/domain';

const sql = postgres(url, { max: 3 });
let seq = 0;
const uid = (p: string) => `${p}-${Date.now()}-${++seq}`;

async function asOrg<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return transaction(async (tx) => {
    await tx.execute(dsql.raw(`set local role ${APP_ROLE}`));
    await tx.execute(dsql`select set_config('app.principal_kind', 'staff', true)`);
    await tx.execute(dsql`select set_config('app.org_id', ${orgId}, true)`);
    return fn(tx);
  });
}

async function fixture() {
  const code = uid('cap');
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const [store] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${org!.id}, ${uid('c')}, 'S') returning id`;
  // An 'attendance_config' row whose source exists is not needed: a credential row whose source is missing is "skipped"; use a roster row that has no employment too, then force the driver to fail via the document path below.
  return { orgId: org!.id, storeId: store!.id };
}

async function addRow(orgId: string, storeId: string, attempts: number): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    insert into mirror_outbox (org_id, store_id, entity, entity_id, op, src_version, attempts)
    values (${orgId}, ${storeId}, 'roster', gen_random_uuid(), 'delete', nextval('mirror_version_seq'), ${attempts}) returning id::text as id`;
  return row!.id;
}
const attemptsOf = async (id: string) => (await sql<{ attempts: number }[]>`select attempts from mirror_outbox where id = ${id}::bigint`)[0]!.attempts;

const failing = (message: string): MirrorDriver => ({
  async publish() {
    throw new Error(message);
  },
} as unknown as MirrorDriver);

describe('drainOutbox attempt cap', () => {
  it('a network-style failure rises one attempt per run and is final only at the cap', async () => {
    const { orgId, storeId } = await fixture();
    const id = await addRow(orgId, storeId, 0);
    const r = await asOrg(orgId, (tx) => drainOutbox(tx, failing('socket hang up')));
    expect(r.failed).toBe(1);
    expect(await attemptsOf(id)).toBe(1);
    expect(r.exhausted).toBe(0);
  });
  it('a deterministic failure (not configured) goes straight to the cap and is counted exhausted', async () => {
    const { orgId, storeId } = await fixture();
    const id = await addRow(orgId, storeId, 0);
    const r = await asOrg(orgId, (tx) => drainOutbox(tx, failing('No Firebase service account configured. Set FIREBASE_SERVICE_ACCOUNT_KEY_FILE')));
    expect(await attemptsOf(id)).toBe(mirrorOutboxRepo.MAX_PUBLISH_ATTEMPTS);
    expect(r.exhausted).toBe(1);
  });
  it('a row at the cap is not claimed again (no driver call) but is still counted exhausted', async () => {
    const { orgId, storeId } = await fixture();
    await addRow(orgId, storeId, mirrorOutboxRepo.MAX_PUBLISH_ATTEMPTS);
    let calls = 0;
    const driver = { async publish() { calls++; } } as unknown as MirrorDriver;
    const r = await asOrg(orgId, (tx) => drainOutbox(tx, driver));
    expect(r.seen).toBe(0);
    expect(calls).toBe(0);
    expect(r.exhausted).toBe(1);
  });
  it('the fourth failure reaches the cap on the fifth: exhausted rises when attempts hits the cap', async () => {
    const { orgId, storeId } = await fixture();
    const id = await addRow(orgId, storeId, mirrorOutboxRepo.MAX_PUBLISH_ATTEMPTS - 1);
    const r = await asOrg(orgId, (tx) => drainOutbox(tx, failing('socket hang up')));
    expect(await attemptsOf(id)).toBe(mirrorOutboxRepo.MAX_PUBLISH_ATTEMPTS);
    expect(r.exhausted).toBe(1);
  });
});
