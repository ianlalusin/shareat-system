import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T-668 S2 - the Kitchen Server Actions for serving and cancelling in PARTS (`apps/erp/src/app/pos/kitchen/actions.ts`), driven as functions with REAL Postgres and the real
 * domain. Only the session, `next/cache` and `next/navigation` are replaced.
 *   serveLineAction({ qty })  serves that many; more than is left is refused in plain words; "Mark all served" (serveAllAction) serves only what is LEFT on each line
 *   cancelLineAction          reason required; Kitchen Staff may; a person with neither serve_pos_ticket nor record_sale may not; the store's manager-PIN setting applies
 *                             (no PIN -> needsPin; wrong PIN -> refused; right PIN -> cancelled and the manager recorded)
 */
const HOLD = vi.hoisted(() => ({ actor: null as null | { orgId: string; personId: string } }));
vi.mock('../../src/lib/session', () => {
  const resolved = () => ({ actor: HOLD.actor!, sessionId: 'session-1', credentialKind: 'pin' as const, storeId: null, expiresAt: new Date('2099-01-01') });
  return {
    requireSession: vi.fn(async () => resolved()),
    requireActor: vi.fn(async () => HOLD.actor!),
    currentSession: vi.fn(async () => resolved()),
    readPosTabletToken: vi.fn(async () => null),
  };
});
vi.mock('next/cache', () => ({ revalidatePath: () => undefined, revalidateTag: () => undefined }));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
  notFound: () => {
    throw new Error('notFound() called');
  },
}));

import { addLines, openStand } from '../../../../packages/domain/src/pos';
import { asOrg, auditRows, closeAll, fixture, makeServer0240, newStand, nowIso, pinOf, sql, uuid, type Fx } from '../../../../packages/domain/tests/integration/_fixtures/t525-pos';
import { putRule } from '../../../../packages/domain/tests/integration/_fixtures/t512-rules';
import { cancelLineAction, serveAllAction, serveLineAction } from '../../src/app/pos/kitchen/actions';

afterAll(closeAll);
afterEach(() => vi.restoreAllMocks());
beforeEach(() => {
  HOLD.actor = null;
});

/** One table with one pork line of `qty` and one cola line of 1. */
async function table(f: Fx, qty: number) {
  const st = await newStand(f);
  const sessionId = uuid();
  const base = { storeId: f.storeId, pairingId: f.pairingId };
  const pork = uuid(), cola = uuid();
  await asOrg(f.orgId, async (tx) => {
    await openStand(tx, f.counter, { ...base, sessionId, mode: 'dine_in', standId: st.id, headsCashier: 2, openedAtDevice: nowIso() });
    await addLines(tx, f.counter, {
      ...base, sessionId,
      lines: [
        { lineId: pork, menuItemId: f.menu.pork.itemId, variantId: f.menu.pork.variantId, qty, addedAtDevice: nowIso() },
        { lineId: cola, menuItemId: f.menu.cola.itemId, variantId: f.menu.cola.variantId, qty: 1, addedAtDevice: new Date(Date.now() + 1000).toISOString() },
      ],
    });
  });
  return { sessionId, pork, cola };
}
const row = async (lineId: string) =>
  (await sql<{ kitchen_status: string; served_qty: number; cancelled_qty: number }[]>`select kitchen_status, served_qty, cancelled_qty from table_session_lines where id = ${lineId}`)[0]!;
const as = (who: { orgId: string; personId: string }) => {
  HOLD.actor = who;
};

describe('serveLineAction with a quantity', () => {
  it('serves 1 of 3, then the rest by default; asking for more than is left is refused in words and changes nothing', async () => {
    const f = await fixture();
    const t = await table(f, 3);
    as(f.kitchen);
    expect(await serveLineAction({ storeId: f.storeId, lineId: t.pork, qty: 1 })).toEqual({ ok: true, wrote: true });
    expect(await row(t.pork)).toEqual({ kitchen_status: 'queued', served_qty: 1, cancelled_qty: 0 });
    expect(await serveLineAction({ storeId: f.storeId, lineId: t.pork, qty: 5 })).toMatchObject({ ok: false, error: expect.stringMatching(/Only 2 .* left to serve/) });
    expect(await serveLineAction({ storeId: f.storeId, lineId: t.pork, qty: 0 })).toMatchObject({ ok: false });
    expect(await row(t.pork)).toEqual({ kitchen_status: 'queued', served_qty: 1, cancelled_qty: 0 });
    expect(await serveLineAction({ storeId: f.storeId, lineId: t.pork })).toEqual({ ok: true, wrote: true });
    expect(await row(t.pork)).toEqual({ kitchen_status: 'served', served_qty: 3, cancelled_qty: 0 });
  });

  it('Mark all served serves only what is LEFT on a part-served line (never more than the table ordered)', async () => {
    const f = await fixture();
    const t = await table(f, 3);
    as(f.kitchen);
    await serveLineAction({ storeId: f.storeId, lineId: t.pork, qty: 1 });
    const res = await serveAllAction({ storeId: f.storeId, lineIds: [t.pork, t.cola] });
    expect(res).toEqual({ ok: true, saved: [t.pork, t.cola], alreadyServed: [], failed: [] });
    expect(await row(t.pork)).toEqual({ kitchen_status: 'served', served_qty: 3, cancelled_qty: 0 });
    expect(await row(t.cola)).toMatchObject({ served_qty: 1 });
    const served = (await auditRows(f, 'pos.line_served')).filter((a) => a.entity_id === t.pork).map((a) => (a.after as { qty: number }).qty);
    expect(served.sort()).toEqual([1, 2]); // 1 by the first tap, the 2 that were left by Mark all served
  });
});

describe('cancelLineAction', () => {
  it('Kitchen Staff cancels what is left (2 of 3 after 1 served); a reason is required; the audit row says how many', async () => {
    const f = await fixture();
    const t = await table(f, 3);
    as(f.kitchen);
    await serveLineAction({ storeId: f.storeId, lineId: t.pork, qty: 1 });
    expect(await cancelLineAction({ storeId: f.storeId, lineId: t.pork, reason: '' })).toMatchObject({ ok: false });
    expect(await row(t.pork)).toMatchObject({ cancelled_qty: 0 });
    expect(await cancelLineAction({ storeId: f.storeId, lineId: t.pork, reason: 'Out of stock' })).toEqual({ ok: true, wrote: true });
    expect(await row(t.pork)).toEqual({ kitchen_status: 'served', served_qty: 1, cancelled_qty: 2 });
    const [a] = (await auditRows(f, 'pos.line_cancelled')).filter((x) => x.entity_id === t.pork);
    expect(a!.after).toMatchObject({ qty: 2, reason: 'Out of stock' });
  });

  it('✗ a Server (neither serve_pos_ticket nor record_sale) is refused and the line is untouched', async () => {
    const f = await fixture();
    const server = await makeServer0240(f);
    const t = await table(f, 2);
    as(server);
    expect(await cancelLineAction({ storeId: f.storeId, lineId: t.pork, reason: 'Out of stock' })).toMatchObject({ ok: false });
    expect(await row(t.pork)).toMatchObject({ kitchen_status: 'queued', cancelled_qty: 0 });
  });

  it('rule ON: no PIN -> needsPin and nothing moves; a wrong PIN is refused; the manager PIN cancels and the manager is recorded', async () => {
    const f = await fixture();
    await putRule(sql, f.orgId, 'pos.require_pin_line_actions', '1.000000', '2000-01-01');
    const t = await table(f, 2);
    as(f.kitchen);
    expect(await cancelLineAction({ storeId: f.storeId, lineId: t.pork, reason: 'Out of stock' })).toMatchObject({ ok: false, needsPin: true });
    expect(await row(t.pork)).toMatchObject({ cancelled_qty: 0 });
    expect(await cancelLineAction({ storeId: f.storeId, lineId: t.pork, reason: 'Out of stock', pin: '000000' })).toMatchObject({ ok: false });
    expect(await row(t.pork)).toMatchObject({ cancelled_qty: 0 });
    const pin = await pinOf(f, f.managerId);
    expect(await cancelLineAction({ storeId: f.storeId, lineId: t.pork, reason: 'Out of stock', pin })).toEqual({ ok: true, wrote: true });
    expect(await row(t.pork)).toMatchObject({ kitchen_status: 'cancelled', cancelled_qty: 2 });
    const [a] = (await auditRows(f, 'pos.line_cancelled')).filter((x) => x.entity_id === t.pork);
    expect((a!.after as { approvedBy?: string }).approvedBy).toBe(f.managerId);
  });

  it('rule OFF: a PIN is never asked (cancelled with none)', async () => {
    const f = await fixture();
    const t = await table(f, 1);
    as(f.kitchen);
    expect(await cancelLineAction({ storeId: f.storeId, lineId: t.cola, reason: 'Wrong order' })).toEqual({ ok: true, wrote: true });
  });
});
