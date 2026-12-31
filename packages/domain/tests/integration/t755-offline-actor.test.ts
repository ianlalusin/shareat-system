import { afterAll, describe, expect, it } from 'vitest';

/**
 * T-755 S2 (audit S-04, DEF-1042) - the tablet says when an event was made under an OFFLINE sign-in (`offlineActor: true` on the envelope). The server RECORDS it and stops
 * self-approval; it refuses nothing new.
 *   - one `pos_events.offline_actor` audit row per batch and person (store, pairing, person, count, first and last seq);
 *   - `gateLineAction`: a flagged event's own person never satisfies the approval by holding approve_pos_correction. It needs the signed token, or (with `offline: true`) falls to
 *     the existing `pos.line_action_unapproved` path. An unflagged event is judged exactly as before;
 *   - an envelope with no field (an old cached shell) behaves exactly as today; a non-boolean field is the existing invalid-event answer.
 * Real inbox, real Postgres ("_test" database).
 */
import { catalogueEntry } from '@shareat/db';
import { asOrg, auditRows, closeAll, counts, eventsOf, ev, fixture, linesAddedPayload, newStand, nowIso, pinOf, plainDay, signedIn, sql, standOpenedPayload, uuid, type Ev, type Fx } from './_fixtures/t525-pos';
import { putRule } from './_fixtures/t512-rules';
import * as inbox from '../../src/pos/inbox';
import { grantLineApproval } from '../../src/pos/line-approval';
import { actorOf } from './_fixtures/t525-pos';

afterAll(closeAll);

const KEY = 'pos.require_pin_line_actions';
const NEED_PIN = 'A manager PIN is needed for this. Ask a manager.';
const REAL = {};
const flagged = (e: Ev, on = true): Ev & { offlineActor?: boolean } => (on ? { ...e, offlineActor: true } : e);
const pairingOf = (f: Fx) => ({ pairingId: f.pairingId, orgId: f.orgId, storeId: f.storeId });
const offlineRows = (f: Fx) => auditRows(f, 'pos_events.offline_actor');

describe('T-755 S2 - the envelope', () => {
  const base = (extra: Record<string, unknown>) => ({ events: [{ seq: 1, kind: 'lines.added', personId: uuid(), occurredAtDevice: nowIso(), payload: {}, ...extra }] });

  it('the audit action is catalogued', () => {
    expect(catalogueEntry('pos_events.offline_actor')).toBeDefined();
  });

  it('an envelope without the field parses as before (an old cached shell): no flag on the event', () => {
    const r = inbox.parsePosEvents(base({}));
    expect(r.ok).toBe(true);
    if (r.ok) expect('offlineActor' in r.events[0]!).toBe(false);
  });

  it('true is carried; false means no flag', () => {
    const t = inbox.parsePosEvents(base({ offlineActor: true }));
    expect(t.ok && t.events[0]!.offlineActor).toBe(true);
    const f = inbox.parsePosEvents(base({ offlineActor: false }));
    expect(f.ok && f.events[0]!.offlineActor).toBeUndefined();
  });

  it.each([['yes'], [1], [0], [null], [{}], [[]]])('a non-boolean offlineActor (%j) is the invalid-event answer', (bad) => {
    const r = inbox.parsePosEvents(base({ offlineActor: bad }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe('Event 1: offlineActor must be true or false.');
  });
});

describe('T-755 S2 - the audit row (one per batch and person)', () => {
  it('a flagged batch writes exactly one row per person with store, pairing, person, count, first and last seq; an unflagged event of the batch is not counted', async () => {
    const f = await fixture();
    await signedIn(f, f.counterId, f.adminId);
    const [s1, s2, s3] = [uuid(), uuid(), uuid()];
    const events = [
      flagged(ev(1, 'stand.opened', f.counterId, standOpenedPayload(s1, (await newStand(f)).id))),
      flagged(ev(2, 'lines.added', f.counterId, linesAddedPayload(s1, [{ lineId: uuid(), item: f.menu.pork, qty: 1 }]))),
      ev(3, 'stand.opened', f.counterId, standOpenedPayload(s2, (await newStand(f)).id)), // unflagged
      flagged(ev(4, 'stand.opened', f.adminId, standOpenedPayload(s3, (await newStand(f)).id))),
      flagged(ev(5, 'lines.added', f.counterId, linesAddedPayload(s1, [{ lineId: uuid(), item: f.menu.cola, qty: 1 }]))),
    ];
    const r = await inbox.applyPosEvents({ pairing: pairingOf(f), events }, REAL);
    expect(r.results.map((x) => x.status)).toEqual(['applied', 'applied', 'applied', 'applied', 'applied']);
    const rows = await offlineRows(f);
    expect(rows).toHaveLength(2);
    const byPerson = new Map(rows.map((x) => [(x.after as { personId: string }).personId, x]));
    expect(byPerson.get(f.counterId)!.after).toEqual({ pairingId: f.pairingId, personId: f.counterId, count: 3, firstSeq: 1, lastSeq: 5 });
    expect(byPerson.get(f.adminId)!.after).toEqual({ pairingId: f.pairingId, personId: f.adminId, count: 1, firstSeq: 4, lastSeq: 4 });
    for (const x of rows) {
      expect(x.store_id).toBe(f.storeId);
      expect(x.entity_id).toBe(f.pairingId);
    }
  });

  it('an unflagged batch (and one with offlineActor: false) writes none; the day applies exactly as before', async () => {
    const f = await fixture();
    await signedIn(f, f.counterId);
    const day = plainDay(f, 1);
    const r = await inbox.applyPosEvents({ pairing: pairingOf(f), events: day.events }, REAL);
    expect(r.results.map((x) => x.status)).toEqual(['applied', 'applied', 'applied']);
    expect(await offlineRows(f)).toHaveLength(0);
    expect((await counts(f)).receipts).toBe(1);

    const g = await fixture();
    await signedIn(g, g.counterId);
    const parsed = inbox.parsePosEvents({ events: plainDay(g, 1).events.map((e) => ({ ...e, offlineActor: false })) });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) await inbox.applyPosEvents({ pairing: pairingOf(g), events: parsed.events }, REAL);
    expect(await offlineRows(g)).toHaveLength(0);
  });

  it('a resent flagged batch (duplicates) writes no second row; a flagged event that was quarantined still counts', async () => {
    const f = await fixture();
    await signedIn(f, f.counterId);
    const s = uuid();
    const open = flagged(ev(1, 'stand.opened', f.counterId, standOpenedPayload(s, (await newStand(f)).id)));
    const bad = flagged(ev(2, 'heads.set', f.counterId, { sessionId: uuid(), headsCashier: 2 })); // a table that does not exist: refused, quarantined
    await inbox.applyPosEvents({ pairing: pairingOf(f), events: [open, bad] }, REAL);
    const first = await offlineRows(f);
    expect(first).toHaveLength(1);
    expect((first[0]!.after as { count: number }).count).toBe(2);
    await inbox.applyPosEvents({ pairing: pairingOf(f), events: [open, bad] }, REAL);
    expect(await offlineRows(f)).toHaveLength(1);
  });
});

describe('T-755 S2 - a flagged event never self-approves a line action', () => {
  const KEYON = (f: Fx) => putRule(sql, f.orgId, KEY, '1.000000', '2000-01-01');
  let n = 0;
  async function table() {
    const f = await fixture();
    await signedIn(f, f.counterId, f.adminId);
    const sessionId = uuid();
    const lineId = uuid();
    const run = async (e: Ev) => (await inbox.applyPosEvents({ pairing: pairingOf(f), events: [e] }, REAL)).results[0]!;
    expect((await run(ev(++n, 'stand.opened', f.counterId, standOpenedPayload(sessionId, (await newStand(f)).id)))).status).toBe('applied');
    expect((await run(ev(++n, 'lines.added', f.counterId, linesAddedPayload(sessionId, [{ lineId, item: f.menu.pork, qty: 2 }])))).status).toBe('applied');
    await KEYON(f);
    return { f, sessionId, lineId, run };
  }
  const cancel = (t: Awaited<ReturnType<typeof table>>, o: { flag: boolean; extra?: Record<string, unknown>; who?: string }) =>
    t.run(flagged(ev(++n, 'line.cancelled', o.who ?? t.f.adminId, { lineId: t.lineId, reason: 'Wrong order', ...(o.extra ?? {}) }), o.flag));
  const lineStatus = async (id: string) => (await sql<{ s: string }[]>`select kitchen_status s from table_session_lines where id = ${id}`)[0]!.s;
  const cancelledAudit = (f: Fx) => auditRows(f, 'pos.line_cancelled');
  const unapproved = (f: Fx) => auditRows(f, 'pos.line_action_unapproved');

  it('the same action UNFLAGGED by a person who holds approve_pos_correction IS self-approved, as today', async () => {
    const t = await table();
    const r = await cancel(t, { flag: false });
    expect(r.status).toBe('applied');
    expect(await lineStatus(t.lineId)).toBe('cancelled');
    expect((await cancelledAudit(t.f))[0]!.after).toMatchObject({ approvedBy: t.f.adminId });
    expect(await unapproved(t.f)).toHaveLength(0);
  });

  it('FLAGGED, no token, not marked offline: refused with the manager-PIN sentence, nothing changed', async () => {
    const t = await table();
    const r = await cancel(t, { flag: true });
    expect(r.status).toBe('quarantined');
    expect(r.error).toContain(NEED_PIN);
    expect(await lineStatus(t.lineId)).not.toBe('cancelled');
    expect(await cancelledAudit(t.f)).toHaveLength(0);
    expect(await unapproved(t.f)).toHaveLength(0);
    expect((await eventsOf(t.f)).filter((e) => e.kind === 'line.cancelled').map((e) => e.status)).toEqual(['quarantined']);
  });

  it('FLAGGED, marked offline, no token: applied through the existing unapproved path (audited for a manager), nobody recorded as approver', async () => {
    const t = await table();
    const r = await cancel(t, { flag: true, extra: { offline: true } });
    expect(r.status).toBe('applied');
    expect(await lineStatus(t.lineId)).toBe('cancelled');
    expect(await unapproved(t.f)).toHaveLength(1);
    expect((await cancelledAudit(t.f))[0]!.after).not.toHaveProperty('approvedBy');
  });

  it('FLAGGED with a valid manager token: applied, the approver is the token holder, not the event\'s own person', async () => {
    const t = await table();
    const approval = await asOrg(t.f.orgId, async (tx) =>
      grantLineApproval(tx, actorOf(t.f.orgId, t.f.counterId), { storeId: t.f.storeId, pairingId: t.f.pairingId, pin: await pinOf(t.f, t.f.managerId), action: 'line.cancelled', targetId: t.lineId }, {}),
    );
    const r = await cancel(t, { flag: true, extra: { approval } });
    expect(r.status).toBe('applied');
    expect((await cancelledAudit(t.f))[0]!.after).toMatchObject({ approvedBy: t.f.managerId });
    expect(await unapproved(t.f)).toHaveLength(0);
  });

  it('a flagged line action still leaves the audit row for the batch', async () => {
    const t = await table();
    await cancel(t, { flag: true, extra: { offline: true } });
    const rows = await offlineRows(t.f);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.after).toMatchObject({ personId: t.f.adminId, count: 1 });
  });

  it('a manager\'s replay of a quarantined flagged event is approved by the replaying manager (ruling 1b: replay unchanged)', async () => {
    const t = await table();
    expect((await cancel(t, { flag: true })).status).toBe('quarantined');
    const row = (await eventsOf(t.f)).find((e) => e.kind === 'line.cancelled')!;
    const r = await asOrg(t.f.orgId, (tx) => inbox.replayQuarantinedEvent(tx, t.f.manager, { storeId: t.f.storeId, eventId: row.id }, REAL));
    expect(r).toEqual({ replayed: true });
    expect(await lineStatus(t.lineId)).toBe('cancelled');
    expect((await cancelledAudit(t.f))[0]!.after).toMatchObject({ approvedBy: t.f.managerId });
  });
});
