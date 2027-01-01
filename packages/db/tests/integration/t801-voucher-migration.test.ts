/**
 * T-801 - migration 0375's two data blocks: an old-shape batch (menu_item_id only) gets its one item, and every organisation gets the two starter templates.
 * Each block runs as the migration role in a transaction that is ALWAYS rolled back.
 */
import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);

const sql = postgres(url, { max: 4 });
afterAll(async () => {
  await sql.end({ timeout: 5 });
});

type Tx = postgres.TransactionSql;
class Rollback extends Error {}
const MIGRATION = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', 'migrations', '0375_t801_voucher_kinds_terms.sql');

function block(name: string): string {
  const text = readFileSync(MIGRATION, 'utf8');
  const begin = text.indexOf(`-- ${name}:begin`);
  const end = text.indexOf(`-- ${name}:end`);
  expect(begin).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(begin);
  return text.slice(begin, end).replace(/-->\s*statement-breakpoint/g, '');
}

async function rolledBack(fn: (t: Tx) => Promise<void>): Promise<void> {
  try {
    await sql.begin(async (t) => {
      await fn(t);
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}

async function orgWithBatch(t: Tx) {
  const code = `t801-${uniqueStamp()}`;
  const [org] = await t<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  const [p] = await t<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, 'Olive') returning id`;
  const [cat] = await t<{ id: string }[]>`insert into menu_categories (org_id, name, sort_order, status, created_by) values (${orgId}, 'Food', 0, 'active', ${p!.id}) returning id`;
  const [item] = await t<{ id: string }[]>`insert into menu_items (org_id, category_id, name, item_type, sold_a_la_carte, sold_in_package_session, diner_orderable, sort_order, status, created_by) values (${orgId}, ${cat!.id}, 'Item A', 'a_la_carte', true, true, false, 0, 'active', ${p!.id}) returning id`;
  const [batch] = await t<{ id: string; gives: string }[]>`
    insert into voucher_batches (org_id, reason, name, menu_item_id, expires_at, issued_by) values (${orgId}, 'promo', 'Old', ${item!.id}, now() + interval '1 day', ${p!.id}) returning id, gives`;
  await t`insert into vouchers (org_id, batch_id, code) values (${orgId}, ${batch!.id}, 'ABCDEFGH')`;
  return { orgId, itemId: item!.id, batch: batch! };
}

describe('0375', () => {
  it('an old-shape batch is "items" and gets its one item with qty 1, once; its codes stay [kills: no backfill; a second run doubling it]', async () => {
    await rolledBack(async (t) => {
      const o = await orgWithBatch(t);
      expect(o.batch.gives).toBe('items');
      await t.unsafe(block('B0375'));
      await t.unsafe(block('B0375'));
      expect(await t`select line_no, menu_item_id, qty from voucher_batch_items where batch_id = ${o.batch.id}`).toEqual([{ line_no: 1, menu_item_id: o.itemId, qty: 1 }]);
      expect(await t`select status from vouchers where batch_id = ${o.batch.id}`).toEqual([{ status: 'active' }]);
    });
  });

  it('every organisation gets Promo and Complaint, each line on its own row, once', async () => {
    await rolledBack(async (t) => {
      const o = await orgWithBatch(t);
      await t.unsafe(block('B0375T'));
      await t.unsafe(block('B0375T'));
      const rows = await t<{ name: string; body: string }[]>`select name, body from voucher_terms_templates where org_id = ${o.orgId} order by name desc`;
      expect(rows.map((r) => r.name)).toEqual(['Promo', 'Complaint']);
      expect(rows[0]!.body.split('\n')).toEqual(['Use once, until {last day}.', 'Minimum bill: {minimum}.', 'One voucher per bill.', 'Not valid with a senior or PWD discount.', 'Cannot be changed to cash.']);
      expect(rows[1]!.body.split('\n')).toEqual(['With our apology. Use once, until {last day}.', 'One voucher per bill.', 'Cannot be changed to cash.']);
    });
  });
});
