/** T-778 WO-4 - a live online store with one dish (online PHP 200.00, store PHP 150.00), and tokens in the code sender's format. */
import { createHmac, randomInt, randomUUID } from 'node:crypto';
import { toBusinessDate } from '@shareat/core/datetime';
import { placeSiteOrder, type PlaceSiteOrderInput, type PlaceSiteOrderResult } from '../../../src';
import { menuFixture, newItem, sql, uid } from '../../../../db/tests/integration/_fixtures/t401-menu';

export const SECRET = 'integration-secret-of-thirty-two-chars';

export const phoneNo = (): string => `+63917${String(randomInt(0, 10_000_000)).padStart(7, '0')}`;

export function signed(payload: Record<string, unknown>, secret = SECRET): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}

/** A fresh 15 minute sms code token, unless `over` says otherwise. */
export function codeToken(dest: string, over: Record<string, unknown> = {}): string {
  const iat = Date.now();
  return signed({ dest, channel: 'sms', iat, exp: iat + 15 * 60_000, jti: randomUUID(), ...over });
}

export const longToken = (dest: string, over: Record<string, unknown> = {}): string =>
  codeToken(dest, { exp: Date.now() + 30 * 86_400_000, ...over });

export async function onlineShop(hint: string) {
  const fx = await menuFixture(hint);
  const dish = await newItem(fx, 'a_la_carte', uid('Bento'));
  const [station] = await sql<{ id: string }[]>`
    insert into kitchen_stations (org_id, store_id, name, sort_order, sla_minutes, status, created_by)
    values (${fx.orgId}, ${fx.storeId}, 'Grill', 1, 10, 'active', ${fx.personId}) returning id`;
  await sql`insert into menu_depletion_rules (org_id, variant_id, effective_from, mode, created_by)
            values (${fx.orgId}, ${dish.variantId}, now(), 'no_stock', ${fx.personId})`;
  await sql`insert into kitchen_routes (org_id, store_id, menu_item_id, station_id, station_status, created_by)
            values (${fx.orgId}, ${fx.storeId}, ${dish.itemId}, ${station!.id}, 'active', ${fx.personId})`;
  await sql`
    insert into menu_offers (org_id, store_id, variant_id, channel, effective_from, pricing_mode, amount, withdrawn, created_by)
    values (${fx.orgId}, ${fx.storeId}, ${dish.variantId}, 'store', now(), 'fixed', 150.00, false, ${fx.personId}),
           (${fx.orgId}, ${fx.storeId}, ${dish.variantId}, 'online', now(), 'fixed', 200.00, false, ${fx.personId})`;
  const today = toBusinessDate(new Date());
  await sql`insert into pos_stores (org_id, store_id, mode, live_from, changed_by)
            values (${fx.orgId}, ${fx.storeId}, 'live', ${today}, ${fx.personId})`;
  await sql`
    insert into site_store_settings (org_id, store_id, open_mode, pickup_on, delivery_on, delivery_fee, prep_minutes, wallet_name, wallet_number, contact_phone, updated_by)
    values (${fx.orgId}, ${fx.storeId}, 'open', true, true, 50.00, 25, 'Test Wallet', '09000000000', '09000000001', ${fx.personId})`;
  return { ...fx, dish };
}

export type Shop = Awaited<ReturnType<typeof onlineShop>>;

export async function setRule(fx: Shop, key: string, value: number): Promise<void> {
  await sql`insert into business_rule_values (org_id, key, value, effective_from, reason)
            values (${fx.orgId}, ${key}, ${value}, ${toBusinessDate(new Date())}, 'test')`;
}

export function orderInput(fx: Shop, over: Partial<PlaceSiteOrderInput> = {}): PlaceSiteOrderInput {
  return {
    orgId: fx.orgId,
    secret: SECRET,
    checkoutToken: codeToken(phoneNo()),
    store: fx.storeId,
    name: 'Test Diner',
    phone: '',
    email: '',
    fulfilment: 'pickup',
    address: '',
    addressNotes: '',
    notes: '',
    geoLat: null,
    geoLng: null,
    payMethod: 'cod',
    lines: [{ menuItemId: fx.dish.itemId, variantId: fx.dish.variantId, quantity: 1 }],
    shownTotal: null,
    admitAddress: () => true,
    ...over,
  };
}

export async function placed(fx: Shop, over: Partial<PlaceSiteOrderInput> = {}): Promise<Extract<PlaceSiteOrderResult, { kind: 'placed' }>> {
  const out = await placeSiteOrder(orderInput(fx, over));
  if (out.kind !== 'placed') throw new Error(`not placed: ${out.kind}`);
  return out;
}

export const orderRows = (fx: Shop) =>
  sql<Record<string, unknown>[]>`select * from site_orders where org_id = ${fx.orgId} order by created_at, id`;
