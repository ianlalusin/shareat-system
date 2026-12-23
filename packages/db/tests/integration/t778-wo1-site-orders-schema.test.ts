/**
 * T-778 WO-1 (migration 0360) - `site_orders`, `site_order_events`, and `table_sessions.price_channel`
 * schema, CHECKs, UNIQUE, append-only guard, and RLS tests against real PostgreSQL.
 *
 * Real Postgres via TEST_DATABASE_URL (`_test` name guard). Written before execution on a DB host (BOSS runs integration).
 *
 * MUTANT INDEX:
 *  - drop site_orders_status_check / site_orders_fulfilment_check / site_orders_pay_method_check / site_orders_total_finite_check
 *  - drop site_orders_delivery_address_check / length CHECKs (email 254, address 300, address_notes 300, notes 500, jti 200)
 *  - drop site_orders_personal_shape_check
 *  - drop site_orders_org_checkout_jti_unique
 *  - drop site_order_events_append_only trigger or change its firing mode from ALWAYS
 *  - drop table_sessions_price_channel_check / table_sessions_online_take_out_check or default 'store'
 *  - drop price_channel from table_sessions_forward_only frozen tuple
 *  - drop ENABLE/FORCE RLS or org_isolation policies, or grant site_orders to shareat_diner
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { sql as dsql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { APP_ROLE, closeDb, DINER_ROLE, withDinerPrincipal, withOrgPrincipal } from '../../src';
import { asApp, refusal, sql, uid, type PgErr } from './_fixtures/t401-menu';

if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;

const expectCode = (e: PgErr | undefined, ...codes: string[]) => {
  expect(e, `statement was ACCEPTED, expected ${codes.join('/')}`).toBeDefined();
  expect(codes, `got ${e?.code}: ${e?.message}`).toContain(e!.code);
};

interface World {
  orgA: string;
  orgB: string;
  storeA1: string;
  storeA2: string;
  storeB1: string;
  personA: string;
  personB: string;
  standA1: string;
  pairingA1: string;
}

let w: World;

const sampleLines = () =>
  JSON.stringify([
    {
      variantId: randomUUID(),
      optionValueIds: [],
      name: 'Pork Belly Bento',
      variantLabel: null,
      optionNames: [],
      qty: 2,
      unitPrice: '199.00',
    },
  ]);

const tokenHex = () => randomBytes(32).toString('hex');

async function insertOrderRaw(overrides: Record<string, unknown> = {}): Promise<string> {
  const row = {
    org_id: w.orgA,
    store_id: w.storeA1,
    status: 'placed',
    contact_name: 'Maria Santos',
    contact_phone: '+639171112222',
    contact_email: 'maria@example.com',
    fulfilment: 'pickup',
    address: null,
    address_notes: null,
    geo_lat: null,
    geo_lng: null,
    notes: null,
    pay_method: 'cod',
    lines: sql.json(JSON.parse(sampleLines())),
    subtotal: '398.00',
    delivery_fee: '0.00',
    total: '398.00',
    token_hash: tokenHex(),
    checkout_jti: uid('jti'),
    ...overrides,
  };
  const [r] = await sql<{ id: string }[]>`insert into site_orders ${sql(row as never)} returning id`;
  return r!.id;
}

beforeAll(async () => {
  const mkOrg = async (tag: string) => {
    const c = uid(tag);
    const [o] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${c}`}, ${c}) returning id`;
    return o!.id;
  };
  const orgA = await mkOrg('wo1a');
  const orgB = await mkOrg('wo1b');
  const [stA1] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgA}, ${uid('A1')}, 'Lipa') returning id`;
  const [stA2] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgA}, ${uid('A2')}, 'Malvar') returning id`;
  const [stB1] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgB}, ${uid('B1')}, 'Other') returning id`;
  const [pA] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgA}, ${uid('PA')}) returning id`;
  const [pB] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgB}, ${uid('PB')}) returning id`;
  const [standA1] = await sql<{ id: string }[]>`
    insert into pos_stands (org_id, store_id, number, created_by)
    values (${orgA}, ${stA1!.id}, 1, ${pA!.id}) returning id`;
  const [pairingA1] = await sql<{ id: string }[]>`
    insert into pos_tablet_pairings (org_id, store_id, label, cookie_digest, paired_by, tablet_no)
    values (${orgA}, ${stA1!.id}, ${uid('Tab')}, ${tokenHex()}, ${pA!.id}, 1) returning id`;

  w = {
    orgA,
    orgB,
    storeA1: stA1!.id,
    storeA2: stA2!.id,
    storeB1: stB1!.id,
    personA: pA!.id,
    personB: pB!.id,
    standA1: standA1!.id,
    pairingA1: pairingA1!.id,
  };
});

afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

describe('T-778 WO-1 site_orders CHECKs and UNIQUEs', () => {
  it('refuses invalid status, fulfilment, pay_method, mismatched total, delivery without address, and over-length text fields [kills: CHECKs dropped]', async () => {
    expectCode(await refusal(() => insertOrderRaw({ status: 'bogus_status' })), '23514');
    expectCode(await refusal(() => insertOrderRaw({ fulfilment: 'drone' })), '23514');
    expectCode(await refusal(() => insertOrderRaw({ pay_method: 'card' })), '23514');
    expectCode(await refusal(() => insertOrderRaw({ subtotal: '100.00', delivery_fee: '50.00', total: '120.00' })), '23514');
    expectCode(await refusal(() => insertOrderRaw({ subtotal: '-10.00', delivery_fee: '0.00', total: '-10.00' })), '23514');

    // Delivery requires a non-blank address while personal_cleared_at is null.
    expectCode(await refusal(() => insertOrderRaw({ fulfilment: 'delivery', address: null })), '23514');
    expectCode(await refusal(() => insertOrderRaw({ fulfilment: 'delivery', address: '   ' })), '23514');

    // Field length ceilings: email 254, address 300, address_notes 300, notes 500, checkout_jti 200.
    expectCode(await refusal(() => insertOrderRaw({ contact_email: `${'a'.repeat(245)}@example.com` })), '23514');
    expectCode(await refusal(() => insertOrderRaw({ fulfilment: 'delivery', address: 'a'.repeat(301) })), '23514');
    expectCode(await refusal(() => insertOrderRaw({ address_notes: 'a'.repeat(301) })), '23514');
    expectCode(await refusal(() => insertOrderRaw({ notes: 'a'.repeat(501) })), '23514');
    expectCode(await refusal(() => insertOrderRaw({ checkout_jti: 'j'.repeat(201) })), '23514');
  });

  it('enforces personal_cleared_at shape: blanking requires all personal fields NULL, allows blanking wallet_reference/cancel_reason, and keeps totals [kills: personal_shape_check dropped]', async () => {
    const orderId = await insertOrderRaw({
      fulfilment: 'delivery',
      address: '123 Main St',
      address_notes: 'Gate 2',
      geo_lat: '13.946728',
      geo_lng: '121.147722',
      notes: 'No spicy',
      wallet_reference: 'GCASH-998877',
      cancel_reason: 'Customer requested cancel',
      delivery_fee: '50.00',
      total: '448.00',
    });

    // Leaving address set when personal_cleared_at is stamped must fail.
    expectCode(
      await refusal(() =>
        sql`update site_orders set personal_cleared_at = now(), contact_name = null, contact_phone = null where id = ${orderId}`,
      ),
      '23514',
    );

    // Clearing all personal fields (plus wallet_reference & cancel_reason) succeeds even for delivery and preserves totals.
    await sql`
      update site_orders
         set personal_cleared_at = now(),
             contact_name = null,
             contact_phone = null,
             contact_email = null,
             address = null,
             address_notes = null,
             geo_lat = null,
             geo_lng = null,
             notes = null,
             wallet_reference = null,
             cancel_reason = null
       where id = ${orderId}`;
    const [row] = await sql<{
      total: string;
      personal_cleared_at: Date | null;
      wallet_reference: string | null;
      cancel_reason: string | null;
    }[]>`select total, personal_cleared_at, wallet_reference, cancel_reason from site_orders where id = ${orderId}`;
    expect(row!.total).toBe('448.00');
    expect(row!.personal_cleared_at).not.toBeNull();
    expect(row!.wallet_reference).toBeNull();
    expect(row!.cancel_reason).toBeNull();
  });

  it('unique (org_id, checkout_jti): second insert with same jti in the same org (even at another store) fails; another org succeeds [kills: unique dropped]', async () => {
    const jti = uid('single-use');
    await insertOrderRaw({ org_id: w.orgA, store_id: w.storeA1, checkout_jti: jti });
    expectCode(await refusal(() => insertOrderRaw({ org_id: w.orgA, store_id: w.storeA1, checkout_jti: jti })), '23505');
    expectCode(await refusal(() => insertOrderRaw({ org_id: w.orgA, store_id: w.storeA2, checkout_jti: jti })), '23505');
    const otherOrgId = await insertOrderRaw({ org_id: w.orgB, store_id: w.storeB1, checkout_jti: jti });
    expect(otherOrgId).toBeTruthy();
  });
});

describe('T-778 WO-1 site_order_events append-only', () => {
  it('refuses UPDATE and DELETE (both trigger as owner and missing grant as shareat_app), and trigger is ENABLE ALWAYS [kills: trigger dropped or ORIGIN]', async () => {
    const orderId = await insertOrderRaw();
    const [ev] = await sql<{ id: string }[]>`
      insert into site_order_events (org_id, store_id, order_id, by_person_id, kind, note)
      values (${w.orgA}, ${w.storeA1}, ${orderId}, ${w.personA}, 'placed', 'initial') returning id`;

    expectCode(await refusal(() => sql`update site_order_events set note = 'tampered' where id = ${ev!.id}`), '23001');
    expectCode(await refusal(() => sql`delete from site_order_events where id = ${ev!.id}`), '23001');

    const appUpd = await asApp(w.orgA, (tx) => tx`update site_order_events set note = 'tampered' where id = ${ev!.id}`);
    expectCode(appUpd.err, '42501');
    const appDel = await asApp(w.orgA, (tx) => tx`delete from site_order_events where id = ${ev!.id}`);
    expectCode(appDel.err, '42501');

    const [trg] = await sql<{ tgenabled: string }[]>`
      select tgenabled::text from pg_trigger
       where tgrelid = 'site_order_events'::regclass and tgname = 'site_order_events_append_only'`;
    expect(trg).toEqual({ tgenabled: 'A' });
  });
});

describe('T-778 WO-1 table_sessions.price_channel', () => {
  it('defaults to store, refuses online on dine_in, allows online on take_out, and freezes price_channel on UPDATE [kills: CHECK / default / trigger dropped]', async () => {
    // Omitting price_channel defaults to 'store'.
    const [defRow] = await sql<{ id: string; price_channel: string }[]>`
      insert into table_sessions (org_id, store_id, stand_id, mode, heads_cashier, opened_by, opened_at_device, opened_on_pairing_id)
      values (${w.orgA}, ${w.storeA1}, null, 'take_out', 0, ${w.personA}, now(), ${w.pairingA1})
      returning id, price_channel`;
    expect(defRow!.price_channel).toBe('store');

    // 'online' with 'dine_in' must fail.
    expectCode(
      await refusal(() =>
        sql`insert into table_sessions (org_id, store_id, stand_id, mode, price_channel, heads_cashier, opened_by, opened_at_device, opened_on_pairing_id)
            values (${w.orgA}, ${w.storeA1}, ${w.standA1}, 'dine_in', 'online', 2, ${w.personA}, now(), ${w.pairingA1})`,
      ),
      '23514',
    );

    // Invalid price_channel must fail.
    expectCode(
      await refusal(() =>
        sql`insert into table_sessions (org_id, store_id, stand_id, mode, price_channel, heads_cashier, opened_by, opened_at_device, opened_on_pairing_id)
            values (${w.orgA}, ${w.storeA1}, null, 'take_out', 'delivery_app', 0, ${w.personA}, now(), ${w.pairingA1})`,
      ),
      '23514',
    );

    // 'online' with 'take_out' succeeds and is frozen against UPDATE.
    const [onlineRow] = await sql<{ id: string; price_channel: string }[]>`
      insert into table_sessions (org_id, store_id, stand_id, mode, price_channel, heads_cashier, opened_by, opened_at_device, opened_on_pairing_id)
      values (${w.orgA}, ${w.storeA1}, null, 'take_out', 'online', 0, ${w.personA}, now(), ${w.pairingA1})
      returning id, price_channel`;
    expect(onlineRow!.price_channel).toBe('online');

    expectCode(
      await refusal(() => sql`update table_sessions set price_channel = 'store' where id = ${onlineRow!.id}`),
      '23001',
    );
  });
});

describe('T-778 WO-1 RLS org isolation and principal refusals', () => {
  it('both tables have ENABLE + FORCE RLS; org A staff cannot read org B orders; diner and anonymous principals cannot read or UPDATE [kills: RLS / policy dropped]', async () => {
    const rlsRows = await sql<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }[]>`
      select relname, relrowsecurity, relforcerowsecurity
        from pg_class where relname in ('site_orders', 'site_order_events') order by 1`;
    expect(rlsRows).toEqual([
      { relname: 'site_order_events', relrowsecurity: true, relforcerowsecurity: true },
      { relname: 'site_orders', relrowsecurity: true, relforcerowsecurity: true },
    ]);

    const orderB = await insertOrderRaw({ org_id: w.orgB, store_id: w.storeB1 });

    // Org A staff cannot see Org B's order.
    const seenByA = await withOrgPrincipal(w.orgA, async (tx) => {
      const r = (await tx.execute(dsql`select id from site_orders where id = ${orderB}`)) as unknown as { id: string }[];
      return r.length;
    });
    expect(seenByA).toBe(0);

    // Org B staff sees Org B's order.
    const seenByB = await withOrgPrincipal(w.orgB, async (tx) => {
      const r = (await tx.execute(dsql`select id from site_orders where id = ${orderB}`)) as unknown as { id: string }[];
      return r.length;
    });
    expect(seenByB).toBe(1);

    // Diner role has no grant at all on site_orders or site_order_events.
    const dinerReadErr = await refusal(() =>
      withDinerPrincipal(w.orgB, (tx) => tx.execute(dsql`select id from site_orders`)),
    );
    expectCode(dinerReadErr, '42501');

    const dinerUpdErr = await refusal(() =>
      withDinerPrincipal(w.orgB, (tx) => tx.execute(dsql`update site_orders set status = 'cancelled' where id = ${orderB}`)),
    );
    expectCode(dinerUpdErr, '42501');

    const dinerGrants = await sql`
      select 1 from information_schema.column_privileges
       where grantee = ${DINER_ROLE} and table_name in ('site_orders', 'site_order_events')`;
    expect(dinerGrants).toHaveLength(0);

    // Anonymous / unset-org principal sees 0 rows and updates 0 rows.
    const anonResult = await sql.begin(async (tx) => {
      await tx.unsafe(`set local role ${APP_ROLE}`);
      const rows = await tx<{ id: string }[]>`select id from site_orders where id = ${orderB}`;
      const upd = await tx`update site_orders set status = 'cancelled' where id = ${orderB}`;
      return { readCount: rows.length, updatedCount: upd.count };
    });
    expect(anonResult).toEqual({ readCount: 0, updatedCount: 0 });
  });
});
