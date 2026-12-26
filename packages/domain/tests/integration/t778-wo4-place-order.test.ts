/** T-778 WO-4 - placing a website order on real Postgres, under the public `shareat_site` role. */
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { addDays, toBusinessDate } from '@shareat/core/datetime';
import { logger } from '@shareat/core/logger';
import { closeDb } from '@shareat/db';
import { placeSiteOrder, type PlaceSiteOrderInput } from '../../src';
import { sql } from '../../../db/tests/integration/_fixtures/t401-menu';
import { codeToken, longToken, onlineShop, orderInput, orderRows, phoneNo, placed, setRule, type Shop } from './_fixtures/site-order';

afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

/** Holds the event insert back until two posts are both waiting on a lock, so they truly overlap. */
async function together<T>(two: () => [Promise<T>, Promise<T>]): Promise<[T, T]> {
  let both!: Promise<[T, T]>;
  await sql.begin(async (tx) => {
    await tx`lock table site_order_events in exclusive mode`;
    both = Promise.all(two());
    both.catch(() => undefined);
    for (let i = 0; i < 200; i++) {
      const [w] = await sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
      if (w!.n >= 2) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('the two posts never both waited');
  });
  return both;
}

const EXPIRED = 'Your verification expired. Please verify again.';
const USED = 'This code was already used. Please verify again.';

async function refused(fx: Shop, over: Partial<PlaceSiteOrderInput>): Promise<{ status: number; sentence: string; message: string }> {
  try {
    const out = await placeSiteOrder(orderInput(fx, over));
    return { status: 200, sentence: `ACCEPTED (${out.kind})`, message: '' };
  } catch (err) {
    const e = err as { status?: number; userMessage?: string; message: string };
    return { status: e.status ?? 422, sentence: e.userMessage ?? `NOT A REFUSAL: ${e.message}`, message: e.message };
  }
}

describe('placing an order', () => {
  it('prices it on the server, ignores a page price, starts cash as placed with one event, keeps only the token hash', async () => {
    const fx = await onlineShop('wo4-cod');
    const phone = phoneNo();
    const checkoutToken = codeToken(phone, { jti: 'jti-cod' });
    const lines = [{ menuItemId: fx.dish.itemId, variantId: fx.dish.variantId, quantity: 2, unitPrice: '1.00' }] as unknown as PlaceSiteOrderInput['lines'];
    const out = await placed(fx, { checkoutToken, lines, fulfilment: 'delivery', address: '  1 Test Street  ', geoLat: 13.9, geoLng: 121.1, notes: 'no onions' });
    expect(out).toMatchObject({ status: 'placed', total: '450.00' });

    const rows = await orderRows(fx);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: out.orderId, store_id: fx.storeId, status: 'placed', pay_method: 'cod', fulfilment: 'delivery', contact_name: 'Test Diner', contact_phone: phone,
      contact_email: null, address: '1 Test Street', notes: 'no onions', geo_lat: '13.900000', geo_lng: '121.100000',
      subtotal: '400.00', delivery_fee: '50.00', total: '450.00', checkout_jti: 'jti-cod',
      token_hash: createHash('sha256').update(out.publicToken).digest('hex'),
    });
    expect(rows[0]!.lines).toEqual([expect.objectContaining({ variantId: fx.dish.variantId, qty: 2, unitPrice: '200.00', optionValueIds: [] })]);
    expect(JSON.stringify(rows[0])).not.toContain(out.publicToken);
    expect(JSON.stringify(rows[0])).not.toContain(checkoutToken);
    const events = await sql`select kind, note from site_order_events where order_id = ${out.orderId}`;
    expect(events.map((e) => [e.kind, e.note])).toEqual([['placed', null]]);
  });

  it('starts a wallet order as awaiting_payment, and keeps no address for a pickup', async () => {
    const fx = await onlineShop('wo4-wallet');
    const out = await placed(fx, { payMethod: 'wallet', address: '1 Test Street', geoLat: 13.9, geoLng: 121.1 });
    expect(out.status).toBe('awaiting_payment');
    expect((await orderRows(fx))[0]).toMatchObject({ status: 'awaiting_payment', address: null, geo_lat: null });
    expect((await sql`select kind from site_order_events where order_id = ${out.orderId}`).map((e) => e.kind)).toEqual(['placed']);
  });

  it('answers the same checkout token with the first order, even when the store has since closed and the phone is at its limit', async () => {
    const fx = await onlineShop('wo4-retry');
    await setRule(fx, 'online.order_limit_per_phone', 1);
    const checkoutToken = codeToken(phoneNo());
    const first = await placed(fx, { checkoutToken });
    await sql`update site_store_settings set open_mode = 'closed' where store_id = ${fx.storeId}`;
    const again = await placed(fx, { checkoutToken, name: 'Someone Else' });
    expect(again).toMatchObject({ orderId: first.orderId, publicToken: first.publicToken, status: 'placed', total: '200.00' });
    expect(again.sessionToken).toBeTruthy();
    expect(await orderRows(fx)).toHaveLength(1);
  });

  it('writes one order for two posts of one token at the same moment', async () => {
    const fx = await onlineShop('wo4-double');
    await setRule(fx, 'online.order_limit_per_phone', 1);
    const checkoutToken = codeToken(phoneNo());
    const [a, b] = await together(() => [placed(fx, { checkoutToken }), placed(fx, { checkoutToken })]);
    expect(b.orderId).toBe(a.orderId);
    expect(b.publicToken).toBe(a.publicToken);
    expect(await orderRows(fx)).toHaveLength(1);
  });

  it('returns the first order only for the same order; another store, way, payment or cart is a used code', async () => {
    const fx = await onlineShop('wo4-same');
    await sql`insert into pos_stores (org_id, store_id, mode, live_from, changed_by)
              values (${fx.orgId}, ${fx.store2Id}, 'live', ${toBusinessDate(new Date())}, ${fx.personId})`;
    const checkoutToken = codeToken(phoneNo());
    const line = (quantity: number, optionValueIds?: string[]) => ({ menuItemId: fx.dish.itemId, variantId: fx.dish.variantId, quantity, optionValueIds });
    const first = await placed(fx, { checkoutToken, lines: [line(1), line(2)] });
    const [a, b] = [randomUUID(), randomUUID()];
    await sql`update site_orders set lines = jsonb_set(lines, '{1,optionValueIds}', ${sql.json([a, b])}) where id = ${first.orderId}`;
    const same = [line(2, [b, a]), line(1, [])];
    const again = await placed(fx, { checkoutToken, lines: same, store: fx.storeId.toUpperCase(), name: 'Other', address: 'x', notes: 'y', shownTotal: '1.00' });
    expect(again.orderId).toBe(first.orderId);
    for (const over of [
      { store: fx.store2Id },
      { fulfilment: 'delivery' },
      { payMethod: 'wallet' },
      { lines: [line(2, [b, a])] },
      { lines: [line(2, [b, a]), line(2)] },
      { lines: [line(2, [a]), line(1)] },
      { lines: [line(2, [b, a]), { ...line(1), variantId: randomUUID() }] },
      { lines: [line(3, [b, a])] },
    ]) {
      expect(await refused(fx, { checkoutToken, lines: same, ...over }), JSON.stringify(over)).toMatchObject({ status: 409, sentence: USED });
    }
    expect(await orderRows(fx)).toHaveLength(1);
  });

  it('keeps two equal lines apart from one line with their sum, as the quote does', async () => {
    const fx = await onlineShop('wo4-equal');
    const checkoutToken = codeToken(phoneNo());
    const line = (quantity: number) => ({ menuItemId: fx.dish.itemId, variantId: fx.dish.variantId, quantity });
    const first = await placed(fx, { checkoutToken, lines: [line(1), line(1)] });
    expect((await placed(fx, { checkoutToken, lines: [line(1), line(1)] })).orderId).toBe(first.orderId);
    expect(await refused(fx, { checkoutToken, lines: [line(2)] })).toMatchObject({ status: 409, sentence: USED });
  });

  it('refuses the second of two different carts posted at the same moment with one token', async () => {
    const fx = await onlineShop('wo4-double-cart');
    const checkoutToken = codeToken(phoneNo());
    const post = (quantity: number) => refused(fx, { checkoutToken, lines: [{ menuItemId: fx.dish.itemId, variantId: fx.dish.variantId, quantity }] });
    const two = await together(() => [post(1), post(2)]);
    expect(two.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(two.find((r) => r.status === 409)!.sentence).toBe(USED);
    expect(await orderRows(fx)).toHaveLength(1);
  });

  it('refuses a used code with another phone', async () => {
    const fx = await onlineShop('wo4-used');
    const checkoutToken = codeToken('diner@example.com', { channel: 'email' });
    await placed(fx, { checkoutToken, phone: phoneNo() });
    expect(await refused(fx, { checkoutToken, phone: phoneNo() })).toMatchObject({ status: 409, sentence: USED });
    const jti = randomUUID();
    await placed(fx, { checkoutToken: codeToken(phoneNo(), { jti }) });
    expect(await refused(fx, { checkoutToken: codeToken(phoneNo(), { jti }) })).toMatchObject({ status: 409, sentence: USED });
    expect(await orderRows(fx)).toHaveLength(2);
  });

  it('refuses a wrong, expired or missing token and writes nothing', async () => {
    const fx = await onlineShop('wo4-token');
    for (const checkoutToken of ['', 'a.b', codeToken(phoneNo(), { exp: Date.now() - 1 }), undefined]) {
      expect(await refused(fx, { checkoutToken })).toMatchObject({ status: 401, sentence: EXPIRED });
    }
    expect(await orderRows(fx)).toHaveLength(0);
  });

  it('gives a session token only to a token that proves the phone', async () => {
    const fx = await onlineShop('wo4-proof');
    const typed = phoneNo();
    const email = await placed(fx, { checkoutToken: codeToken('Diner@Example.com', { channel: 'email' }), phone: typed.replace('+63', '0') });
    expect(email.sessionToken).toBeNull();
    const long = await placed(fx, { checkoutToken: longToken(phoneNo()) });
    expect(long.sessionToken).toBeNull();
    const short = await placed(fx, { checkoutToken: codeToken(phoneNo()) });
    expect(short.sessionToken).toBeTruthy();
    const next = await placed(fx, { checkoutToken: short.sessionToken });
    expect(next.orderId).not.toBe(short.orderId);
    expect(next.sessionToken).toBeTruthy();
    expect((await orderRows(fx))[0]).toMatchObject({ contact_email: 'diner@example.com', contact_phone: typed });
  });
});

describe('refusals, in order, each writing nothing', () => {
  it('store not live or closed, then pickup or delivery off', async () => {
    const fx = await onlineShop('wo4-store');
    const notLive = 'That branch is not available for online ordering.';
    expect(await refused(fx, { store: fx.store2Id })).toMatchObject({ status: 404, sentence: notLive });
    await sql`update pos_stores set live_from = ${addDays(toBusinessDate(new Date()), 2)} where store_id = ${fx.storeId}`;
    expect((await refused(fx, {})).sentence).toBe('Online ordering is not open at this branch yet.');
    await sql`update pos_stores set live_from = ${toBusinessDate(new Date())} where store_id = ${fx.storeId}`;
    await sql`update site_store_settings set open_mode = 'closed', pickup_on = false where store_id = ${fx.storeId}`;
    expect((await refused(fx, {})).sentence).toBe('Lipa is closed for online orders right now.');
    await sql`update site_store_settings set open_mode = 'open', delivery_on = false where store_id = ${fx.storeId}`;
    expect((await refused(fx, {})).sentence).toBe('Pickup is not available at this branch right now.');
    expect((await refused(fx, { fulfilment: 'delivery' })).sentence).toBe('Delivery is not available at this branch right now.');
    expect(await orderRows(fx)).toHaveLength(0);
  });

  it('cart problems, then the address, then the phone, then the wallet', async () => {
    const fx = await onlineShop('wo4-cart');
    await sql`update site_store_settings set wallet_number = '  ' where store_id = ${fx.storeId}`;
    const noPhone = { checkoutToken: codeToken('a@example.com', { channel: 'email' }), phone: '12345' };
    expect((await refused(fx, { ...noPhone, lines: [], fulfilment: 'delivery' })).sentence).toBe('Add at least one item to your order.');
    expect((await refused(fx, { ...noPhone, fulfilment: 'delivery', payMethod: 'wallet' })).sentence).toBe('Please enter a delivery address.');
    expect((await refused(fx, { ...noPhone, payMethod: 'wallet' })).sentence).toBe('Please enter a Philippine mobile number, like 09XX XXX XXXX.');
    expect((await refused(fx, { payMethod: 'wallet' })).sentence).toBe('Online payment is not available at this branch. Choose cash.');
    await sql`update site_store_settings set wallet_number = '09000000000', wallet_name = null, min_order = 500.00 where store_id = ${fx.storeId}`;
    expect((await refused(fx, {})).sentence).toBe('Minimum order is ₱500.00. Add more items to continue.');
    await sql`update site_store_settings set min_order = null where store_id = ${fx.storeId}`;
    expect((await refused(fx, { payMethod: 'wallet' })).sentence).toBe('Online payment is not available at this branch. Choose cash.');
    // Before the business day starts, the store is still on yesterday.
    for (const day of [toBusinessDate(new Date()), addDays(toBusinessDate(new Date()), -1)]) {
      await sql`insert into menu_sold_out (org_id, store_id, menu_item_id, business_date, set_by_person_id)
                values (${fx.orgId}, ${fx.storeId}, ${fx.dish.itemId}, ${day}, ${fx.personId})`;
    }
    expect((await refused(fx, {})).sentence).toContain('is sold out today.');
    expect(await orderRows(fx)).toHaveLength(0);
  });

  it('refuses a bad name, email, pay method, control character or over-long text', async () => {
    const fx = await onlineShop('wo4-input');
    for (const [over, sentence] of [
      [{ name: '   ' }, 'Please enter your name.'],
      [{ name: 'x'.repeat(121) }, 'Please check your order details and try again.'],
      [{ name: 'a' + String.fromCharCode(0) }, 'Please check your order details and try again.'],
      [{ notes: 'x'.repeat(501) }, 'Please check your order details and try again.'],
      [{ address: 'x'.repeat(301), fulfilment: 'delivery' }, 'Please check your order details and try again.'],
      [{ addressNotes: 'x'.repeat(301), fulfilment: 'delivery', address: 'a' }, 'Please check your order details and try again.'],
      [{ email: 'not-an-email' }, 'Please check your email address.'],
      [{ payMethod: 'card' }, 'Choose cash or online payment.'],
    ] as const) {
      expect((await refused(fx, over)).sentence, JSON.stringify(over).slice(0, 40)).toBe(sentence);
    }
    expect(await orderRows(fx)).toHaveLength(0);
  });

  it('holds one phone to online.order_limit_per_phone open unpaid orders, cash or wallet', async () => {
    const fx = await onlineShop('wo4-phone');
    await setRule(fx, 'online.order_limit_per_phone', 2);
    const phone = phoneNo();
    const a = await placed(fx, { checkoutToken: codeToken(phone) });
    await placed(fx, { checkoutToken: codeToken(phone), payMethod: 'wallet' });
    expect(await refused(fx, { checkoutToken: codeToken(phone) })).toMatchObject({
      status: 429,
      sentence: 'You already have the most unpaid orders allowed. Please wait for one to finish.',
    });
    await placed(fx, {});
    await sql`update site_orders set status = 'completed' where id = ${a.orderId}`;
    await placed(fx, { checkoutToken: codeToken(phone) });
    expect(await orderRows(fx)).toHaveLength(4);
  });

  it('holds a store to online.unpaid_cap_per_store unpaid wallet orders, also when two arrive at once', async () => {
    const fx = await onlineShop('wo4-cap');
    await setRule(fx, 'online.unpaid_cap_per_store', 1);
    const two = await together(() => [refused(fx, { payMethod: 'wallet' }), refused(fx, { payMethod: 'wallet' })]);
    expect(two.map((r) => r.status).sort()).toEqual([200, 429]);
    expect(two.find((r) => r.status === 429)!.sentence).toBe('This branch has too many unpaid online orders right now. Choose cash or try again later.');
    await placed(fx, {});
    expect(await orderRows(fx)).toHaveLength(2);
  });

  it('asks the address limiter with the configured limit, only for an order about to be written', async () => {
    const fx = await onlineShop('wo4-addr');
    await setRule(fx, 'online.order_limit_per_address', 7);
    const admitAddress = vi.fn((_limit: number) => false);
    await refused(fx, { admitAddress, lines: [] });
    expect(admitAddress).not.toHaveBeenCalled();
    expect(await refused(fx, { admitAddress })).toMatchObject({ status: 429, sentence: 'Too many orders from this connection. Please try again in a few minutes.' });
    expect(admitAddress).toHaveBeenCalledWith(7);
    expect(await orderRows(fx)).toHaveLength(0);
  });

  it('answers a changed total with the new quote and writes nothing; the code stays usable', async () => {
    const fx = await onlineShop('wo4-price');
    const checkoutToken = codeToken(phoneNo());
    const out = await placeSiteOrder(orderInput(fx, { checkoutToken, shownTotal: '150.00' }));
    expect(out.kind).toBe('price_changed');
    expect(out.kind === 'price_changed' && out.quote.total).toBe('200.00');
    expect(await orderRows(fx)).toHaveLength(0);
    await placed(fx, { checkoutToken, shownTotal: '200' });
    expect(await orderRows(fx)).toHaveLength(1);
  });

  it('prices from the menu as it is now', async () => {
    const fx = await onlineShop('wo4-live');
    await placed(fx, {});
    await sql`insert into menu_offers (org_id, store_id, variant_id, channel, effective_from, pricing_mode, amount, withdrawn, created_by)
              values (${fx.orgId}, ${fx.storeId}, ${fx.dish.variantId}, 'online', now(), 'fixed', 260.00, false, ${fx.personId})`;
    expect((await placed(fx, {})).total).toBe('260.00');
  });
});

describe('logs', () => {
  it('writes no phone, name, address, email or token to a log or an error message', async () => {
    const fx = await onlineShop('wo4-log');
    await setRule(fx, 'online.order_limit_per_phone', 1);
    const seen: string[] = [];
    const keep = (...args: unknown[]) => {
      seen.push(JSON.stringify(args));
    };
    const spies = (['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const).map((level) => vi.spyOn(logger, level).mockImplementation(keep));
    const consoles = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level).mockImplementation(keep));
    try {
      const phone = phoneNo();
      const checkoutToken = codeToken(phone);
      const over = { checkoutToken, name: 'Secret Name', address: 'Secret Street', fulfilment: 'delivery', email: 'secret@example.com' };
      const out = await placed(fx, over);
      await placed(fx, over);
      const again = await refused(fx, { checkoutToken: codeToken(phone), name: 'Secret Name' });
      const text = seen.join('\n') + again.message + again.sentence;
      for (const secret of [phone, phone.slice(3), 'Secret Name', 'Secret Street', 'secret@example.com', checkoutToken, out.publicToken, out.sessionToken!]) {
        expect(text).not.toContain(secret);
      }
    } finally {
      for (const s of [...spies, ...consoles]) s.mockRestore();
    }
  });
});
