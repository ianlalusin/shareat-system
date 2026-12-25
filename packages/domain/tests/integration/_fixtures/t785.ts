import type postgres from 'postgres';
import { toBusinessDate } from '@shareat/core/datetime';
import { quantity } from '../../../src/stock/quantity';
import { moveNow } from '../../../src/stock/transfer-mover';
import { postUsageRecord } from '../../../src/stock/usage';
import { INVENTORY_ACCOUNT_BY_ITEM_KIND } from '../../../src/stock/receipt-posting';
import { cogsCategoryForItemKind } from '../../../src/stock/usage-records';
import { ap475Fixture, asOrg, uid } from './t475-ap';
import { testItemCode } from './item-code';

export const TODAY: string = toBusinessDate();

/** ap475Fixture plus today's month, a Receiving room and a kitchen, and stocked items under seeded cost categories. */
export async function t785Fixture(sql: postgres.Sql, hint: string) {
  const f = await ap475Fixture(sql, hint);
  const [month] = await sql<{ first: string; last: string }[]>`
    select date_trunc('month', ${TODAY}::date)::date::text as first, (date_trunc('month', ${TODAY}::date) + interval '1 month - 1 day')::date::text as last`;
  await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${f.orgId}, ${month!.first}, ${month!.last}, 'open') on conflict do nothing`;
  const [type] = await sql<{ id: string }[]>`insert into location_types (org_id, code, name) values (${f.orgId}, ${uid('STK')}, 'Stockroom') returning id`;
  const room = async (storeId: string, name: string, purpose: 'receiving' | 'normal', role: 'storage' | 'operating', isDefault: boolean) =>
    (await sql<{ id: string }[]>`
      insert into stock_locations (org_id, store_id, code, name, type_id, purpose, role, is_default, created_by)
      values (${f.orgId}, ${storeId}, ${uid('R')}, ${name}, ${type!.id}, ${purpose}, ${role}, ${isDefault}, ${f.adminId}) returning id`)[0]!.id;
  const receivingId = await room(f.storeId, 'Receiving', 'receiving', 'storage', false);
  const kitchenId = await room(f.storeId, 'Kitchen', 'normal', 'operating', true);
  const item = async (name: string, categoryName: string | null, kind = 'raw_material') => {
    const categoryId = categoryName ? await f.category(categoryName) : null;
    return (await sql<{ id: string }[]>`
      insert into items (org_id, code, name, kind, base_unit, expense_category_id, created_by)
      values (${f.orgId}, ${testItemCode()}, ${uid(name)}, ${kind}, ${kind === 'service' ? 'pcs' : 'kg'}, ${categoryId}, ${f.adminId}) returning id`)[0]!.id;
  };
  const porkId = await item('Pork', 'Meat');
  const sidesId = await item('Kimchi', 'Sides');

  /** Net debit per account code for this org. */
  const balances = async (): Promise<Record<string, string>> => {
    const rows = await sql<{ code: string; net: string }[]>`
      select a.code, (sum(l.debit) - sum(l.credit))::text as net
      from journal_lines l join accounts a on a.id = l.account_id where a.org_id = ${f.orgId} group by a.code`;
    return Object.fromEntries(rows.map((r) => [r.code, r.net]));
  };
  const costTotal = async (): Promise<string> =>
    (await sql<{ t: string }[]>`
      select coalesce(sum(l.debit - l.credit), 0)::text as t from journal_lines l join accounts a on a.id = l.account_id
      where a.org_id = ${f.orgId} and a.code like '5%'`)[0]!.t;
  /** The stock-to-ledger tie-out: inventory accounts against open layers. */
  const tieOut = async (): Promise<{ book: string; layers: string }> =>
    (await sql<{ book: string; layers: string }[]>`
      select
        (select coalesce(sum(l.debit) - sum(l.credit), 0)::numeric(16,2)::text from journal_lines l join accounts a on a.id = l.account_id
          where a.org_id = ${f.orgId} and a.code in ('1310','1320','1330')) as book,
        (select coalesce(round(sum(remaining_quantity * unit_cost), 2), 0)::numeric(16,2)::text from stock_layers where org_id = ${f.orgId}) as layers`)[0]!;
  const trialBalance = async (): Promise<string> =>
    (await sql<{ t: string }[]>`
      select coalesce(sum(l.debit) - sum(l.credit), 0)::text as t from journal_lines l join accounts a on a.id = l.account_id where a.org_id = ${f.orgId}`)[0]!.t;

  // Row 621: nothing is used from Receiving, so goods are counted into the kitchen first.
  const use = async (itemId: string, qty: string, from?: string) => {
    const locationId = from ?? kitchenId;
    const res = await asOrg(f.orgId, async (tx) => {
      if (!from) {
        await moveNow(tx, { orgId: f.orgId, storeId: f.storeId, fromLocationId: receivingId, toLocationId: kitchenId, lines: [{ itemId, quantity: quantity(qty) }], actor: { personId: f.adminId }, now: new Date() });
      }
      return postUsageRecord(tx, {
        orgId: f.orgId, storeId: f.storeId, locationId, recordId: crypto.randomUUID(), kind: 'usage', usedOn: TODAY, postedBy: f.adminId,
        lines: [{ lineId: crypto.randomUUID(), itemId, quantity: quantity(qty), inventoryAccount: INVENTORY_ACCOUNT_BY_ITEM_KIND.raw_material!, cogsCategory: cogsCategoryForItemKind('raw_material') }],
      });
    });
    if (!res.ok) throw new Error(res.reason);
    return res;
  };

  const floor = { orgId: f.orgId, personId: f.staffId };
  return { ...f, floor, date: TODAY, receivingId, kitchenId, porkId, sidesId, item, room, balances, costTotal, tieOut, trialBalance, use };
}

export type T785 = Awaited<ReturnType<typeof t785Fixture>>;
