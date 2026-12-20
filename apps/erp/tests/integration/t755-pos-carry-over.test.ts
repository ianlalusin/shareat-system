import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T-755 S1 (audit S-04, DEF-1042) - a batch made on ANOTHER pairing of the store is taken only from a REPLACED tablet (its pairing revoked), only by its SUCCESSOR
 * (the cookie's pairing was made at or after that revocation). The route is called as a route would be (real Request, real cookies, real Postgres on a "_test"
 * database); the tablets are made and removed through the real `setUpStoreTablet` / `unpairPosTablet`, never by raw stamps.
 *
 *   live other tablet                      -> 409 POS_PAIRING_MISMATCH, the "still set up" sentence, nothing stored, the origin's slots untouched
 *   revoked origin + successor             -> accepted (a replace in ONE transaction included), one carried_over audit row
 *   revoked origin + a tablet older than the revocation -> 409 POS_PAIRING_MISMATCH, the "replaced before this one" sentence, nothing stored
 * The quarantine replay of a carried row is unchanged (ruling 1b): test 5 below, and t563 "F4".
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
    throw new Error('notFound() called');
  },
}));

import { POS_TABLET_COOKIE, unpairPosTablet } from '@shareat/auth';
import { setUpStoreTablet } from '../../../../packages/domain/src/pos/tablet-setup';
import { POS_PAIRING_NOT_SUCCESSOR, POS_PAIRING_ORIGIN_LIVE, replayQuarantinedEvent } from '../../../../packages/domain/src/pos';
import { asOrg, auditRows, closeAll, counts, eventsOf, fixture, pinSession, plainDay, receiptOfSession, sql, type Fx } from '../../../../packages/domain/tests/integration/_fixtures/t525-pos';

afterAll(closeAll);
afterEach(() => {
  vi.restoreAllMocks();
});
beforeEach(() => {
  state.cookie = '';
});

const ORIGIN_LIVE = 'These sales were made on another tablet that is still set up at this store, so this tablet cannot send them. A manager can remove or replace the old tablet in Settings, then they can be sent.';
const NOT_SUCCESSOR = 'These sales were made on a tablet that was replaced before this one was set up, so this tablet cannot send them. Ask a manager to check the tablets set up at this store.';

async function postBatch(cookieToken: string, body: unknown): Promise<Response> {
  const { POST } = await import('../../src/app/api/pos/events/route');
  state.cookie = `${POS_TABLET_COOKIE}=${cookieToken}`;
  return POST(new Request('http://localhost:9008/api/pos/events', { method: 'POST', headers: { cookie: state.cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) }));
}
const results = async (res: Response) => ((await res.json()) as { results: { seq: number; status: string; error?: string }[] }).results;

const setUp = (f: Fx, label: string, o: { replacePairingId?: string; replaceConfirm?: string } = {}) =>
  asOrg(f.orgId, (tx) => setUpStoreTablet(tx, f.manager, { storeId: f.storeId, label, deviceToken: null, replacePairingId: o.replacePairingId ?? null, replaceConfirm: o.replaceConfirm ?? '' }));
const unpair = (f: Fx, pairingId: string, label: string) => asOrg(f.orgId, (tx) => unpairPosTablet(tx, f.manager, { pairingId, confirmLabel: label }));
const labelOf = async (id: string) => (await sql<{ label: string }[]>`select label from pos_tablet_pairings where id = ${id}`)[0]!.label;
const carriedAudit = (f: Fx) => auditRows(f, 'pos_events.carried_over');
/** A person signed in on the origin half an hour ago and still signed in when it goes: the real replace / un-pair ends the session after the events were made. */
const signedInOn = (f: Fx, pairingId: string) => pinSession(f, f.counterId, { pairingId, issuedAt: new Date(Date.now() - 30 * 60e3) });

async function expectNothingWritten(f: Fx) {
  expect(await counts(f)).toMatchObject({ events: 0, receipts: 0, sessions: 0, lines: 0 });
  expect(await eventsOf(f)).toHaveLength(0);
  expect(await carriedAudit(f)).toHaveLength(0);
}

describe('T-755 S1 - carry-over only from a replaced tablet, only by its successor', () => {
  it('the exported sentences are the ones a manager reads', () => {
    expect(POS_PAIRING_ORIGIN_LIVE).toBe(ORIGIN_LIVE);
    expect(POS_PAIRING_NOT_SUCCESSOR).toBe(NOT_SUCCESSOR);
  });

  it('1. a LIVE other tablet of the store cannot send into the origin tablet: 409, the sentence, nothing stored, the origin\'s slots untouched', async () => {
    const f = await fixture();
    const t1 = f.pairingId;
    const t2 = await setUp(f, 'Tablet 2');
    await signedInOn(f, t1);
    const day = plainDay(f, 1);

    const res = await postBatch(t2.token, { pairingId: t1, events: day.events });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ ok: false, error: ORIGIN_LIVE, code: 'POS_PAIRING_MISMATCH' });
    await expectNothingWritten(f);

    // the origin's own slots are free: its real events are applied, not in conflict
    const own = await postBatch(f.pairingToken, { pairingId: t1, events: day.events });
    expect((await results(own)).map((r) => r.status)).toEqual(['applied', 'applied', 'applied']);
    expect((await counts(f)).receipts).toBe(1);
    expect(await carriedAudit(f)).toHaveLength(0);
  });

  it('2. replace in ONE transaction (real set-up): revoked_at and paired_at are the same instant, the successor carries the queue, one carried_over audit row', async () => {
    const f = await fixture();
    const t1 = f.pairingId;
    await signedInOn(f, t1);
    const day = plainDay(f, 1);
    const t2 = await setUp(f, 'Counter 2', { replacePairingId: t1, replaceConfirm: await labelOf(t1) });

    const [stamps] = await sql<{ revoked_at: Date; paired_at: Date }[]>`
      select o.revoked_at, n.paired_at from pos_tablet_pairings o, pos_tablet_pairings n where o.id = ${t1} and n.id = ${t2.pairingId}`;
    expect(stamps!.paired_at.getTime(), "both stamps are the transaction's now()").toBe(stamps!.revoked_at.getTime());

    const res = await postBatch(t2.token, { pairingId: t1, events: day.events });
    expect(res.status).toBe(200);
    expect((await results(res)).map((r) => r.status)).toEqual(['applied', 'applied', 'applied']);
    expect((await eventsOf(f)).map((r) => r.pairing_id)).toEqual([t1, t1, t1]);
    expect((await counts(f)).receipts).toBe(1);
    const audit = await carriedAudit(f);
    expect(audit).toHaveLength(1);
    expect(audit[0]!.after).toMatchObject({ fromPairingId: t1, toPairingId: t2.pairingId, count: 3 });
  });

  it("3. un-pair, then pair again (two transactions): the new tablet carries the old one's queue", async () => {
    const f = await fixture();
    const t1 = f.pairingId;
    await signedInOn(f, t1);
    const day = plainDay(f, 1);
    await unpair(f, t1, await labelOf(t1));
    const t3 = await setUp(f, 'Counter 3');
    // a removed tablet's till is not handed on silently (T-676 R2): the manager moves it to the new tablet, as the Tills page does
    await sql`update pos_terminals set pairing_id = null where pairing_id = ${t3.pairingId}`;
    await sql`update pos_terminals set pairing_id = ${t3.pairingId} where org_id = ${f.orgId} and store_id = ${f.storeId} and terminal_no = 1`;

    const res = await postBatch(t3.token, { pairingId: t1, events: day.events });
    expect(res.status).toBe(200);
    expect((await results(res)).map((r) => r.status)).toEqual(['applied', 'applied', 'applied']);
    expect(await carriedAudit(f)).toHaveLength(1);
  });

  it("4. a tablet OLDER than the revocation cannot carry the revoked tablet's queue: 409, the sentence, nothing stored", async () => {
    const f = await fixture();
    const t1 = f.pairingId;
    const t2 = await setUp(f, 'Tablet 2'); // live, made BEFORE t1 is given up
    await signedInOn(f, t1);
    const day = plainDay(f, 1);
    await unpair(f, t1, await labelOf(t1));

    const res = await postBatch(t2.token, { pairingId: t1, events: day.events });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ ok: false, error: NOT_SUCCESSOR, code: 'POS_PAIRING_MISMATCH' });
    await expectNothingWritten(f);
  });

  it('5. a carried row quarantined at arrival still replays under a manager (ruling 1b: replayQuarantined is unchanged)', async () => {
    const f = await fixture();
    const t1 = f.pairingId;
    await signedInOn(f, t1);
    const day = plainDay(f, 1);
    const t2 = await setUp(f, 'Counter 2', { replacePairingId: t1, replaceConfirm: await labelOf(t1) });
    // the till still points at the replaced tablet, so the carried sale is quarantined; once the till follows the live tablet the manager replays it
    await sql`update pos_terminals set pairing_id = ${t1} where org_id = ${f.orgId} and store_id = ${f.storeId} and terminal_no = 1`;
    const res = await postBatch(t2.token, { pairingId: t1, events: day.events });
    expect((await results(res)).map((r) => r.status)).toEqual(['applied', 'applied', 'quarantined']);
    await sql`update pos_terminals set pairing_id = ${t2.pairingId} where org_id = ${f.orgId} and store_id = ${f.storeId} and terminal_no = 1`;
    const [row] = await sql<{ id: string }[]>`select id from pos_events where org_id = ${f.orgId} and kind = 'sale.completed'`;
    expect(await asOrg(f.orgId, (tx) => replayQuarantinedEvent(tx, f.manager, { storeId: f.storeId, eventId: row!.id }))).toEqual({ replayed: true });
    expect(await receiptOfSession(day.sessionId)).toBeDefined();
  });
});
