/**
 * T-766 S1 - link a tablet by QR with approval; the tablet table's number and POS switch. Server half, against real Postgres.
 *
 * Raw SQL builds the world (the t525 fixture), so the DATABASE is the oracle. Each rule has a case that goes red when the rule's line is removed (the mutant is named in the case).
 * Every secret here is generated at run time. The tablet's half (claim, poll) is `claimTabletLink` / `resolveTabletLinkStatus` in packages/auth; the manager's half is packages/domain/src/pos/tablet-link.ts.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  AuthorizationError,
  AuthenticationError,
  TABLET_LINK_APPROVE_SECONDS,
  TABLET_POS_OFF,
  claimTabletLink,
  newSessionToken,
  parseTabletLinkCode,
  posTabletTokenHash,
  resolvePosTablet,
  resolvePosTabletState,
  resolveTabletLinkStatus,
  signInOnPairedTablet,
  unpairPosTablet,
} from '@shareat/auth';
import { RefusalError, type Tx } from '@shareat/db';
import { asOrg, closeAll, fixture, pinSession, sql, uid, type Fx } from './_fixtures/t525-pos';
import { approveTabletLink, createTabletLinkRequest, declineTabletLink, setTabletPosEnabled, tabletLinkView } from '../../src/pos/tablet-link';
import { setUpStoreTablet } from '../../src/pos/tablet-setup';

afterAll(closeAll);

type Actor = Fx['admin'];
const UA = 'Mozilla/5.0 (Linux; Android 13; SM-X200) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

const make = (f: Fx, actor: Actor, storeId = f.storeId) => asOrg(f.orgId, (tx) => createTabletLinkRequest(tx, actor, { storeId }));
const claim = (qr: string, cookie: string | null = null, ua: string | null = UA) => claimTabletLink(null, { scanned: qr, userAgent: ua, currentCookie: cookie });
const row = async (id: string) =>
  (await sql<{ claimed_at: Date | null; contested_at: Date | null; wrong_codes: number; decision: string | null; pairing_id: string | null; match_code: string | null; device_digest: string | null; code_digest: string }[]>`
    select claimed_at, contested_at, wrong_codes, decision, pairing_id, match_code, device_digest, code_digest from tablet_link_requests where id = ${id}`)[0]!;
const matchOf = async (id: string) => (await row(id)).match_code!;
const approve = (f: Fx, actor: Actor, requestId: string, o: { storeId?: string; typedCode?: string; label?: string; posEnabled?: boolean } = {}) =>
  asOrg(f.orgId, async (tx) => approveTabletLink(tx, actor, { requestId, storeId: o.storeId ?? f.storeId, typedCode: o.typedCode ?? (await matchOf(requestId)), label: o.label ?? 'Tablet 2', posEnabled: o.posEnabled ?? true }));
const pairingRows = async (f: Fx) => (await sql<{ n: number }[]>`select count(*)::int n from pos_tablet_pairings where org_id = ${f.orgId}`)[0]!.n;
const err = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as Error & { userMessage?: string });
const claimedOk = async (qr: string) => {
  const r = await claim(qr);
  if (r.kind !== 'claimed' || r.deviceToken === null) throw new Error(`expected a fresh claim, got ${r.kind}`);
  return { token: r.deviceToken, matchCode: r.matchCode };
};
/** A request that a tablet has claimed: the QR, the request id and the tablet's own cookie secret. */
async function claimedRequest(f: Fx, actor: Actor = f.manager, storeId = f.storeId) {
  const made = await make(f, actor, storeId);
  const tablet = await claimedOk(made.qr);
  return { ...made, ...tablet };
}

describe('Add tablet: the request and its QR', () => {
  it('makes an opaque string (not a URL) of the right shape; only keyed hashes are stored; the request works 5 minutes', async () => {
    const f = await fixture();
    const made = await make(f, f.manager);
    expect(made.seconds).toBe(300);
    const parsed = parseTabletLinkCode(made.qr);
    expect(parsed?.requestId).toBe(made.requestId);
    expect(made.qr).not.toMatch(/https?:/);
    const r = await row(made.requestId);
    expect(r.code_digest).toBe(posTabletTokenHash(parsed!.secret));
    expect(r.code_digest).not.toContain(parsed!.secret);
    const secs = (await sql<{ secs: number }[]>`select extract(epoch from (expires_at - created_at))::int as secs from tablet_link_requests where id = ${made.requestId}`)[0]!.secs;
    expect(secs).toBe(300);
  });

  it('needs pair_pos_tablet AT THAT STORE: staff, and a manager of another store, are refused and nothing is written', async () => {
    const f = await fixture();
    const before = (await sql<{ n: number }[]>`select count(*)::int n from tablet_link_requests where org_id = ${f.orgId}`)[0]!.n;
    expect(await err(make(f, f.counter))).toBeInstanceOf(AuthorizationError);
    expect(await err(make(f, f.managerOther, f.storeId)), 'a manager of store B at store A').toBeInstanceOf(AuthorizationError);
    expect(await err(make(f, f.manager, f.store2Id)), 'a manager of store A at store B').toBeInstanceOf(AuthorizationError);
    expect((await sql<{ n: number }[]>`select count(*)::int n from tablet_link_requests where org_id = ${f.orgId}`)[0]!.n).toBe(before);
  });

  it('a new request by the same person at the same store cancels their earlier open one (it can no longer be claimed)', async () => {
    const f = await fixture();
    const first = await make(f, f.manager);
    const second = await make(f, f.manager);
    expect((await row(first.requestId)).decision).toBe('cancelled');
    expect((await row(second.requestId)).decision).toBeNull();
    expect((await claim(first.qr)).kind, 'a cancelled request cannot be claimed').toBe('invalid');
    expect((await claim(second.qr)).kind).toBe('claimed');
  });
});

describe('the claim (no session: the code is the proof)', () => {
  it('a junk string is refused by SHAPE before any database read (a transaction that throws on any use is never touched)', async () => {
    const boom = new Proxy({}, { get: () => { throw new Error('the database was touched'); } }) as unknown as Tx;
    for (const junk of ['', 'hello', 'https://x.test/a', 'shareat-tablet:nope', 42, null]) {
      expect((await claimTabletLink(boom, { scanned: junk, userAgent: UA, currentCookie: null })).kind).toBe('invalid');
    }
  });

  it('FIRST CLAIM WINS: the second device is refused and the request is marked CONTESTED (mutant: the "not yet claimed" condition removed -> the second claim also wins)', async () => {
    const f = await fixture();
    const made = await make(f, f.manager);
    const first = await claim(made.qr);
    expect(first.kind).toBe('claimed');
    const firstDigest = (await row(made.requestId)).device_digest;
    const second = await claim(made.qr);
    expect(second.kind, 'a second device with the same code').toBe('used');
    const r = await row(made.requestId);
    expect(r.contested_at).not.toBeNull();
    expect(r.device_digest, 'the first tablet keeps the request').toBe(firstDigest);
    expect((await sql<{ n: number }[]>`select count(*)::int n from audit_log where org_id = ${f.orgId} and action = 'tablet_link.contested'`)[0]!.n).toBe(1);
  });

  it('two devices claiming AT ONCE: exactly one wins', async () => {
    const f = await fixture();
    const made = await make(f, f.manager);
    const results = await Promise.all([claim(made.qr), claim(made.qr), claim(made.qr)]);
    expect(results.filter((r) => r.kind === 'claimed').length).toBe(1);
    expect(results.filter((r) => r.kind === 'used').length).toBe(2);
  });

  it('the SAME tablet sending the code twice (a double tap) is not a second device: same answer, not contested', async () => {
    const f = await fixture();
    const made = await make(f, f.manager);
    const a = await claimedOk(made.qr);
    const again = await claim(made.qr, a.token);
    expect(again).toEqual({ kind: 'claimed', deviceToken: null, matchCode: a.matchCode });
    expect((await row(made.requestId)).contested_at).toBeNull();
  });

  it('an EXPIRED code is refused (mutant: the expiry condition removed -> an old code still claims)', async () => {
    const f = await fixture();
    const made = await make(f, f.manager);
    await sql`update tablet_link_requests set expires_at = now() - interval '1 second' where id = ${made.requestId}`;
    expect((await claim(made.qr)).kind).toBe('invalid');
    expect((await row(made.requestId)).claimed_at).toBeNull();
  });

  it('a wrong secret for a real request id, and a request that does not exist, read the same as expired: invalid (and a wrong secret cannot contest a claimed request)', async () => {
    const f = await fixture();
    const made = await claimedRequest(f);
    const wrong = `shareat-tablet:${made.requestId}.${newSessionToken()}`;
    expect((await claim(wrong)).kind).toBe('invalid');
    expect((await row(made.requestId)).contested_at, 'contesting needs the real secret').toBeNull();
    expect((await claim(`shareat-tablet:${'0190f2c4-7b1e-7c3a-9d21-5a6b7c8d9e0f'}.${newSessionToken()}`)).kind).toBe('invalid');
  });

  it('a decided request cannot be claimed (declined)', async () => {
    const f = await fixture();
    const made = await make(f, f.manager);
    await asOrg(f.orgId, (tx) => declineTabletLink(tx, f.manager, { requestId: made.requestId }));
    expect((await claim(made.qr)).kind).toBe('invalid');
  });

  it('stores the device note as plain words, the match code as 4 digits, and only the keyed hash of the tablet cookie', async () => {
    const f = await fixture();
    const made = await make(f, f.manager);
    const t = await claimedOk(made.qr);
    const r = await row(made.requestId);
    expect(t.matchCode).toMatch(/^[0-9]{4}$/);
    expect(r.device_digest).toBe(posTabletTokenHash(t.token));
    expect(r.device_digest).not.toContain(t.token);
    const device_note = (await sql<{ device_note: string }[]>`select device_note from tablet_link_requests where id = ${made.requestId}`)[0]!.device_note;
    expect(device_note).toBe('Chrome on Android');
  });
});

describe('before approval the tablet\'s cookie opens nothing', () => {
  it('a claimed cookie resolves to NO pairing, no state and no sign-in; it only reads "waiting" on the link door; and after a decline it still opens nothing', async () => {
    const f = await fixture();
    const made = await claimedRequest(f);
    expect(await resolvePosTablet(null, made.token), 'mutant: a pairing row exists before approval').toBeNull();
    expect(await resolvePosTabletState(null, made.token)).toBeNull();
    const e = await err(signInOnPairedTablet(null, { cookieToken: made.token, staffCode: '1', pin: '000000' }));
    expect(e).toBeInstanceOf(AuthenticationError);
    expect(await resolveTabletLinkStatus(null, made.token)).toEqual({ state: 'waiting', matchCode: made.matchCode });
    expect(await pairingRows(f), 'the fixture\'s three pairings only').toBe(3);

    await asOrg(f.orgId, (tx) => declineTabletLink(tx, f.manager, { requestId: made.requestId }));
    expect(await resolveTabletLinkStatus(null, made.token)).toEqual({ state: 'declined' });
    expect(await resolvePosTablet(null, made.token)).toBeNull();
    expect(await pairingRows(f)).toBe(3);
  });

  it('the poll reads nothing for a forged, malformed or paired-tablet cookie', async () => {
    const f = await fixture();
    expect(await resolveTabletLinkStatus(null, newSessionToken())).toBeNull();
    expect(await resolveTabletLinkStatus(null, 'short')).toBeNull();
    expect(await resolveTabletLinkStatus(null, null)).toBeNull();
    expect(await resolveTabletLinkStatus(null, f.pairingToken), 'a paired tablet\'s cookie names no link request').toBeNull();
  });
});

describe('Approve', () => {
  it('links the tablet: the pairing\'s cookie digest IS the request\'s device digest, so the tablet\'s own cookie now resolves; number, name, POS on, a register, one audit row (via qr)', async () => {
    const f = await fixture();
    const made = await claimedRequest(f);
    const out = await approve(f, f.manager, made.requestId, { label: 'Counter 2' });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.label).toBe('Counter 2');
    const live = await resolvePosTablet(null, made.token);
    expect(live).toMatchObject({ pairingId: out.pairingId, orgId: f.orgId, storeId: f.storeId, label: 'Counter 2', posEnabled: true });
    expect(await resolveTabletLinkStatus(null, made.token)).toEqual({ state: 'approved' });
    const [p] = await sql<{ tablet_no: number; cookie_digest: string; pos_enabled: boolean }[]>`select tablet_no, cookie_digest, pos_enabled from pos_tablet_pairings where id = ${out.pairingId}`;
    expect(p!.cookie_digest).toBe(posTabletTokenHash(made.token));
    expect(p!.tablet_no).toBe(out.tabletNo);
    const [till] = await sql<{ terminal_no: number }[]>`select terminal_no from pos_terminals where pairing_id = ${out.pairingId}`;
    expect(till, 'a tablet that may sell gets its cash register').toBeDefined();
    const audit = await sql<{ after: Record<string, unknown> }[]>`select after from audit_log where org_id = ${f.orgId} and action = 'pos_tablet.paired' and entity_id = ${out.pairingId}`;
    expect(audit.length).toBe(1);
    expect(audit[0]!.after).toMatchObject({ via: 'qr', requestId: made.requestId, tabletNo: out.tabletNo });
  });

  it('needs pair_pos_tablet: staff are refused, a manager of ANOTHER store is refused (mutant: authorize removed)', async () => {
    const f = await fixture();
    const made = await claimedRequest(f);
    // POS off AND on: with POS off no later step (the cash register) could refuse them, so the refusal must come from Approve's OWN gate.
    for (const posEnabled of [false, true]) {
      expect(await err(approve(f, f.counter, made.requestId, { posEnabled })), `staff, POS ${posEnabled}`).toBeInstanceOf(AuthorizationError);
      expect(await err(approve(f, f.managerOther, made.requestId, { posEnabled })), `manager of another store, POS ${posEnabled}`).toBeInstanceOf(AuthorizationError);
    }
    // ... and a person without the capability can never burn the manager's three tries with wrong codes.
    const wrong = made.matchCode === '0000' ? '1111' : '0000';
    for (let i = 0; i < 4; i++) expect(await err(approve(f, f.counter, made.requestId, { typedCode: wrong, posEnabled: false }))).toBeInstanceOf(AuthorizationError);
    expect((await row(made.requestId)).wrong_codes).toBe(0);
    expect(await pairingRows(f)).toBe(3);
    expect((await row(made.requestId)).decision).toBeNull();
  });

  it('a request is for ITS store: an admin who may act at both stores cannot approve store A\'s request at store B (mutant: the store check removed)', async () => {
    const f = await fixture();
    const made = await claimedRequest(f, f.admin, f.storeId);
    const e = await err(approve(f, f.admin, made.requestId, { storeId: f.store2Id }));
    expect(e).toBeInstanceOf(RefusalError);
    expect(e!.userMessage).toMatch(/another store/);
    expect(await pairingRows(f)).toBe(3);
    expect((await row(made.requestId)).decision).toBeNull();
  });

  it('another organisation cannot see, approve or decline the request (RLS: it is not there)', async () => {
    const f = await fixture();
    const other = await fixture();
    const made = await claimedRequest(f);
    const code = await matchOf(made.requestId);
    for (const run of [
      () => asOrg(other.orgId, (tx) => approveTabletLink(tx, other.admin, { requestId: made.requestId, storeId: other.storeId, typedCode: code, label: 'X', posEnabled: true })),
      () => asOrg(other.orgId, (tx) => declineTabletLink(tx, other.admin, { requestId: made.requestId })),
      () => asOrg(other.orgId, (tx) => tabletLinkView(tx, other.admin, { requestId: made.requestId })),
    ]) {
      expect(await err(run())).toBeInstanceOf(RefusalError);
    }
    expect((await row(made.requestId)).decision).toBeNull();
  });

  it('after the approve window it is refused, the request is cancelled and no pairing is made (the window is 10 minutes from the claim)', async () => {
    const f = await fixture();
    const made = await claimedRequest(f);
    await sql`update tablet_link_requests set claimed_at = now() - make_interval(secs => ${TABLET_LINK_APPROVE_SECONDS + 5}) where id = ${made.requestId}`;
    expect(await resolveTabletLinkStatus(null, made.token), 'the waiting tablet is told too').toEqual({ state: 'declined' });
    expect(await approve(f, f.manager, made.requestId)).toEqual({ ok: false, reason: 'late' });
    expect((await row(made.requestId)).decision).toBe('cancelled');
    expect(await pairingRows(f)).toBe(3);
    expect(await resolvePosTablet(null, made.token)).toBeNull();
  });

  it('a request nobody has claimed cannot be approved', async () => {
    const f = await fixture();
    const made = await make(f, f.manager);
    const e = await err(approve(f, f.manager, made.requestId, { typedCode: '1234' }));
    expect(e).toBeInstanceOf(RefusalError);
    expect(e!.userMessage).toMatch(/No tablet has scanned/);
  });

  it('the manager must TYPE the 4 digits: a wrong code is counted and nothing is linked; the third wrong code cancels the request; a right code after that is refused (mutant: the comparison removed)', async () => {
    const f = await fixture();
    const made = await claimedRequest(f);
    const real = made.matchCode;
    const wrong = real === '0000' ? '1111' : '0000';
    expect(await approve(f, f.manager, made.requestId, { typedCode: wrong })).toEqual({ ok: false, reason: 'wrong_code', left: 2 });
    expect(await approve(f, f.manager, made.requestId, { typedCode: wrong })).toEqual({ ok: false, reason: 'wrong_code', left: 1 });
    expect((await row(made.requestId)).wrong_codes).toBe(2);
    expect(await pairingRows(f)).toBe(3);
    expect(await approve(f, f.manager, made.requestId, { typedCode: wrong })).toEqual({ ok: false, reason: 'cancelled' });
    expect((await row(made.requestId)).decision).toBe('cancelled');
    const e = await err(approve(f, f.manager, made.requestId, { typedCode: real }));
    expect(e, 'the right digits after 3 wrong ones are too late').toBeInstanceOf(RefusalError);
    expect(await pairingRows(f)).toBe(3);
    expect(await resolveTabletLinkStatus(null, made.token), 'the waiting tablet is told').toEqual({ state: 'declined' });
  });

  it('digits that are not four digits are a typo, not a guess: refused without counting', async () => {
    const f = await fixture();
    const made = await claimedRequest(f);
    for (const typed of ['', '12', '12345', 'abcd']) {
      const e = await err(approve(f, f.manager, made.requestId, { typedCode: typed }));
      expect(e).toBeInstanceOf(RefusalError);
    }
    expect((await row(made.requestId)).wrong_codes).toBe(0);
  });

  it('a CONTESTED request cannot be approved even with the right digits; the first tablet is told; the panel says so (mutant: the contested flag ignored by Approve)', async () => {
    const f = await fixture();
    const made = await claimedRequest(f);
    expect((await claim(made.qr)).kind).toBe('used');
    const e = await err(approve(f, f.manager, made.requestId, { typedCode: made.matchCode }));
    expect(e).toBeInstanceOf(RefusalError);
    expect(e!.userMessage).toMatch(/Another device tried this code/);
    expect(await pairingRows(f)).toBe(3);
    expect(await resolveTabletLinkStatus(null, made.token)).toEqual({ state: 'declined' });
    expect(await asOrg(f.orgId, (tx) => tabletLinkView(tx, f.manager, { requestId: made.requestId }))).toEqual({ state: 'contested' });
  });

  it('a DOUBLE Approve makes ONE pairing (two at once: one links, the other is refused)', async () => {
    const f = await fixture();
    const made = await claimedRequest(f);
    const settled = await Promise.allSettled([approve(f, f.manager, made.requestId, { label: 'Counter A' }), approve(f, f.manager, made.requestId, { label: 'Counter B' })]);
    const won = settled.filter((r) => r.status === 'fulfilled' && r.value.ok);
    const refused = settled.filter((r) => r.status === 'rejected' && r.reason instanceof RefusalError);
    expect([won.length, refused.length], 'one links, the other is refused').toEqual([1, 1]);
    expect(await pairingRows(f), 'one new pairing besides the fixture\'s three').toBe(4);
    const digests = await sql<{ n: number }[]>`select count(*)::int n from pos_tablet_pairings where cookie_digest = ${posTabletTokenHash(made.token)}`;
    expect(digests[0]!.n).toBe(1);
  });

  it('refuses a name that is empty or taken by a live tablet of the store; the request stays open for a better name', async () => {
    const f = await fixture();
    const made = await claimedRequest(f);
    const label = (await sql<{ label: string }[]>`select label from pos_tablet_pairings where id = ${f.pairingId}`)[0]!.label;
    expect(await err(approve(f, f.manager, made.requestId, { label: '   ' }))).toBeInstanceOf(RefusalError);
    expect(await err(approve(f, f.manager, made.requestId, { label: label!.toUpperCase() }))).toBeInstanceOf(RefusalError);
    expect((await row(made.requestId)).decision).toBeNull();
    expect((await approve(f, f.manager, made.requestId, { label: 'Fresh name' })).ok).toBe(true);
  });

  it('POS switched off at approval: the tablet is linked but cashier sign-in is refused', async () => {
    const f = await fixture();
    const made = await claimedRequest(f);
    const out = await approve(f, f.manager, made.requestId, { posEnabled: false, label: 'Back office' });
    expect(out.ok).toBe(true);
    expect((await resolvePosTablet(null, made.token))?.posEnabled).toBe(false);
    expect(await sql`select 1 from pos_terminals where pairing_id = ${out.ok ? out.pairingId : null}`, 'no cash register for a tablet that does not sell').toHaveLength(0);
  });
});

describe('Decline and Cancel', () => {
  it('Decline closes a claimed request ("declined"); Cancel closes an unclaimed one ("cancelled"); either is audited and a second close is refused', async () => {
    const f = await fixture();
    const claimed = await claimedRequest(f);
    expect(await asOrg(f.orgId, (tx) => declineTabletLink(tx, f.manager, { requestId: claimed.requestId }))).toEqual({ decision: 'declined' });
    const open = await make(f, f.manager);
    expect(await asOrg(f.orgId, (tx) => declineTabletLink(tx, f.manager, { requestId: open.requestId }))).toEqual({ decision: 'cancelled' });
    expect(await err(asOrg(f.orgId, (tx) => declineTabletLink(tx, f.manager, { requestId: open.requestId })))).toBeInstanceOf(RefusalError);
    expect((await sql<{ n: number }[]>`select count(*)::int n from audit_log where org_id = ${f.orgId} and action = 'tablet_link.declined'`)[0]!.n).toBe(2);
  });

  it('needs the capability at the request\'s store', async () => {
    const f = await fixture();
    const made = await make(f, f.manager);
    expect(await err(asOrg(f.orgId, (tx) => declineTabletLink(tx, f.managerOther, { requestId: made.requestId })))).toBeInstanceOf(AuthorizationError);
    expect(await err(asOrg(f.orgId, (tx) => declineTabletLink(tx, f.counter, { requestId: made.requestId })))).toBeInstanceOf(AuthorizationError);
  });
});

describe('the panel\'s view of a request', () => {
  it('open -> waiting (device note and the next number, NEVER the match code) -> approved; expired and timed out are their own words', async () => {
    const f = await fixture();
    const made = await make(f, f.manager);
    const view = (id: string) => asOrg(f.orgId, (tx) => tabletLinkView(tx, f.manager, { requestId: id }));
    expect(await view(made.requestId)).toEqual({ state: 'open' });
    const t = await claimedOk(made.qr);
    const waiting = await view(made.requestId);
    expect(waiting).toEqual({ state: 'waiting', deviceNote: 'Chrome on Android', nextTabletNo: 3 });
    expect(JSON.stringify(waiting), 'the panel is never told the match code').not.toContain(t.matchCode);
    expect(Object.keys(waiting)).not.toContain('matchCode');
    await sql`update tablet_link_requests set claimed_at = now() - make_interval(secs => ${TABLET_LINK_APPROVE_SECONDS + 5}) where id = ${made.requestId}`;
    expect(await view(made.requestId)).toEqual({ state: 'timed_out' });
    const stale = await make(f, f.manager);
    await sql`update tablet_link_requests set expires_at = now() - interval '1 second' where id = ${stale.requestId}`;
    expect(await view(stale.requestId)).toEqual({ state: 'expired' });
    const ok = await claimedRequest(f);
    const out = await approve(f, f.manager, ok.requestId, { label: 'Linked one' });
    expect(await view(ok.requestId)).toEqual({ state: 'approved', pairingId: out.ok ? out.pairingId : '' });
  });
});

describe('tablet numbers', () => {
  it('are 1, 2, 3 in link order per store, never reused after a removal, and two approvals at once get two different numbers', async () => {
    const f = await fixture();
    const max = (await sql<{ max: number }[]>`select max(tablet_no)::int as max from pos_tablet_pairings where store_id = ${f.storeId}`)[0]!.max;
    const a = await claimedRequest(f);
    const b = await claimedRequest(f, f.admin);
    const [ra, rb] = await Promise.all([approve(f, f.manager, a.requestId, { label: 'Counter A' }), approve(f, f.admin, b.requestId, { label: 'Counter B' })]);
    expect(ra.ok && rb.ok).toBe(true);
    const nos = [ra, rb].map((r) => (r.ok ? r.tabletNo : -1)).sort((x, y) => x - y);
    expect(nos, 'mutant: the number is read without the store lock').toEqual([max! + 1, max! + 2]);
    // Remove the highest one: the next tablet does NOT take its number.
    const top = [ra, rb].find((r) => r.ok && r.tabletNo === max! + 2);
    await asOrg(f.orgId, (tx) => unpairPosTablet(tx, f.admin, { pairingId: top!.ok ? top!.pairingId : '', confirmLabel: top!.ok ? top!.label : '' }));
    const c = await claimedRequest(f);
    const rc = await approve(f, f.manager, c.requestId, { label: 'Counter C' });
    expect(rc.ok && rc.tabletNo, 'a removed tablet\'s number is never reused').toBe(max! + 3);
  });

  it('the old /tablet-setup path (a manager signs in on the tablet) still links one and gives it the next number', async () => {
    const f = await fixture();
    const max = (await sql<{ max: number }[]>`select max(tablet_no)::int as max from pos_tablet_pairings where store_id = ${f.storeId}`)[0]!.max;
    const out = await asOrg(f.orgId, (tx) => setUpStoreTablet(tx, f.manager, { storeId: f.storeId, label: 'Set up by hand', deviceToken: null, replacePairingId: null, replaceConfirm: '' }));
    const [p] = await sql<{ tablet_no: number; pos_enabled: boolean }[]>`select tablet_no, pos_enabled from pos_tablet_pairings where id = ${out.pairingId}`;
    expect(p).toEqual({ tablet_no: max! + 1, pos_enabled: true });
  });

  it('a row inserted by hand without a number still gets the next one (the trigger), and (store, number) is unique', async () => {
    const f = await fixture();
    const max = (await sql<{ max: number }[]>`select max(tablet_no)::int as max from pos_tablet_pairings where store_id = ${f.storeId}`)[0]!.max;
    const [r] = await sql<{ tablet_no: number }[]>`
      insert into pos_tablet_pairings (org_id, store_id, label, cookie_digest, paired_by) values (${f.orgId}, ${f.storeId}, ${uid('t')}, ${posTabletTokenHash(newSessionToken())}, ${f.adminId}) returning tablet_no`;
    expect(r!.tablet_no).toBe(max! + 1);
    const dup = await err(Promise.resolve(sql`
      insert into pos_tablet_pairings (org_id, store_id, label, cookie_digest, paired_by, tablet_no) values (${f.orgId}, ${f.storeId}, ${uid('t')}, ${posTabletTokenHash(newSessionToken())}, ${f.adminId}, ${r!.tablet_no})`));
    expect(dup?.message).toMatch(/unique|duplicate/i);
  });

  it('the migration\'s backfill numbers existing rows per store by paired_at (the shipped UPDATE statement, run on rows given out-of-order numbers)', async () => {
    const f = await fixture();
    const file = readFileSync(path.resolve(__dirname, '../../../db/migrations/0354_t766_s1_tablet_link.sql'), 'utf8');
    const backfill = /UPDATE "pos_tablet_pairings" p SET "tablet_no" = n\.rn[\s\S]*?;/.exec(file)?.[0];
    expect(backfill, 'the backfill statement is in the migration').toBeDefined();
    const ids = (await sql<{ id: string }[]>`select id from pos_tablet_pairings where store_id = ${f.storeId} order by paired_at, id`).map((r) => r.id);
    // Scramble: give the rows of this store numbers 100.. in the REVERSE of link order, then run the shipped statement.
    for (const [i, id] of [...ids].reverse().entries()) await sql`update pos_tablet_pairings set tablet_no = ${100 + i} where id = ${id}`;
    // Only THIS store: the statement is global in the migration, but other tests' rows (numbered in lock order, not paired_at order) would swap numbers mid-statement here.
    await sql.unsafe(backfill!.replace('WHERE n."id" = p."id"', `WHERE n."id" = p."id" AND p."store_id" = '${f.storeId}'`));
    const after = await sql<{ id: string; tablet_no: number }[]>`select id, tablet_no from pos_tablet_pairings where store_id = ${f.storeId} order by tablet_no`;
    expect(after.map((r) => r.id)).toEqual(ids);
    expect(after.map((r) => r.tablet_no)).toEqual(ids.map((_, i) => i + 1));
  });
});

describe('the POS switch', () => {
  it('off: cashier sign-in is refused BEFORE any PIN check ("not set as a cashier tablet"), open cashier sessions end, one audit row; on: sign-in is reachable again (mutant: posEnabled ignored by sign-in)', async () => {
    const f = await fixture();
    const live = { cookieToken: f.pairingToken, staffCode: '1', pin: '000000' };
    // On: the PIN is looked at (the fixture's PIN is not 000000), so the refusal is the ordinary one.
    const before = await err(signInOnPairedTablet(null, live));
    expect(before).toBeInstanceOf(AuthenticationError);
    expect(before!.message).not.toBe(TABLET_POS_OFF);

    const token = await pinSession(f, f.counterId, { pairingId: f.pairingId });
    expect(token).toBeTruthy();
    const open = async () => (await sql<{ n: number }[]>`select count(*)::int n from sessions where device_id = ${f.pairingId}::text and ended_at is null`)[0]!.n;
    expect(await open()).toBeGreaterThan(0);

    const off = await asOrg(f.orgId, (tx) => setTabletPosEnabled(tx, f.manager, { pairingId: f.pairingId, enabled: false }));
    expect(off).toMatchObject({ enabled: false });
    expect(off.sessionsEnded).toBeGreaterThan(0);
    expect(await open(), 'its cashier sessions ended').toBe(0);
    const refused = await err(signInOnPairedTablet(null, live));
    expect(refused).toBeInstanceOf(AuthenticationError);
    expect(refused!.message).toBe(TABLET_POS_OFF);
    expect((await resolvePosTablet(null, f.pairingToken))?.posEnabled).toBe(false);
    expect((await sql<{ n: number }[]>`select count(*)::int n from audit_log where org_id = ${f.orgId} and action = 'pos_tablet.pos_set'`)[0]!.n).toBe(1);

    await asOrg(f.orgId, (tx) => setTabletPosEnabled(tx, f.manager, { pairingId: f.pairingId, enabled: true }));
    const again = await err(signInOnPairedTablet(null, live));
    expect(again!.message, 'on again: nothing else is needed, the ordinary PIN check runs').not.toBe(TABLET_POS_OFF);
  });

  it('needs pair_pos_tablet at the tablet\'s own store; a no-change switch writes nothing; a removed tablet cannot be switched', async () => {
    const f = await fixture();
    expect(await err(asOrg(f.orgId, (tx) => setTabletPosEnabled(tx, f.counter, { pairingId: f.pairingId, enabled: false })))).toBeInstanceOf(AuthorizationError);
    expect(await err(asOrg(f.orgId, (tx) => setTabletPosEnabled(tx, f.managerOther, { pairingId: f.pairingId, enabled: false })))).toBeInstanceOf(AuthorizationError);
    expect((await resolvePosTablet(null, f.pairingToken))?.posEnabled).toBe(true);
    expect(await asOrg(f.orgId, (tx) => setTabletPosEnabled(tx, f.manager, { pairingId: f.pairingId, enabled: true }))).toMatchObject({ enabled: true, sessionsEnded: 0 });
    expect((await sql<{ n: number }[]>`select count(*)::int n from audit_log where org_id = ${f.orgId} and action = 'pos_tablet.pos_set'`)[0]!.n).toBe(0);
    await sql`update pos_tablet_pairings set revoked_at = now(), revoked_by = ${f.adminId}, revoke_reason = 'un-paired by a manager' where id = ${f.pairingId}`;
    expect(await err(asOrg(f.orgId, (tx) => setTabletPosEnabled(tx, f.manager, { pairingId: f.pairingId, enabled: false })))).toBeInstanceOf(RefusalError);
  });
});

describe('what the audit trail never holds', () => {
  it('no QR string, secret, tablet cookie, digest or match code is in any audit row of the whole flow', async () => {
    const f = await fixture();
    const made = await claimedRequest(f);
    const wrong = made.matchCode === '0000' ? '1111' : '0000';
    expect((await approve(f, f.manager, made.requestId, { typedCode: wrong })).ok).toBe(false);
    expect((await claim(made.qr)).kind).toBe('used');
    await approve(f, f.manager, made.requestId, { typedCode: made.matchCode }).catch(() => undefined);
    const second = await claimedRequest(f);
    const out = await approve(f, f.manager, second.requestId, { label: 'Audited' });
    expect(out.ok).toBe(true);
    await asOrg(f.orgId, (tx) => setTabletPosEnabled(tx, f.manager, { pairingId: out.ok ? out.pairingId : '', enabled: false }));
    const dump = JSON.stringify(await sql`select action, entity_id, before, after from audit_log where org_id = ${f.orgId}`);
    const secrets = [made.qr, parseTabletLinkCode(made.qr)!.secret, made.token, second.token, posTabletTokenHash(made.token), posTabletTokenHash(second.token), posTabletTokenHash(parseTabletLinkCode(made.qr)!.secret)];
    for (const s of secrets) expect(dump, 'a secret reached the audit trail').not.toContain(s);
    for (const code of [made.matchCode, second.matchCode]) expect(dump).not.toMatch(new RegExp(`"${code}"`));
    expect(dump).not.toMatch(/matchCode|match_code|code_digest|device_digest/);
  });
});
