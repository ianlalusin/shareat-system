/**
 * T-728 S2 - the maker's barcode on an item. Real Postgres, any `*_test` database.
 * Contract: set / change / clear through `saveItem` (the item's one save) and `setItemBarcode`; blank clears; shape refused in words;
 * a duplicate (ignoring case) is refused naming the other item; two items with no barcode are fine; an audit row `item.barcode_set` is
 * written only when it changed; a person without `manage_items` is refused; a stale form (someone else changed it) is refused whole.
 * Database backstops: items_barcode_shape_check, items_org_barcode_key.
 */
import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { config } from 'dotenv';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';

import { AuthorizationError, type Actor } from '@shareat/auth';
import { APP_ROLE, transaction, type Tx } from '@shareat/db';
import { itemsRepo } from '@shareat/db';
import { fieldOfRefusal, saveItem, setItemBarcode } from '@shareat/domain';
import { uniqueStamp36 } from '../../../../tests/helpers/unique-id';

config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error('Refusing to run: database name must contain "_test".');
const sql = postgres(url, { max: 4 });
afterAll(async () => {
  await sql.end({ timeout: 5 });
});

let seq = 0;
const uid = (p: string) => `${p}-${uniqueStamp36()}-${++seq}`;
const code = ((s) => () => `${((s + ++seq * 7919) % 36 ** 4).toString(36).toUpperCase().padStart(4, '0')}-001`)(Math.floor(Math.random() * 36 ** 4));

async function asOrg<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return transaction(async (tx) => {
    await tx.execute(dsql.raw(`set local role ${APP_ROLE}`));
    await tx.execute(dsql`select set_config('app.principal_kind', 'staff', true)`);
    await tx.execute(dsql`select set_config('app.org_id', ${orgId}, true)`);
    return fn(tx);
  });
}

async function world(hint: string) {
  const c = uid(hint);
  const [o] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${c}`}, ${c}) returning id`;
  const orgId = o!.id;
  const [store] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid('s')}, 'Store') returning id`;
  const person = async (name: string, role: string): Promise<Actor> => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${store!.id})`;
    return { personId: p!.id, orgId };
  };
  const admin = await person('Admin', 'admin');
  const staff = await person('Staff', 'staff');
  const item = async (name: string, barcode: string | null = null) =>
    (await sql<{ id: string }[]>`
      insert into items (org_id, code, name, kind, base_unit, created_by, barcode)
      values (${orgId}, ${code()}, ${name}, 'supply', 'pcs', ${admin.personId}, ${barcode}) returning id`)[0]!.id;
  return { orgId, admin, staff, item };
}
const barcodeOf = async (id: string) => (await sql<{ barcode: string | null }[]>`select barcode from items where id = ${id}`)[0]!.barcode;
const auditCount = async (orgId: string) => Number((await sql<{ n: string }[]>`select count(*) as n from audit_log where org_id = ${orgId} and action = 'item.barcode_set'`)[0]!.n);
/** The failure as a person sees it: the sentence (a refusal's `userMessage`), the control it names, and the raw error. */
const failure = (fn: () => Promise<unknown>) =>
  fn().then(
    () => null,
    (e: unknown) => {
      const { field, error } = fieldOfRefusal(e);
      return { message: (error as { userMessage?: string }).userMessage ?? (error as Error).message, field, error };
    },
  );

describe('T-728 S2 - item barcode, domain', () => {
  it('sets, changes and clears a barcode; trims it; blank clears; one audit row per real change', async () => {
    const w = await world('bc-set');
    const id = await w.item('Coke 1.5L');
    await asOrg(w.orgId, (tx) => setItemBarcode(tx, w.admin, { itemId: id, barcode: '  4800016644221 ' }));
    expect(await barcodeOf(id)).toBe('4800016644221');
    expect(await auditCount(w.orgId)).toBe(1);
    // same value, other case: nothing to change, no second audit row
    const again = await asOrg(w.orgId, (tx) => setItemBarcode(tx, w.admin, { itemId: id, barcode: '4800016644221' }));
    expect(again.changed).toBe(false);
    expect(await auditCount(w.orgId)).toBe(1);
    await asOrg(w.orgId, (tx) => setItemBarcode(tx, w.admin, { itemId: id, barcode: 'ab-12.34' }));
    expect(await barcodeOf(id)).toBe('ab-12.34');
    await asOrg(w.orgId, (tx) => setItemBarcode(tx, w.admin, { itemId: id, barcode: '   ' }));
    expect(await barcodeOf(id)).toBeNull();
    expect(await auditCount(w.orgId)).toBe(3);
  });

  it('refuses a bad shape in words, and the database refuses it too', async () => {
    const w = await world('bc-shape');
    const id = await w.item('Pepsi');
    for (const bad of ['123', 'has space 1234', 'x'.repeat(65), 'semi;colon1']) {
      const err = await failure(() => asOrg(w.orgId, (tx) => setItemBarcode(tx, w.admin, { itemId: id, barcode: bad })));
      expect(err?.message, bad).toMatch(/4 to 64 letters, digits, dots or dashes/);
    }
    expect(await barcodeOf(id)).toBeNull();
    const named = await failure(() => asOrg(w.orgId, (tx) => saveItem(tx, w.admin, { itemId: id, barcode: '123' })));
    expect(named?.field).toBe('barcode');
    const db = await failure(() => sql`update items set barcode = 'ab' where id = ${id}`);
    expect((db?.error as { constraint_name?: string } | undefined)?.constraint_name).toBe('items_barcode_shape_check');
  });

  it('a duplicate (any case) is refused naming the other item; two items with no barcode are fine; the index is the backstop', async () => {
    const w = await world('bc-dup');
    const a = await w.item('Coke 1.5L', '4800016644221');
    const b = await w.item('Sprite 1.5L');
    await w.item('Royal 1.5L'); // a second item with no barcode: no clash
    const aCode = (await sql<{ code: string }[]>`select code from items where id = ${a}`)[0]!.code;
    const err = await failure(() => asOrg(w.orgId, (tx) => saveItem(tx, w.admin, { itemId: b, barcode: '4800016644221' })));
    expect(err?.message).toBe(`Barcode 4800016644221 is already on Coke 1.5L (${aCode}).`);
    await asOrg(w.orgId, (tx) => saveItem(tx, w.admin, { itemId: a, barcode: 'ABC-1234' }));
    const upper = await failure(() => asOrg(w.orgId, (tx) => saveItem(tx, w.admin, { itemId: b, barcode: 'abc-1234' })));
    expect(upper?.message).toMatch(/^Barcode abc-1234 is already on Coke 1\.5L/);
    const db = await failure(() => sql`update items set barcode = 'abc-1234' where id = ${b}`);
    expect((db?.error as { constraint_name?: string } | undefined)?.constraint_name).toBe('items_org_barcode_key');
    // another org may reuse the same barcode
    const other = await world('bc-dup-other');
    const o = await other.item('Coke 1.5L', 'ABC-1234');
    expect(await barcodeOf(o)).toBe('ABC-1234');
  });

  it('a person without manage_items is refused; a stale form is refused whole and writes nothing', async () => {
    const w = await world('bc-gate');
    const id = await w.item('Coke 1.5L', '1111-2222');
    const denied = await failure(() => asOrg(w.orgId, (tx) => setItemBarcode(tx, w.staff, { itemId: id, barcode: '9999-8888' })));
    expect(denied?.error).toBeInstanceOf(AuthorizationError);
    // the form was opened showing 1111-2222; someone changed it to 3333-4444; this person now changes it to 5555-6666
    await sql`update items set barcode = '3333-4444' where id = ${id}`;
    const stale = await failure(() => asOrg(w.orgId, (tx) => saveItem(tx, w.admin, { itemId: id, barcode: '5555-6666', opened: { barcode: '1111-2222' } })));
    expect(stale?.message).toMatch(/Someone else changed/);
    expect(await barcodeOf(id)).toBe('3333-4444');
    // a form that left the barcode alone (posted = opened) does not touch it
    const kept = await asOrg(w.orgId, (tx) => saveItem(tx, w.admin, { itemId: id, barcode: '1111-2222', opened: { barcode: '1111-2222' } }));
    expect(kept.changed).toEqual([]);
    expect(await barcodeOf(id)).toBe('3333-4444');
  });

  it('saveItem reports Barcode as changed', async () => {
    const w = await world('bc-save');
    const id = await w.item('Coke 1.5L');
    const r = await asOrg(w.orgId, (tx) => saveItem(tx, w.admin, { itemId: id, barcode: '4800016644221' }));
    expect(r.changed).toEqual(['Barcode']);
  });
});

describe('T-728 S4 - listItemsByIds', () => {
  it('returns only the named items of this org, and nothing for no ids', async () => {
    const a = await world('bc-ids-a');
    const b = await world('bc-ids-b');
    const a1 = await a.item('Alpha');
    await a.item('Beta');
    const b1 = await b.item('Gamma');
    const got = await asOrg(a.orgId, (tx) => itemsRepo.listItemsByIds(tx, a.orgId, [a1, b1]));
    expect(got.map((i) => i.id)).toEqual([a1]);
    expect(await asOrg(a.orgId, (tx) => itemsRepo.listItemsByIds(tx, a.orgId, []))).toEqual([]);
  });
});
