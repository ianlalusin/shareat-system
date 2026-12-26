/** T-778 WO-4 - unpaid wallet orders expire: one guarded UPDATE by the database clock, run as the system principal. */
import { afterAll, describe, expect, it } from 'vitest';
import { closeDb } from '@shareat/db';
import { runSiteOrderExpiryJob } from '../../src';
import { sql } from '../../../db/tests/integration/_fixtures/t401-menu';
import { onlineShop, placed, setRule } from './_fixtures/site-order';

afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

const age = (orderId: string, minutes: number) => sql`update site_orders set created_at = now() - make_interval(mins => ${minutes}::int) where id = ${orderId}`;

describe('runSiteOrderExpiryJob', () => {
  it('expires only old, unconfirmed wallet orders awaiting payment, once, with one event each', async () => {
    const fx = await onlineShop('wo4-expiry');
    await setRule(fx, 'online.unpaid_expiry_minutes', 10);
    await setRule(fx, 'online.order_limit_per_phone', 20);
    const old = await placed(fx, { payMethod: 'wallet' });
    const young = await placed(fx, { payMethod: 'wallet' });
    const confirmed = await placed(fx, { payMethod: 'wallet' });
    const cash = await placed(fx, {});
    await age(old.orderId, 11);
    await age(young.orderId, 9);
    await age(confirmed.orderId, 600);
    await age(cash.orderId, 600);
    await sql`update site_orders set payment_confirmed_at = now(), payment_confirmed_by = ${fx.personId} where id = ${confirmed.orderId}`;

    const first = await runSiteOrderExpiryJob({ orgIds: [fx.orgId] });
    expect(first).toEqual({ outcomes: [{ orgId: fx.orgId, ok: true, expired: 1 }], hadFailures: false });
    const after = await sql`select id::text as id, status from site_orders where org_id = ${fx.orgId}`;
    expect(Object.fromEntries(after.map((r) => [r.id, r.status]))).toEqual({
      [old.orderId]: 'expired',
      [young.orderId]: 'awaiting_payment',
      [confirmed.orderId]: 'awaiting_payment',
      [cash.orderId]: 'placed',
    });

    const second = await runSiteOrderExpiryJob({ orgIds: [fx.orgId] });
    expect(second.outcomes[0]).toMatchObject({ expired: 0 });
    const events = await sql`select order_id::text as id from site_order_events where org_id = ${fx.orgId} and kind = 'expired'`;
    expect(events.map((e) => e.id)).toEqual([old.orderId]);
  });
});
