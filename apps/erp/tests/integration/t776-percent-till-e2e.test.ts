import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T-776 - the till's own bill code (projectOrders -> projectBill -> priceBill) with a percent charge, against the server through the real routes,
 * to the centavo: offline from the cached snapshot, and again from the server's table after syncing. Real Postgres on a "_test" database.
 */
const state = vi.hoisted(() => ({ cookie: '' }));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => {
      for (const part of state.cookie.split(';')) {
        const i = part.indexOf('=');
        if (i > 0 && part.slice(0, i).trim() === name) return { name, value: part.slice(i + 1).trim() };
      }
      return undefined;
    },
    set: () => undefined,
    delete: () => undefined,
  }),
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
  notFound: () => {
    throw new Error('notFound() called - the routes must return their own responses');
  },
}));

import { POS_TABLET_COOKIE } from '@shareat/auth';
import { receiptPaperOf } from '../../../../packages/domain/src';
import { createChargeOption, setStoreCharge } from '../../../../packages/domain/src/pos/charge-options';
import { projectBill, toPriceCharges, toPriceLines } from '../../src/app/pos/_payment/bill';
import { chargeAddedEvent, priceBill, saleCompletedEvent } from '../../src/app/pos/_payment/logic';
import { addLinesEvent, seatEvent, type CartLine } from '../../src/app/pos/_orders/payloads';
import { projectOrders, type SessionBody } from '../../src/app/pos/_orders/project';
import { receiptLinesFromPaper } from '../../src/app/pos/receipts/receipt-paper-view';
import type { NewPosEvent, PosEvent } from '../../src/lib/pos-device';
import { asOrg, auditRows, closeAll, fixture, newStand, pinSession, sql, uuid } from '../../../../packages/domain/tests/integration/_fixtures/t525-pos';

afterAll(closeAll);
beforeEach(() => {
  state.cookie = '';
});

async function callRoute(path: string, method: 'GET' | 'POST', cookie: string, body?: unknown, ctx?: unknown): Promise<Response> {
  const mod = (await import(/* @vite-ignore */ path)) as Record<string, (r: Request, c?: unknown) => Promise<Response>>;
  state.cookie = cookie;
  const req = new Request('http://localhost:9008/api/pos/x', {
    method,
    headers: { cookie, ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return mod[method]!(req, ctx);
}

interface Snapshot {
  menu: { menu: Record<string, unknown> };
  stands: { id: string; number: number }[];
  rules: { vatPercentBasisPoints: number; scPwdPercentBasisPoints: number };
  tenders: { id: string; kind: string }[];
  store: { vatRegistered: boolean };
  chargePresets: { id: string; name: string; amount: string; perUnit: boolean; percent?: string }[];
}

async function world() {
  const f = await fixture();
  const session = await pinSession(f, f.counterId);
  const charge = async (name: string, v: { amount?: string; percent?: string }) => {
    const { id } = await asOrg(f.orgId, (tx) => createChargeOption(tx, f.admin, { name, ...v, valueType: v.percent === undefined ? 'amount' : 'percent' }));
    await asOrg(f.orgId, (tx) => setStoreCharge(tx, f.admin, { storeId: f.storeId, chargeOptionId: id, on: true }));
  };
  await charge('Service charge', { percent: '12.5' });
  await charge('Corkage', { amount: '20' });
  const res = await callRoute('../../src/app/api/pos/snapshot/route', 'GET', `${POS_TABLET_COOKIE}=${f.pairingToken}`);
  expect(res.status).toBe(200);
  const snapshot = (await res.json()) as Snapshot;
  return { f, snapshot, cookies: `${POS_TABLET_COOKIE}=${f.pairingToken}; shareat_session=${session}` };
}
type World = Awaited<ReturnType<typeof world>>;

const send = async (w: World, events: PosEvent[]) => {
  const res = await callRoute('../../src/app/api/pos/events/route', 'POST', `${POS_TABLET_COOKIE}=${w.f.pairingToken}`, { pairingId: w.f.pairingId, events });
  expect(res.status).toBe(200);
  return ((await res.json()) as { results: { seq: number; status: string; error?: string }[] }).results;
};

/** The tablet's own steps on the Payment screen: nothing but what it holds. */
function price(w: World, sessionId: string, outbox: PosEvent[], body?: SessionBody) {
  const menu = w.snapshot.menu as never;
  const view = projectOrders({ openStands: body ? ([{ sessionId, standId: body.session.standId, headsCashier: body.session.headsCashier, headsServer: body.session.headsServer }] as never) : null, sessions: body ? { [sessionId]: body } : {} }, outbox, { stands: w.snapshot.stands, menu });
  const bill = projectBill({ sessionId, view: view.sessions[sessionId], body, pending: outbox, menu, presets: [], chargePresets: w.snapshot.chargePresets, extraIds: {} });
  expect(bill.problem).toBeNull();
  const priced = priceBill({ lines: toPriceLines(bill.lines), charges: toPriceCharges(bill.charges ?? []), rules: w.snapshot.rules, vatRegistered: w.snapshot.store.vatRegistered });
  return { bill, priced };
}

describe('T-776 the till prices a percent charge as the server does', () => {
  it('one open bill offline, its lines changing before payment, then synced: every figure matches to the centavo', async () => {
    const w = await world();
    const stand = await newStand(w.f);
    const personId = w.f.counterId;
    const menu = w.snapshot.menu as never;
    const now = new Date(Date.now() + 60_000);
    const pork = (qty: number): CartLine[] => [{ itemId: w.f.menu.pork.itemId, variantId: w.f.menu.pork.variantId, qty }];
    const opened = seatEvent({ personId, menu, newId: uuid, now, standId: stand.id, heads: 2, cart: [] as CartLine[] });
    const sessionId = (opened.payload as { sessionId: string }).sessionId;
    const events: NewPosEvent[] = [
      opened,
      addLinesEvent({ personId, menu, newId: uuid, sessionId, heads: 2, now, cart: pork(1) }),
      ...w.snapshot.chargePresets.map((p) => chargeAddedEvent({ personId, now, chargeId: uuid(), sessionId, presetId: p.id, qty: 1 })),
    ];
    const queue = () => events.map((e, i): PosEvent => ({ ...e, seq: i + 1 }));

    const first = price(w, sessionId, queue());
    // 250.00 x 12.5% = 31.25, plus 20.00
    expect(first.priced).toMatchObject({ total: '250.00', chargeTotal: '51.25', amountDue: '301.25' });

    events.push(addLinesEvent({ personId, menu, newId: uuid, sessionId, heads: 2, now, cart: pork(3) }));
    const offline = price(w, sessionId, queue());
    expect(offline.priced).toMatchObject({ total: '1000.00', chargeTotal: '145.00', amountDue: '1145.00' });

    const results = await send(w, queue());
    expect(results.map((r) => r.status), JSON.stringify(results)).toEqual(events.map(() => 'applied'));
    const res = await callRoute('../../src/app/api/pos/session/[sessionId]/route', 'GET', w.cookies, undefined, { params: Promise.resolve({ sessionId }) });
    expect(res.status).toBe(200);
    const synced = price(w, sessionId, [], (await res.json()) as SessionBody);
    expect(synced.priced.amountDue).toBe(offline.priced.amountDue);
    expect(synced.priced.charges.map((c) => c.amount).sort()).toEqual(offline.priced.charges.map((c) => c.amount).sort());

    const receiptId = uuid();
    const sale = saleCompletedEvent({
      personId, sessionId, receiptId, terminalNo: 1, terminalSeq: 7760, now, online: false, priced: offline.priced,
      tenders: w.snapshot.tenders as never, seniors: [], rows: [{ tenderId: w.f.cash, amount: '1145.00' }],
    });
    expect((await send(w, [{ ...sale, seq: events.length + 1 }])).map((r) => r.status)).toEqual(['applied']);
    const [row] = await sql<{ total: string; charge_total: string }[]>`select total::text, charge_total::text from pos_sales_receipts where id = ${receiptId}`;
    expect(row).toEqual({ total: '1000.00', charge_total: '145.00' });
    for (const action of ['pos.sale_recompute_mismatch', 'pos.sale_payment_variance']) expect(await auditRows(w.f, action)).toHaveLength(0);

    const paper = await asOrg(w.f.orgId, (tx) => receiptPaperOf(tx, w.f.counter, { storeId: w.f.storeId, receiptId }));
    const printed = receiptLinesFromPaper(paper, { storeName: 'Store', vatRegistered: true, identity: null, mode: 'test' } as never, { width: 58, font: 'normal' }).join('\n');
    expect(printed).toMatch(/Service charge 12\.5%\s+125\.00/);
    expect(printed).toMatch(/AMOUNT DUE\s+1,145\.00/);
  });
});
