import { afterAll, describe, expect, it } from 'vitest';

/**
 * T-731 (diner app C5) - diner feedback on real PostgreSQL. docs/tasks/731-diner-feedback.md "Tests". Every test names the ruling it kills.
 * MUTANT INDEX: the unique index diner_feedback_one_per_device_key dropped or keyed on the session alone; the closed window not read (or read from a constant); the alert flag hard-coded;
 * the Google link withheld at any rating while the store has one, or offered with no link; a participant of another table accepted (the restrictive insert policy dropped); the diner role granted
 * suggestion or name; authorize removed from listFeedbackAlerts / acknowledgeFeedbackAlert / listFeedback / setStoreReviewLink; the purge not unlinking the participant; the report not filtering by store.
 */
import { AuthorizationError } from '@shareat/auth';
import { RefusalError, dinerFeedbackRepo, withDinerPrincipal, withSystemOrgPrincipal } from '@shareat/db';
import {
  acknowledgeFeedbackAlert,
  getDinerFeedbackState,
  issueDinerJoinCode,
  joinTableByCode,
  listFeedback,
  countFeedbackAlerts,
  listFeedbackAlerts,
  setStoreReviewLink,
  submitDinerFeedback,
  type JoinLinkDeps,
} from '../../src/diner';
import { purgeLobbyPersonalData } from '../../src/lobby/purge';
import { openStand } from '../../src/pos';
import { asOrg, closeAll, fixture, makeStaff, newStand, nowIso, sql, uuid, type Fx } from './_fixtures/t525-pos';

afterAll(closeAll);

const LINK: JoinLinkDeps = { secret: 'x'.repeat(40), baseUrl: 'https://diner.example.test' };
const GOOGLE = 'https://g.page/r/shareat-lipa/review';

async function setRule(f: Fx, key: string, value: string): Promise<void> {
  await sql`insert into business_rule_values (org_id, key, value, effective_from, reason) values (${f.orgId}, ${key}, ${value}, '2000-01-01', 'T-731 test')`;
}
async function appOn(f: Fx): Promise<void> {
  await setRule(f, 'customer.app_enabled', '1');
  await sql`update pos_stores set diner_app_enabled = true where org_id = ${f.orgId} and store_id = ${f.storeId}`;
}
async function openTable(f: Fx): Promise<string> {
  const stand = await newStand(f);
  const sessionId = uuid();
  await asOrg(f.orgId, (tx) => openStand(tx, f.counter, { storeId: f.storeId, pairingId: f.pairingId, sessionId, mode: 'dine_in', standId: stand.id, headsCashier: 4, openedAtDevice: nowIso(), lines: [] } as never));
  return sessionId;
}
/** An open table with the app on, and `n` phones joined: their who-records. */
async function tableWithPhones(f: Fx, n = 2): Promise<{ sessionId: string; phones: { orgId: string; sessionId: string; participantId: string }[] }> {
  const sessionId = await openTable(f);
  await sql`update table_sessions set heads_cashier = greatest(heads_cashier, ${n}) where id = ${sessionId}`; // seat limit = billed heads (T-721): seat every phone
  const issued = await asOrg(f.orgId, (tx) => issueDinerJoinCode(tx, f.counter, { storeId: f.storeId, sessionId, pairingId: null as string | null }, LINK));
  const phones = [];
  for (let i = 0; i < n; i++) {
    const j = await withDinerPrincipal(f.orgId, (tx) => joinTableByCode(tx, { orgId: f.orgId, deviceHash: `dev-${sessionId}-${i}`, ipHash: `ip-${i}` }, issued.code));
    phones.push({ orgId: f.orgId, sessionId, participantId: j.participantId });
  }
  return { sessionId, phones };
}
/** Voids the table `hoursAgo` hours ago (the closing moment the window reads). */
async function closeTable(f: Fx, sessionId: string, hoursAgo: number): Promise<void> {
  await sql`update table_sessions set status = 'voided', voided_by = ${f.adminId}, void_reason = 'T-731 test', voided_at_device = now() - make_interval(hours => ${hoursAgo}) where id = ${sessionId}`;
}
async function refusalOf(p: Promise<unknown>): Promise<string> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'expected a refusal').toBeInstanceOf(RefusalError);
  return (err as RefusalError).userMessage;
}
async function auditCount(f: Fx, action: string): Promise<number> {
  const [r] = await sql<{ n: number }[]>`select count(*)::int n from audit_log where org_id = ${f.orgId} and action = ${action}`;
  return r!.n;
}
const rows = (f: Fx) => sql<{ rating: number; participant_id: string | null; alert: boolean; suggestion: string | null; name: string | null }[]>`select rating, participant_id, alert, suggestion, name from diner_feedback where org_id = ${f.orgId} order by created_at, id`;
/** The Manila business day (UTC+8, no daylight saving), the day the database stamps. */
const today = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);

describe('ruling 1: one feedback per device per table visit', () => {
  it('a second send from the same phone is refused in plain words; another phone at the table may send its own [kills: unique index dropped / keyed on session only]', async () => {
    const f = await fixture();
    await appOn(f);
    const { phones } = await tableWithPhones(f, 2);
    await submitDinerFeedback(phones[0]!, { rating: 5, suggestion: 'Lovely', name: 'Ana' });
    expect(await refusalOf(submitDinerFeedback(phones[0]!, { rating: 1 }))).toBe('You already sent feedback for this visit. Thank you!');
    await submitDinerFeedback(phones[1]!, { rating: 3 });
    const all = await rows(f);
    expect(all.map((r) => r.rating)).toEqual([5, 3]);
    expect(all.map((r) => r.participant_id)).toEqual([phones[0]!.participantId, phones[1]!.participantId]);
  });

  it('the state on reload says sent, with the stars [kills: no already-sent state]', async () => {
    const f = await fixture();
    await appOn(f);
    const { phones } = await tableWithPhones(f, 2);
    expect(await getDinerFeedbackState(phones[0]!)).toEqual({ sent: false, rating: null, outcome: null });
    await submitDinerFeedback(phones[0]!, { rating: 4 });
    expect(await getDinerFeedbackState(phones[0]!)).toMatchObject({ sent: true, rating: 4 });
    expect((await getDinerFeedbackState(phones[1]!)).sent).toBe(false);
  });

  it('the database alone refuses two rows for one device (two racing taps) [kills: the check living only in the application]', async () => {
    const f = await fixture();
    await appOn(f);
    const { sessionId, phones } = await tableWithPhones(f, 1);
    await sql`insert into diner_feedback (org_id, store_id, session_id, participant_id, rating) values (${f.orgId}, ${f.storeId}, ${sessionId}, ${phones[0]!.participantId}, 5)`;
    await expect(sql`insert into diner_feedback (org_id, store_id, session_id, participant_id, rating) values (${f.orgId}, ${f.storeId}, ${sessionId}, ${phones[0]!.participantId}, 4)`).rejects.toMatchObject({ code: '23505' });
  });
});

describe('ruling 2: open, or closed within the window', () => {
  it('a table closed 1 h ago accepts; closed 3 h ago says the visit has ended; the window is the business rule [kills: a constant window / no window]', async () => {
    const f = await fixture();
    await appOn(f);
    const a = await tableWithPhones(f, 1);
    await closeTable(f, a.sessionId, 1);
    await submitDinerFeedback(a.phones[0]!, { rating: 4 });
    const b = await tableWithPhones(f, 1);
    await closeTable(f, b.sessionId, 3);
    expect(await refusalOf(submitDinerFeedback(b.phones[0]!, { rating: 4 }))).toBe('This visit has ended.');
    await setRule(f, 'customer.feedback_hours_after_close', '4');
    await submitDinerFeedback(b.phones[0]!, { rating: 4 });
    expect((await rows(f)).length).toBe(2);
  });

  it('a void time in the future (tablet clock ahead) is clamped to now: it still closes the window, never negative [kills: tablet clock trusted as is]', async () => {
    const f = await fixture();
    await appOn(f);
    const a = await tableWithPhones(f, 1);
    await closeTable(f, a.sessionId, -5);
    const ago = await withSystemOrgPrincipal(f.orgId, (tx) => dinerFeedbackRepo.sessionClosedAgoSeconds(tx, f.orgId, f.storeId, a.sessionId));
    expect(ago).not.toBeNull();
    expect(ago!).toBeGreaterThanOrEqual(0);
    expect(ago!).toBeLessThan(60);
    await submitDinerFeedback(a.phones[0]!, { rating: 4 });
  });

  it('a paid table whose receipt has not synced yet (no closing moment on record) is inside the window [kills: null treated as outside]', async () => {
    const f = await fixture();
    await appOn(f);
    const a = await tableWithPhones(f, 1);
    await sql`update table_sessions set status = 'paid' where id = ${a.sessionId}`;
    await submitDinerFeedback(a.phones[0]!, { rating: 5 });
    expect((await rows(f)).length).toBe(1);
  });

  it('a purged participant gets the plain "This visit has ended." refusal, not a database error [kills: purged_at not checked]', async () => {
    const f = await fixture();
    await appOn(f);
    const a = await tableWithPhones(f, 1);
    await sql`update diner_participants set device_hash = null, ip_hash = null, purged_at = now() where id = ${a.phones[0]!.participantId}`;
    expect(await refusalOf(submitDinerFeedback(a.phones[0]!, { rating: 5 }))).toBe('This visit has ended.');
    await expect(getDinerFeedbackState(a.phones[0]!)).rejects.toMatchObject({ code: 'DINER_FEEDBACK_CLOSED' });
    expect((await rows(f)).length).toBe(0);
  });

  it('a revoked phone and an app that is off are refused before anything is written [kills: participant not checked / switches not consulted]', async () => {
    const f = await fixture();
    await appOn(f);
    const { sessionId, phones } = await tableWithPhones(f, 2);
    await sql`update diner_participants set revoked_at = now() where id = ${phones[0]!.participantId}`;
    await expect(submitDinerFeedback(phones[0]!, { rating: 5 })).rejects.toMatchObject({ code: 'DINER_ENDED' });
    await expect(submitDinerFeedback({ ...phones[1]!, sessionId: uuid() }, { rating: 5 })).rejects.toMatchObject({ code: 'DINER_ENDED' });
    await sql`update pos_stores set diner_app_enabled = false where org_id = ${f.orgId} and store_id = ${f.storeId}`;
    await expect(submitDinerFeedback(phones[1]!, { rating: 5 })).rejects.toMatchObject({ code: 'DINER_OFF' });
    expect((await rows(f)).length).toBe(0);
    expect(sessionId).toBeTruthy();
  });
});

describe('ruling 3: low stars alert a manager', () => {
  it('1-2 stars raise an alert, 3 does not; the line moves with the rule [kills: alert hard-coded]', async () => {
    const f = await fixture();
    await appOn(f);
    const { phones } = await tableWithPhones(f, 3);
    expect((await submitDinerFeedback(phones[0]!, { rating: 2 })).managerAlerted).toBe(true);
    expect((await submitDinerFeedback(phones[1]!, { rating: 3 })).managerAlerted).toBe(false);
    await setRule(f, 'customer.feedback_alert_max_stars', '3');
    expect((await submitDinerFeedback(phones[2]!, { rating: 3 })).managerAlerted).toBe(true);
    expect((await rows(f)).map((r) => r.alert)).toEqual([true, false, true]);
  });

  it('the manager lists the store\'s open alerts and acknowledges one; it leaves the list and is audited [kills: ack unaudited / list not filtered]', async () => {
    const f = await fixture();
    await appOn(f);
    const { phones } = await tableWithPhones(f, 2);
    await submitDinerFeedback(phones[0]!, { rating: 1, suggestion: 'Cold food', name: 'Ben' });
    await submitDinerFeedback(phones[1]!, { rating: 5 });
    const list = await asOrg(f.orgId, (tx) => listFeedbackAlerts(tx, f.manager, { storeId: f.storeId }));
    expect(list.count).toBe(1);
    expect(list.alerts[0]).toMatchObject({ rating: 1, suggestion: 'Cold food', name: 'Ben', tableLabel: expect.stringContaining('Stand') });
    const id = list.alerts[0]!.id;
    expect(await asOrg(f.orgId, (tx) => acknowledgeFeedbackAlert(tx, f.manager, { storeId: f.storeId, feedbackId: id }))).toEqual({ outcome: 'acknowledged' });
    expect(await asOrg(f.orgId, (tx) => acknowledgeFeedbackAlert(tx, f.manager, { storeId: f.storeId, feedbackId: id }))).toEqual({ outcome: 'unchanged' });
    expect((await asOrg(f.orgId, (tx) => listFeedbackAlerts(tx, f.manager, { storeId: f.storeId }))).count).toBe(0);
    expect(await auditCount(f, 'diner_feedback.alert_acknowledged')).toBe(1);
    const [a] = await sql<{ payload: string }[]>`select (before::text || after::text) as payload from audit_log where org_id = ${f.orgId} and action = 'diner_feedback.alert_acknowledged'`;
    expect(a!.payload).not.toContain('Cold food');
    expect(a!.payload).not.toContain('Ben');
  });

  it('the POS badge is a COUNT of open alerts (not the rows); it drops on acknowledge and is gated [kills: badge loading rows / authorize removed]', async () => {
    const f = await fixture();
    await appOn(f);
    const { phones } = await tableWithPhones(f, 3);
    await submitDinerFeedback(phones[0]!, { rating: 1 });
    await submitDinerFeedback(phones[1]!, { rating: 2 });
    await submitDinerFeedback(phones[2]!, { rating: 5 });
    expect(await asOrg(f.orgId, (tx) => countFeedbackAlerts(tx, f.manager, { storeId: f.storeId }))).toEqual({ count: 2 });
    const list = await asOrg(f.orgId, (tx) => listFeedbackAlerts(tx, f.manager, { storeId: f.storeId }));
    await asOrg(f.orgId, (tx) => acknowledgeFeedbackAlert(tx, f.manager, { storeId: f.storeId, feedbackId: list.alerts[0]!.id }));
    expect(await asOrg(f.orgId, (tx) => countFeedbackAlerts(tx, f.manager, { storeId: f.storeId }))).toEqual({ count: 1 });
    await expect(asOrg(f.orgId, (tx) => countFeedbackAlerts(tx, f.counter, { storeId: f.storeId }))).rejects.toBeInstanceOf(AuthorizationError);
  });

  it('a 5-star feedback is not an alert and cannot be acknowledged [kills: ack of a non-alert]', async () => {
    const f = await fixture();
    await appOn(f);
    const { phones } = await tableWithPhones(f, 1);
    await submitDinerFeedback(phones[0]!, { rating: 5 });
    const [r] = await sql<{ id: string }[]>`select id from diner_feedback where org_id = ${f.orgId}`;
    await expect(asOrg(f.orgId, (tx) => acknowledgeFeedbackAlert(tx, f.manager, { storeId: f.storeId, feedbackId: r!.id }))).rejects.toBeInstanceOf(RefusalError);
  });

  it('capability: a cashier and a manager of another store are refused both the list and the acknowledge [kills: authorize removed]', async () => {
    const f = await fixture();
    await appOn(f);
    const { phones } = await tableWithPhones(f, 1);
    await submitDinerFeedback(phones[0]!, { rating: 1 });
    const [r] = await sql<{ id: string }[]>`select id from diner_feedback where org_id = ${f.orgId}`;
    const cashier = { orgId: f.orgId, personId: await makeStaff({ ...f, storeId: f.storeId }, 'Plain Cashier', ['record_sale']) };
    for (const who of [cashier, f.managerOther]) {
      await expect(asOrg(f.orgId, (tx) => listFeedbackAlerts(tx, who, { storeId: f.storeId }))).rejects.toBeInstanceOf(AuthorizationError);
      await expect(asOrg(f.orgId, (tx) => acknowledgeFeedbackAlert(tx, who, { storeId: f.storeId, feedbackId: r!.id }))).rejects.toBeInstanceOf(AuthorizationError);
    }
    const [still] = await sql<{ n: number }[]>`select count(*)::int n from diner_feedback where org_id = ${f.orgId} and alert_acknowledged_at is not null`;
    expect(still!.n).toBe(0);
  });
});

describe('ruling 4: the Google link', () => {
  it('offered at EVERY rating 1-5 when the store has a link, null when it has none; the link is https only; the alert stays at 1-2 (T-738 rule 11) [kills: a star threshold back / link with no link / http accepted / alert widened]', async () => {
    const f = await fixture();
    await appOn(f);
    const { phones } = await tableWithPhones(f, 10);
    for (const [i, rating] of [1, 2, 3, 4, 5].entries()) expect((await submitDinerFeedback(phones[i]!, { rating })).googleReviewUrl, `no link, ${rating} stars`).toBeNull(); // no link yet
    for (const bad of ['http://g.page/x', 'g.page/x', 'https://has space.test/x', `https://x.test/${'a'.repeat(500)}`]) {
      await expect(asOrg(f.orgId, (tx) => setStoreReviewLink(tx, f.admin, { storeId: f.storeId, url: bad }))).rejects.toBeInstanceOf(RefusalError);
    }
    expect(await asOrg(f.orgId, (tx) => setStoreReviewLink(tx, f.admin, { storeId: f.storeId, url: ` ${GOOGLE} ` }))).toEqual({ outcome: 'changed', url: GOOGLE });
    for (const [i, rating] of [1, 2, 3, 4, 5].entries()) {
      const out = await submitDinerFeedback(phones[5 + i]!, { rating });
      expect(out.googleReviewUrl, `link, ${rating} stars`).toBe(GOOGLE);
      expect(out.managerAlerted, `alert, ${rating} stars`).toBe(rating <= 2);
    }
    expect((await getDinerFeedbackState(phones[5]!)).outcome?.googleReviewUrl).toBe(GOOGLE); // a 1-star phone that reloads still sees the link
  });

  it('setting the link is gated by manage_customer_app, audited, and a repeat writes nothing [kills: authorize removed / unaudited]', async () => {
    const f = await fixture();
    await expect(asOrg(f.orgId, (tx) => setStoreReviewLink(tx, f.manager, { storeId: f.storeId, url: GOOGLE }))).rejects.toBeInstanceOf(AuthorizationError);
    await asOrg(f.orgId, (tx) => setStoreReviewLink(tx, f.admin, { storeId: f.storeId, url: GOOGLE }));
    expect(await asOrg(f.orgId, (tx) => setStoreReviewLink(tx, f.admin, { storeId: f.storeId, url: GOOGLE }))).toMatchObject({ outcome: 'unchanged' });
    expect(await asOrg(f.orgId, (tx) => setStoreReviewLink(tx, f.admin, { storeId: f.storeId, url: '' }))).toEqual({ outcome: 'changed', url: null });
    expect(await auditCount(f, 'diner_app.review_link_set')).toBe(2);
  });
});

describe('input and privacy', () => {
  it('stars must be a whole 1-5; words are trimmed, stripped of tags and limited [kills: bad rating or over-long text accepted]', async () => {
    const f = await fixture();
    await appOn(f);
    const { phones } = await tableWithPhones(f, 3);
    for (const bad of [0, 6, 2.5, '5', null, undefined]) await expect(submitDinerFeedback(phones[0]!, { rating: bad })).rejects.toMatchObject({ code: 'DINER_FEEDBACK_BAD' });
    expect(await refusalOf(submitDinerFeedback(phones[0]!, { rating: 5, suggestion: 'x'.repeat(1001) }))).toBe('Please keep your comment under 1000 letters.');
    expect(await refusalOf(submitDinerFeedback(phones[0]!, { rating: 5, name: 'n'.repeat(81) }))).toBe('Please keep your name under 80 letters.');
    expect((await rows(f)).length).toBe(0);
    await submitDinerFeedback(phones[1]!, { rating: 4, suggestion: '  Great <b>food</b><script>alert(1)</script>!  ', name: '   ' });
    await submitDinerFeedback(phones[2]!, { rating: 4, suggestion: 'x'.repeat(1000), name: 'n'.repeat(80) });
    const all = await rows(f);
    expect(all[0]).toMatchObject({ suggestion: 'Great foodalert(1)!', name: null });
    expect(all[1]!.suggestion).toHaveLength(1000);
  });

  it('the purge keeps the feedback and cuts its link to the purged participant [kills: the participant link kept after the purge]', async () => {
    const f = await fixture();
    await appOn(f);
    const { sessionId, phones } = await tableWithPhones(f, 1);
    await submitDinerFeedback(phones[0]!, { rating: 2, suggestion: 'Slow' });
    await closeTable(f, sessionId, 30);
    await asOrg(f.orgId, (tx) => purgeLobbyPersonalData(tx, f.orgId));
    const all = await rows(f);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ rating: 2, suggestion: 'Slow', participant_id: null });
    const [p] = await sql<{ device_hash: string | null }[]>`select device_hash from diner_participants where id = ${phones[0]!.participantId}`;
    expect(p!.device_hash).toBeNull();
  });
});

describe('ruling 5: the report', () => {
  it('filters by store, day and stars; averages and counts are over the whole filter; gated by manage_customer_app [kills: a filter ignored / authorize removed]', async () => {
    const f = await fixture();
    await appOn(f);
    const { phones } = await tableWithPhones(f, 3);
    await submitDinerFeedback(phones[0]!, { rating: 5 });
    await submitDinerFeedback(phones[1]!, { rating: 4 });
    await submitDinerFeedback(phones[2]!, { rating: 1, suggestion: 'Bad' });
    await sql`update diner_feedback set manila_day = '2020-01-01' where org_id = ${f.orgId} and rating = 4`;
    const base = { storeIds: [f.storeId], fromDay: today(), toDay: today() };
    const all = await asOrg(f.orgId, (tx) => listFeedback(tx, f.admin, base));
    expect(all.rows.map((r) => r.rating).sort()).toEqual([1, 5]);
    expect(all).toMatchObject({ total: 2, average: 3, truncated: false });
    expect(all.byStar).toEqual([{ rating: 5, count: 1 }, { rating: 4, count: 0 }, { rating: 3, count: 0 }, { rating: 2, count: 0 }, { rating: 1, count: 1 }]);
    const low = await asOrg(f.orgId, (tx) => listFeedback(tx, f.admin, { ...base, stars: [1, 2] }));
    expect(low.rows.map((r) => r.rating)).toEqual([1]);
    expect(low.rows[0]).toMatchObject({ suggestion: 'Bad', storeName: f.storeName });
    const old = await asOrg(f.orgId, (tx) => listFeedback(tx, f.admin, { storeIds: [f.storeId], fromDay: '2019-12-31', toDay: '2020-01-02' }));
    expect(old.rows.map((r) => r.rating)).toEqual([4]);
    const otherStore = await asOrg(f.orgId, (tx) => listFeedback(tx, f.admin, { ...base, storeIds: [f.store2Id] }));
    expect(otherStore).toMatchObject({ total: 0, average: null, rows: [] });
    await expect(asOrg(f.orgId, (tx) => listFeedback(tx, f.manager, base))).rejects.toBeInstanceOf(AuthorizationError);
    for (const bad of [{ fromDay: 'x' }, { fromDay: '2026-02-30' }, { fromDay: '2030-01-01', toDay: '2029-01-01' }, { fromDay: '2000-01-01', toDay: '2026-01-01' }, { stars: [7] }, { storeIds: [] }]) {
      await expect(asOrg(f.orgId, (tx) => listFeedback(tx, f.admin, { ...base, ...bad }))).rejects.toBeInstanceOf(RefusalError);
    }
  });
});

describe('RLS: a phone files feedback only for the table it joined', () => {
  it('another table\'s participant, a made-up participant and another org are all refused by the database [kills: the restrictive insert policy dropped]', async () => {
    const f = await fixture();
    await appOn(f);
    const t1 = await tableWithPhones(f, 1);
    const t2 = await tableWithPhones(f, 1);
    const g = await fixture();
    const attempt = (orgId: string, v: { storeId: string; sessionId: string; participantId: string | null }) =>
      withDinerPrincipal(orgId, async (tx) => {
        await tx.transaction(async (sp) => {
          await sp.execute(`insert into diner_feedback (org_id, store_id, session_id, participant_id, rating) values ('${orgId}', '${v.storeId}', '${v.sessionId}', ${v.participantId ? `'${v.participantId}'` : 'null'}, 5)` as never);
        });
      });
    // table 1's session with table 2's participant: the composite FK and the policy both say no
    await expect(attempt(f.orgId, { storeId: f.storeId, sessionId: t1.sessionId, participantId: t2.phones[0]!.participantId })).rejects.toThrow();
    await expect(attempt(f.orgId, { storeId: f.storeId, sessionId: t1.sessionId, participantId: uuid() })).rejects.toThrow();
    await expect(attempt(f.orgId, { storeId: f.storeId, sessionId: t1.sessionId, participantId: null })).rejects.toThrow();
    await expect(attempt(g.orgId, { storeId: f.storeId, sessionId: t1.sessionId, participantId: t1.phones[0]!.participantId })).rejects.toThrow();
    // and the same row, for its own table and participant, goes in
    await attempt(f.orgId, { storeId: f.storeId, sessionId: t1.sessionId, participantId: t1.phones[0]!.participantId });
    expect((await rows(f)).length).toBe(1);
  });

  it('the diner role cannot read the words a diner wrote, nor update or delete a row [kills: a wide grant]', async () => {
    const f = await fixture();
    await appOn(f);
    const { phones } = await tableWithPhones(f, 1);
    await submitDinerFeedback(phones[0]!, { rating: 1, suggestion: 'secret words', name: 'Zed' });
    for (const stmt of ['select suggestion from diner_feedback', 'select name from diner_feedback', 'update diner_feedback set rating = 5', 'delete from diner_feedback', 'update diner_feedback set alert_acknowledged_at = now()']) {
      await expect(withDinerPrincipal(f.orgId, async (tx) => { await tx.transaction(async (sp) => { await sp.execute(stmt as never); }); }), stmt).rejects.toThrow();
    }
    const stars = await withDinerPrincipal(f.orgId, async (tx) => ((await tx.execute('select rating from diner_feedback' as never)) as unknown as { rating: number }[]).map((r) => r.rating));
    expect(stars).toEqual([1]);
  });
});
