/** T-778 WO-4 - order status and my orders on real Postgres, under the public `shareat_site` role. */
import { randomUUID } from 'node:crypto';
import { sql as dsql } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { closeDb, withSitePrincipal } from '@shareat/db';
import { getSiteOrderStatus, listMySiteOrders } from '../../src';
import { sql } from '../../../db/tests/integration/_fixtures/t401-menu';
import { codeToken, longToken, onlineShop, orderRows, phoneNo, placed, SECRET, setRule, type Shop } from './_fixtures/site-order';

afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

const NOT_FOUND = 'Order not found.';
const EXPIRED = 'Your verification expired. Please verify again.';

const status = (fx: Shop, orderId: string, by: { token?: unknown; sessionToken?: unknown }) =>
  getSiteOrderStatus({ orgId: fx.orgId, secret: SECRET, orderId, token: by.token, sessionToken: by.sessionToken });

const mine = (fx: Shop, sessionToken: unknown, store = fx.storeId) => listMySiteOrders({ orgId: fx.orgId, secret: SECRET, sessionToken, store });

async function failure(p: Promise<unknown>): Promise<{ status?: number; userMessage?: string }> {
  try {
    await p;
  } catch (err) {
    return err as { status?: number; userMessage?: string };
  }
  return { userMessage: 'ACCEPTED' };
}

const age = (orderId: string, minutes: number) => sql`update site_orders set created_at = now() - make_interval(mins => ${minutes}::int) where id = ${orderId}`;

describe('order status', () => {
  it('shows the order to its token, with the wallet only while payment is awaited', async () => {
    const fx = await onlineShop('wo4-status');
    const phone = phoneNo();
    const out = await placed(fx, {
      checkoutToken: codeToken(phone), payMethod: 'wallet', fulfilment: 'delivery', address: '1 Test Street', addressNotes: 'blue gate',
      lines: [{ menuItemId: fx.dish.itemId, variantId: fx.dish.variantId, quantity: 2 }],
    });
    expect(await status(fx, out.orderId, { token: out.publicToken })).toEqual({
      ok: true, status: 'awaiting_payment', fulfillmentType: 'delivery', paymentMethod: 'wallet', paid: false,
      lines: [{ name: expect.stringContaining('Bento'), qty: 2, unitPrice: '200.00', lineTotal: '400.00', modifiers: [] }],
      subtotal: '400.00', deliveryFee: '50.00', grandTotal: '450.00', name: 'Test Diner', phone, address: '1 Test Street', addressNotes: 'blue gate',
      prepEtaMinutes: 25, contactPhone: '09000000001', paymentWallet: { name: 'Test Wallet', number: '09000000000', qrUrl: null },
    });
    for (const [stored, paid] of [['placed', true], ['accepted', true], ['completed', true], ['cancelled', false], ['rejected', false], ['expired', false]] as const) {
      await sql`update site_orders set status = ${stored} where id = ${out.orderId}`;
      expect(await status(fx, out.orderId, { token: out.publicToken }), stored).toMatchObject({ status: stored, paid, paymentWallet: null });
    }
  });

  it('never says a cash order is paid', async () => {
    const fx = await onlineShop('wo4-status-cod');
    const out = await placed(fx, {});
    await sql`update site_orders set status = 'completed' where id = ${out.orderId}`;
    expect(await status(fx, out.orderId, { token: out.publicToken })).toMatchObject({ paid: false, paymentWallet: null });
  });

  it('reads an unpaid wallet order past the limit as expired at once, not a cash order or a younger one', async () => {
    const fx = await onlineShop('wo4-status-old');
    await setRule(fx, 'online.unpaid_expiry_minutes', 10);
    const wallet = await placed(fx, { payMethod: 'wallet' });
    const cash = await placed(fx, {});
    await age(cash.orderId, 600);
    await age(wallet.orderId, 9);
    expect((await status(fx, wallet.orderId, { token: wallet.publicToken })).status).toBe('awaiting_payment');
    await age(wallet.orderId, 11);
    expect(await status(fx, wallet.orderId, { token: wallet.publicToken })).toMatchObject({ status: 'expired', paid: false, paymentWallet: null });
    expect((await status(fx, cash.orderId, { token: cash.publicToken })).status).toBe('placed');
    expect((await orderRows(fx)).map((r) => r.status).sort()).toEqual(['awaiting_payment', 'placed']);
  });

  it('gives the same 404 for a wrong token, a wrong phone, a token that does not prove the phone and an unknown id', async () => {
    const fx = await onlineShop('wo4-status-404');
    const phone = phoneNo();
    const a = await placed(fx, { checkoutToken: codeToken(phone) });
    const b = await placed(fx, {});
    expect(await status(fx, a.orderId, { sessionToken: a.sessionToken })).toMatchObject({ status: 'placed', phone });
    expect(await status(fx, a.orderId, { sessionToken: codeToken(phone) })).toMatchObject({ status: 'placed' });
    for (const [id, by] of [
      [a.orderId, {}],
      [a.orderId, { token: 'wrong' }],
      [a.orderId, { token: b.publicToken }],
      [randomUUID(), { token: a.publicToken }],
      ['not-an-id', { token: a.publicToken }],
      [a.orderId, { sessionToken: b.sessionToken }],
      [a.orderId, { sessionToken: longToken(phone) }],
      [a.orderId, { sessionToken: codeToken('diner@example.com', { channel: 'email' }) }],
      [a.orderId, { sessionToken: codeToken(phone, { exp: Date.now() - 1 }) }],
      [randomUUID(), { sessionToken: a.sessionToken }],
    ] as const) {
      expect(await failure(status(fx, id, by)), JSON.stringify(by).slice(0, 60)).toMatchObject({ status: 404, userMessage: NOT_FOUND });
    }
  });
});

describe('my orders', () => {
  it('lists the newest 20 of the proven phone at the asked store, without order tokens, and uses up no code', async () => {
    const fx = await onlineShop('wo4-mine');
    await setRule(fx, 'online.order_limit_per_phone', 50);
    await setRule(fx, 'online.order_limit_per_address', 100);
    const phone = phoneNo();
    const ids: string[] = [];
    for (let i = 0; i < 21; i++) ids.push((await placed(fx, { checkoutToken: codeToken(phone) })).orderId);
    await placed(fx, {});
    for (let i = 0; i < ids.length; i++) await age(ids[i]!, 100 - i);

    const token = codeToken(phone);
    const out = await mine(fx, token);
    expect(out.orders.map((o) => o.orderId)).toEqual(ids.slice(1).reverse());
    expect(out.orders[0]).toEqual({ orderId: ids[20], status: 'placed', grandTotal: '200.00', lineCount: 1, createdAtMs: expect.any(Number), fulfillmentType: 'pickup' });
    expect(JSON.stringify(out)).not.toMatch(/token/i);
    expect(await mine(fx, token)).toEqual(out);
    await placed(fx, { checkoutToken: token });

    await sql`insert into pos_stores (org_id, store_id, mode, live_from, changed_by)
              select org_id, ${fx.store2Id}, mode, live_from, changed_by from pos_stores where store_id = ${fx.storeId}`;
    expect((await mine(fx, token, fx.store2Id)).orders).toEqual([]);
  });

  it('reads an unpaid wallet order past the limit as expired', async () => {
    const fx = await onlineShop('wo4-mine-old');
    const phone = phoneNo();
    const out = await placed(fx, { checkoutToken: codeToken(phone), payMethod: 'wallet' });
    await age(out.orderId, 31);
    expect((await mine(fx, out.sessionToken)).orders.map((o) => o.status)).toEqual(['expired']);
  });

  it('refuses a token that does not prove the phone', async () => {
    const fx = await onlineShop('wo4-mine-proof');
    const phone = phoneNo();
    await placed(fx, { checkoutToken: codeToken(phone) });
    for (const t of [undefined, 'a.b', longToken(phone), codeToken('diner@example.com', { channel: 'email' }), codeToken(phone, { exp: Date.now() - 1 })]) {
      expect(await failure(mine(fx, t))).toMatchObject({ status: 401, userMessage: EXPIRED });
    }
  });
});

describe('the public role', () => {
  it('cannot read another phone’s order, whatever it asks for', async () => {
    const fx = await onlineShop('wo4-rls');
    const a = phoneNo();
    const b = phoneNo();
    await placed(fx, { checkoutToken: codeToken(a) });
    const theirs = await placed(fx, { checkoutToken: codeToken(b) });
    const rows = await withSitePrincipal(fx.orgId, { storeId: fx.storeId, phone: a }, async (tx) => {
      const r = await tx.execute(dsql`select contact_phone from site_orders where contact_phone = ${b} or id = ${theirs.orderId}::uuid`);
      return [...(r as unknown as unknown[])];
    });
    expect(rows).toEqual([]);
  });
});
