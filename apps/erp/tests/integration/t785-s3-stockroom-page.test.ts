import { config } from 'dotenv';
import postgres from 'postgres';
import { afterAll, describe, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => ({ jar: new Map<string, string>() }));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (n: string) => (H.jar.has(n) ? { name: n, value: H.jar.get(n)! } : undefined), set: (n: string, v: string) => H.jar.set(n, v), delete: (n: string | { name: string }) => H.jar.delete(typeof n === 'string' ? n : n.name), getAll: () => [] }),
  headers: async () => new Headers(),
}));

import { POS_TABLET_COOKIE, newSessionToken, posTabletTokenHash, setPin, staffCodeToTabletEmployeeId } from '@shareat/auth';
import { closeDb } from '@shareat/db';
import { recordGoodsPurchase } from '@shareat/domain';
import StockroomPage from '../../src/app/stockroom/page';
import { stockroomPutAwayAction, stockroomSignInAction, stockroomSignOutAction, stockroomTouchAction } from '../../src/app/stockroom/actions';
import { sessionCookieName, stockroomCookieName } from '../../src/lib/session';
import { asOrg, uid } from '../../../../packages/domain/tests/integration/_fixtures/t475-ap';
import { t785Fixture, TODAY } from '../../../../packages/domain/tests/integration/_fixtures/t785';

/** T-785 S3: the page and its actions. What reaches the phone, a lost reply, and the switch. */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
const sql = postgres(url, { max: 4 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

let pinSeq = 0;
const nextPin = () => String(150_000 + ((process.pid * 83 + (pinSeq += 7901)) % 260_000));

async function setup(hint: string) {
  H.jar.clear();
  const f = await t785Fixture(sql, hint);
  await sql`update stores set stock_model = 'multi_room' where id = ${f.storeId}`;
  const token = newSessionToken();
  const [pairing] = await sql<{ id: string }[]>`
    insert into pos_tablet_pairings (org_id, store_id, label, cookie_digest, paired_by, stockroom_enabled)
    values (${f.orgId}, ${f.storeId}, ${uid('Phone')}, ${posTabletTokenHash(token)}, ${f.adminId}, true) returning id`;
  const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${f.orgId}, ${uid('Stock')}) returning id`;
  await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${f.orgId}, 'staff')`;
  await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${f.storeId})`;
  await sql`insert into employments (org_id, person_id, store_id, staff_code, employment_status, started_on) values (${f.orgId}, ${p!.id}, ${f.storeId}, 'SE-007', 'regular', '2026-01-01')`;
  await sql`insert into person_grants (person_id, grant_name, granted_by, grant_source) values (${p!.id}, 'put_away_stock', ${f.adminId}, 'grant')`;
  const pin = nextPin();
  await asOrg(f.orgId, (tx) => setPin(tx, { orgId: f.orgId, personId: p!.id, storeId: f.storeId, pin }));
  await asOrg(f.orgId, (tx) =>
    recordGoodsPurchase(tx, f.admin, {
      requestId: crypto.randomUUID(), storeId: f.storeId, kind: 'supplier', supplierId: f.supplierId, referenceNo: null, deliveredOn: TODAY,
      proofFileId: f.receiptId, bill: null,
      lines: [{ itemId: f.porkId, orderedQuantity: '37', purchaseUnit: 'kg', conversionFactor: '1', unitCost: '913', locationId: null }],
    }),
  );
  H.jar.set(POS_TABLET_COOKIE, token);
  const fd = new FormData();
  fd.set('staffCode', staffCodeToTabletEmployeeId('SE-007')!);
  fd.set('pin', pin);
  return { ...f, token, pairingId: pairing!.id, personId: p!.id, form: fd };
}

const UUIDS = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
/** The fixture's random name tag (`uid`) can hold 913 or end in -37 by chance. */
const NAME_TAGS = /\d{13}[0-9a-f]+-\d+/g;
const withoutIds = (text: string) => text.replace(UUIDS, 'id').replace(NAME_TAGS, 'tag');
const source = async () => withoutIds(JSON.stringify(await StockroomPage()));

describe('what reaches the phone', () => {
  it('sign-in sets the stockroom cookie only, and neither the reply nor the page carries the recorded number or a cost', async () => {
    const f = await setup('s3src');
    H.jar.set(sessionCookieName(), 'a-stale-erp-token-0000000000000000');
    const reply = await stockroomSignInAction(f.form);
    expect(reply).toMatchObject({ ok: true });
    expect(H.jar.has(stockroomCookieName())).toBe(true);
    expect(H.jar.has(sessionCookieName())).toBe(false);
    if (!reply.ok) return;
    expect(reply.view.waiting.map((w) => Object.keys(w).sort())).toEqual([['itemId', 'name', 'unit']]);
    for (const item of reply.view.items) expect(Object.keys(item).sort()).toEqual(['itemId', 'name', 'unit']);
    for (const text of [withoutIds(JSON.stringify(reply)), await source()]) {
      expect(text).toContain('Pork');
      expect(text).not.toMatch(/\b37(\.0+)?\b|913|unitCost|cost|price/i);
    }
  });

  it('a lost reply then Confirm again moves once', async () => {
    const f = await setup('s3lost');
    await stockroomSignInAction(f.form);
    const input = { requestId: crypto.randomUUID(), roomId: f.kitchenId, lines: [{ itemId: f.porkId, quantity: '37' }], answer: null };
    const first = await stockroomPutAwayAction(input);
    const second = await stockroomPutAwayAction(input);
    expect(first).toMatchObject({ ok: true, lines: [{ outcome: 'moved' }] });
    expect(second).toMatchObject({ ok: true, lines: [{ outcome: 'moved' }] });
    const [moves] = await sql<{ n: number }[]>`select count(*)::int n from stock_transfers where org_id = ${f.orgId}`;
    expect(moves!.n).toBe(1);
  });

  it('the switch off: nothing moves, the tap fails and the page says it is not a stockroom phone', async () => {
    const f = await setup('s3swoff');
    await stockroomSignInAction(f.form);
    await sql`update pos_tablet_pairings set stockroom_enabled = false where id = ${f.pairingId}`;
    await expect(stockroomPutAwayAction({ requestId: crypto.randomUUID(), roomId: f.kitchenId, lines: [{ itemId: f.porkId, quantity: '37' }], answer: null })).resolves.toEqual({ ok: false, locked: true });
    await expect(stockroomTouchAction()).resolves.toBe(false);
    expect(await source()).toContain('This phone is not a stockroom phone.');
  });

  it('Sign out ends the session and drops the cookie', async () => {
    const f = await setup('s3out');
    await stockroomSignInAction(f.form);
    await stockroomSignOutAction();
    expect(H.jar.has(stockroomCookieName())).toBe(false);
    const [s] = await sql<{ ended_reason: string | null }[]>`select ended_reason from sessions where device_id = ${'stockroom:' + f.pairingId}`;
    expect(s!.ended_reason).toBe('signed_out');
  });
});
