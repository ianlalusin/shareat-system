/**
 * DEF-1078 — concurrency guard for the clock PIN door (T-761 `runChargedPinLookups`).
 *
 * When `tx === null`, each wrong-PIN bucket charge runs in its own short committed transaction,
 * so firing many wrong clock PINs at once against a small connection pool (e.g. CI's `max = 4`)
 * must never stall waiting for nested outer transactions to release connections.
 *
 * Test only — no production code change.
 */
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';
import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';

config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - name must contain "_test".`);

// Mirror CI's small pool before importing @shareat/db so any re-introduced nested connection hold stalls immediately.
process.env.DATABASE_POOL_MAX ??= '4';

import { closeDb, transaction } from '@shareat/db';
import { AuthenticationError, verifyClockPasscode } from '@shareat/auth';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

const sql = postgres(url, { max: 2 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

const uid = (p: string) => `${p}-${uniqueStamp()}-${Math.random().toString(36).slice(2, 7)}`;

describe('DEF-1078 — concurrent wrong clock PINs do not stall the database pool', () => {
  it('12 simultaneous wrong clock PINs across distinct IDs all settle within 15s and leave the pool responsive', async () => {
    const [org] = await sql<{ id: string }[]>`
      insert into organizations (name, code) values (${uid('DEF1078')}, ${uid('def1078')}) returning id`;
    const [store] = await sql<{ id: string }[]>`
      insert into stores (org_id, code, name) values (${org!.id}, ${uid('ST')}, 'Clock Store') returning id`;
    const terminalId = crypto.randomUUID();

    const wrongTries = Array.from({ length: 12 }, (_, i) =>
      verifyClockPasscode(null, {
        orgId: org!.id,
        storeId: store!.id,
        terminalId,
        employeeId: String(i + 1),
        passcode: '947281',
      }),
    );

    const timeout = new Promise<never>((_resolve, reject) =>
      setTimeout(() => reject(new Error('DEF-1078: connection pool stalled under concurrent wrong clock PINs')), 15_000),
    );
    const settled = await Promise.race([Promise.allSettled(wrongTries), timeout]);

    expect(settled).toHaveLength(12);
    for (const r of settled) {
      expect(r.status).toBe('rejected');
      if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(AuthenticationError);
    }

    // Pool must remain immediately usable afterwards.
    const probe = await transaction((tx) => tx.execute(dsql`select 1 as ok`));
    expect(probe).toHaveLength(1);
  }, 20_000);
});
