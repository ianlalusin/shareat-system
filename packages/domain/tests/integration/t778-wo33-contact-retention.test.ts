/** T-778 WO-33 - contact details of old website orders are blanked, on real Postgres under the system principal. */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { closeDb, siteOrdersRepo, withSystemOrgPrincipal } from '@shareat/db';
import { getSiteOrderStatus, listMySiteOrders, runSiteOrderContactClearJob } from '../../src';
import { sql } from '../../../db/tests/integration/_fixtures/t401-menu';
import { codeToken, onlineShop, orderRows, phoneNo, placed, SECRET, setRule, type Shop } from './_fixtures/site-order';

afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

const PERSONAL = [
  'contact_name', 'contact_phone', 'contact_email', 'address', 'address_notes', 'geo_lat', 'geo_lng', 'notes', 'wallet_reference', 'cancel_reason',
] as const;

const VALUES = {
  name: 'Zebedee Quill',
  email: 'zebedee@example.com',
  address: '77 Marigold Lane',
  addressNotes: 'behind the green door',
  notes: 'no onions please',
  reference: 'REF-QX-99812',
  reason: 'customer moved away',
  lat: '13.941100',
  lng: '121.163200',
};

async function shop(hint: string): Promise<Shop> {
  const fx = await onlineShop(hint);
  await setRule(fx, 'online.order_limit_per_address', 100);
  return fx;
}

/** A delivery order with every personal column filled, untouched for `days` days and `minutes` minutes. */
async function oldOrder(fx: Shop, days: number, over: { status?: string; phone?: string; minutes?: number } = {}) {
  const phone = over.phone ?? phoneNo();
  const out = await placed(fx, {
    checkoutToken: codeToken(phone), fulfilment: 'delivery', name: VALUES.name, email: VALUES.email, address: VALUES.address,
    addressNotes: VALUES.addressNotes, notes: VALUES.notes,
  });
  await sql`
    update site_orders
       set geo_lat = ${VALUES.lat}, geo_lng = ${VALUES.lng}, wallet_reference = ${VALUES.reference}, cancel_reason = ${VALUES.reason},
           payment_confirmed_at = now(), payment_confirmed_by = ${fx.personId}, status = ${over.status ?? 'placed'},
           updated_at = now() - make_interval(days => ${days}::int, mins => ${over.minutes ?? 0}::int)
     where id = ${out.orderId}`;
  return { ...out, phone };
}

const run = (...shops: Shop[]) => runSiteOrderContactClearJob({ orgIds: shops.map((s) => s.orgId) });

const row = async (orderId: string) => (await sql<Record<string, unknown>[]>`select * from site_orders where id = ${orderId}`)[0]!;

const isBlanked = async (orderId: string) => (await row(orderId)).personal_cleared_at !== null;

const kept = (r: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'personal_cleared_at' && !(PERSONAL as readonly string[]).includes(k)));

const audits = (fx: Shop) =>
  sql<Record<string, unknown>[]>`select * from audit_log where org_id = ${fx.orgId} and action = 'site_order.contacts_cleared' order by recorded_at, id`;

describe('runSiteOrderContactClearJob', () => {
  it('blanks every personal column of an old order in every status and leaves everything else, updated_at included', async () => {
    const fx = await shop('wo33-all');
    const statuses = ['placed', 'awaiting_payment', 'accepted', 'ready', 'out_for_delivery', 'completed', 'cancelled', 'rejected', 'expired'];
    const ids: string[] = [];
    for (const status of statuses) ids.push((await oldOrder(fx, 90, { status, minutes: 1 })).orderId);
    const before = await orderRows(fx);
    for (const r of before) for (const k of PERSONAL) expect(r[k], `seeded ${k}`).not.toBeNull();

    expect(await run(fx)).toEqual({ outcomes: [{ orgId: fx.orgId, ok: true, cleared: statuses.length }], hadFailures: false });

    const after = await orderRows(fx);
    for (const r of after) {
      for (const k of PERSONAL) expect(r[k], `${String(r.status)} ${k}`).toBeNull();
      expect(r.personal_cleared_at, String(r.status)).not.toBeNull();
    }
    expect(after.map(kept)).toEqual(before.map(kept));
    expect(after.map((r) => r.status)).toEqual(statuses);
  });

  it('leaves an order one day younger than the limit, and goes by updated_at, not created_at', async () => {
    const fx = await shop('wo33-young');
    const young = await oldOrder(fx, 89);
    const touched = await oldOrder(fx, 1);
    await sql`update site_orders set created_at = now() - interval '400 days' where id = ${touched.orderId}`;
    const untouched = await oldOrder(fx, 91);

    expect((await run(fx)).outcomes[0]).toMatchObject({ cleared: 1 });
    expect(await isBlanked(untouched.orderId)).toBe(true);
    expect(await isBlanked(young.orderId)).toBe(false);
    expect(await isBlanked(touched.orderId)).toBe(false);
    expect((await row(young.orderId)).contact_name).toBe(VALUES.name);
  });

  it('follows a changed online.retention_days', async () => {
    const fx = await shop('wo33-setting');
    const over = await oldOrder(fx, 8);
    const under = await oldOrder(fx, 6);
    expect((await run(fx)).outcomes[0]).toMatchObject({ cleared: 0 });

    await setRule(fx, 'online.retention_days', 7);
    expect((await run(fx)).outcomes[0]).toMatchObject({ cleared: 1 });
    expect(await isBlanked(over.orderId)).toBe(true);
    expect(await isBlanked(under.orderId)).toBe(false);
  });

  it('writes nothing the second time, and nothing at all when there is nothing to blank', async () => {
    const fx = await shop('wo33-twice');
    await oldOrder(fx, 1);
    expect((await run(fx)).outcomes[0]).toMatchObject({ cleared: 0 });
    expect(await audits(fx)).toEqual([]);

    const old = await oldOrder(fx, 100);
    expect((await run(fx)).outcomes[0]).toMatchObject({ cleared: 1 });
    const first = await row(old.orderId);
    expect((await run(fx)).outcomes[0]).toMatchObject({ cleared: 0 });
    expect(await row(old.orderId)).toEqual(first);
    expect(await audits(fx)).toHaveLength(1);
  });

  it('writes one audit row per org and run, with counts only, and logs no value', async () => {
    const fx = await shop('wo33-audit');
    const a = await oldOrder(fx, 100);
    const b = await oldOrder(fx, 100);
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    const out = await run(fx);
    const logged = JSON.stringify(spies.map((s) => s.mock.calls)) + JSON.stringify(out);
    for (const s of spies) s.mockRestore();

    const rows = await audits(fx);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor_person_id: null, store_id: null, entity_id: fx.orgId, source: 'cron', before: null, after: { orders: 2, retentionDays: 90 } });
    const written = JSON.stringify(rows);
    for (const value of [...Object.values(VALUES), a.phone, b.phone]) {
      expect(written, value).not.toContain(value);
      expect(logged, value).not.toContain(value);
    }
  });

  it('uses each org’s own limit', async () => {
    const short = await shop('wo33-org-short');
    const long = await shop('wo33-org-long');
    await setRule(short, 'online.retention_days', 7);
    await setRule(long, 'online.retention_days', 30);
    const a = await oldOrder(short, 10);
    const b = await oldOrder(long, 10);
    const c = await oldOrder(long, 31);

    const out = await run(short, long);
    expect(Object.fromEntries(out.outcomes.map((o) => [o.orgId, o.cleared]))).toEqual({ [short.orgId]: 1, [long.orgId]: 1 });
    expect(await isBlanked(a.orderId)).toBe(true);
    expect(await isBlanked(b.orderId)).toBe(false);
    expect(await isBlanked(c.orderId)).toBe(true);
    expect(await audits(short)).toHaveLength(1);
    expect(await audits(long)).toHaveLength(1);
  });

  it('never touches another org’s orders, even when asked to by id', async () => {
    const mine = await shop('wo33-iso-mine');
    const theirs = await shop('wo33-iso-theirs');
    const other = await oldOrder(theirs, 100);

    expect((await run(mine)).outcomes).toEqual([{ orgId: mine.orgId, ok: true, cleared: 0 }]);
    expect(await withSystemOrgPrincipal(mine.orgId, (tx) => siteOrdersRepo.clearOldOrderContacts(tx, theirs.orgId, 7))).toBe(0);
    expect(await isBlanked(other.orderId)).toBe(false);
    expect(await audits(theirs)).toEqual([]);
  });

  it('leaves a blanked order on no list by phone, while its token still opens it with no contact details', async () => {
    const fx = await shop('wo33-pages');
    const phone = phoneNo();
    const old = await oldOrder(fx, 100, { phone });
    await run(fx);

    const mine = await listMySiteOrders({ orgId: fx.orgId, secret: SECRET, sessionToken: codeToken(phone), store: fx.storeId });
    expect(mine.orders).toEqual([]);
    const byPhone = getSiteOrderStatus({ orgId: fx.orgId, secret: SECRET, orderId: old.orderId, token: undefined, sessionToken: codeToken(phone) });
    await expect(byPhone).rejects.toMatchObject({ status: 404 });

    const byToken = await getSiteOrderStatus({ orgId: fx.orgId, secret: SECRET, orderId: old.orderId, token: old.publicToken, sessionToken: undefined });
    expect(byToken).toMatchObject({ status: 'placed', name: null, phone: null, address: null, addressNotes: null, grandTotal: '250.00' });
    expect(byToken.lines).toHaveLength(1);
  });
});
