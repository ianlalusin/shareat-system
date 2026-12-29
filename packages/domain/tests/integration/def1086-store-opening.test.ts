import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
/**
 * DEF-1086 - a store that joins the books later posts its own opening balances.
 *
 * NOT RUN in the build environment (no TEST_DATABASE_URL available there); every inserted row
 * matches the table CHECK constraints and uses real domain calls.
 */
import { config } from 'dotenv';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';

config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
}

import { AuthorizationError } from '@shareat/auth';
import { closeDb, withOrgPrincipal, type Tx } from '@shareat/db';
import { addStoreOpeningFigure, postStoreOpeningBalances } from '../../src/cutover';
import { seedChartOfAccounts } from '../../../db/seed/chart-of-accounts';
import { uniqueStamp36 } from '../../../../tests/helpers/unique-id';

const sql = postgres(url, { max: 4 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

let seq = 0;
const uid = (h: string) => `${h}-${uniqueStamp36()}${++seq}`;
const asOrg = <T>(orgId: string, fn: (tx: Tx) => Promise<T>) => withOrgPrincipal(orgId, fn);

async function setupCompanyWithOpenBooks() {
  const code = uid('def1086');
  const [o] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = o!.id;
  await seedChartOfAccounts(sql, orgId);
  await sql`
    insert into fiscal_periods (org_id, starts_on, ends_on, status)
    values (${orgId}, '2025-12-01', '2025-12-31', 'closed'), (${orgId}, '2026-01-01', '2026-01-31', 'open'), (${orgId}, '2026-02-01', '2026-02-28', 'open')`;
  const [sA] = await sql<{ id: string }[]>`insert into stores (org_id, code, name, opening_date) values (${orgId}, ${uid('A')}, 'Store A', '2026-01-01') returning id`;
  const [sB] = await sql<{ id: string }[]>`insert into stores (org_id, code, name, opening_date) values (${orgId}, ${uid('B')}, 'Store B', '2026-02-01') returning id`;
  const [adminRow] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, 'Admin') returning id`;
  const [staffRow] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, 'Staff') returning id`;
  const adminId = adminRow!.id;
  const staffId = staffRow!.id;
  await sql`insert into person_roles (person_id, org_id, role) values (${adminId}, ${orgId}, 'admin'), (${staffId}, ${orgId}, 'staff')`;
  await sql`insert into person_store_scope (person_id, store_id, source) values (${adminId}, ${sA!.id}, 'manual'), (${adminId}, ${sB!.id}, 'manual'), (${staffId}, ${sB!.id}, 'manual')`;
  const [sup] = await sql<{ id: string }[]>`insert into suppliers (org_id, name, created_by) values (${orgId}, 'Test Supplier', ${adminId}) returning id`;

  // Store A already has a posted company opening on 2026-01-01.
  const [jan] = await sql<{ id: string }[]>`select id from fiscal_periods where org_id = ${orgId} and starts_on = '2026-01-01'`;
  const [cashAcct] = await sql<{ id: string }[]>`select id from accounts where org_id = ${orgId} and code = '1110'`;
  const [eqAcct] = await sql<{ id: string }[]>`select id from accounts where org_id = ${orgId} and code = '3900'`;
  const [apAcct] = await sql<{ id: string }[]>`select id from accounts where org_id = ${orgId} and code = '2110'`;
  await sql.begin(async (tx) => {
    const [e1] = await tx<{ id: string }[]>`
      insert into journal_entries (org_id, entry_date, period_id, source_type, source_id, status)
      values (${orgId}, '2026-01-01', ${jan!.id}, 'opening_balance', ${uid('oa1')}, 'draft') returning id`;
    await tx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit) values (${e1!.id}, 1, ${cashAcct!.id}, ${sA!.id}, '10000.00', '0'), (${e1!.id}, 2, ${eqAcct!.id}, ${sA!.id}, '0', '10000.00')`;
    await tx`update journal_entries set status = 'posted', posted_at = now(), posted_by = ${adminId} where id = ${e1!.id}`;

    const [e2] = await tx<{ id: string }[]>`
      insert into journal_entries (org_id, entry_date, period_id, source_type, source_id, status)
      values (${orgId}, '2026-01-01', ${jan!.id}, 'opening_balance', ${uid('oa2')}, 'draft') returning id`;
    await tx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit, party_type, party_id) values (${e2!.id}, 1, ${eqAcct!.id}, ${sA!.id}, '10000.00', '0', null, null), (${e2!.id}, 2, ${apAcct!.id}, ${sA!.id}, '0', '10000.00', 'supplier', ${sup!.id})`;
    await tx`update journal_entries set status = 'posted', posted_at = now(), posted_by = ${adminId} where id = ${e2!.id}`;
  });

  return { orgId, storeA: sA!.id, storeB: sB!.id, supplierId: sup!.id, admin: { orgId, personId: adminId }, staff: { orgId, personId: staffId } };
}

describe('DEF-1086 per-store opening balances', () => {
  it('refuses Store A (already posted), wrong role, closed period, and company-wide accounts', async () => {
    const f = await setupCompanyWithOpenBooks();

    await expect(
      asOrg(f.orgId, (tx) =>
        addStoreOpeningFigure(tx, f.staff, { storeId: f.storeB, accountCode: '1110', direction: 'debit', amount: '5000.00', entryDate: '2026-02-01' }),
      ),
    ).rejects.toBeInstanceOf(AuthorizationError);

    await expect(
      asOrg(f.orgId, (tx) =>
        addStoreOpeningFigure(tx, f.admin, { storeId: f.storeA, accountCode: '1110', direction: 'debit', amount: '5000.00', entryDate: '2026-02-01' }),
      ),
    ).rejects.toThrow(/already has a posted opening/i);

    await expect(
      asOrg(f.orgId, (tx) =>
        addStoreOpeningFigure(tx, f.admin, { storeId: f.storeB, accountCode: '3300', direction: 'credit', amount: '5000.00', entryDate: '2026-02-01' }),
      ),
    ).rejects.toThrow(/store's own/i);

    await expect(
      asOrg(f.orgId, (tx) =>
        addStoreOpeningFigure(tx, f.admin, { storeId: f.storeB, accountCode: '1110', direction: 'debit', amount: '5000.00', entryDate: '2025-12-15' }),
      ),
    ).rejects.toThrow(/closed|open/i);
  });

  it('posts Store B balanced opening once even under concurrent Post presses, leaving audit row', async () => {
    const f = await setupCompanyWithOpenBooks();
    await asOrg(f.orgId, (tx) =>
      addStoreOpeningFigure(tx, f.admin, { storeId: f.storeB, accountCode: '1110', direction: 'debit', amount: '20000.00', entryDate: '2026-02-01' }),
    );
    // Unbalanced post must refuse.
    await expect(
      asOrg(f.orgId, (tx) => postStoreOpeningBalances(tx, f.admin, { storeId: f.storeB, entryDate: '2026-02-01' })),
    ).rejects.toThrow(/3900|opening balance equity/i);

    await asOrg(f.orgId, (tx) =>
      addStoreOpeningFigure(tx, f.admin, {
        storeId: f.storeB,
        accountCode: '2110',
        direction: 'credit',
        amount: '20000.00',
        partyType: 'supplier',
        partyId: f.supplierId,
        entryDate: '2026-02-01',
      }),
    );

    const results = await Promise.allSettled([
      asOrg(f.orgId, (tx) => postStoreOpeningBalances(tx, f.admin, { storeId: f.storeB, entryDate: '2026-02-01' })),
      asOrg(f.orgId, (tx) => postStoreOpeningBalances(tx, f.admin, { storeId: f.storeB, entryDate: '2026-02-01' })),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(fulfilled, `rejections: ${rejected.map((r) => String(r.reason)).join(' | ')}`).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const [aud] = await sql<{ action: string; store_id: string | null; entity_id: string | null }[]>`
      select action, store_id, entity_id from audit_log where org_id = ${f.orgId} and action = 'cutover.opening_entry' and entity_id = ${f.storeB}`;
    expect(aud).toEqual({ action: 'cutover.opening_entry', store_id: null, entity_id: f.storeB });
  });
});
