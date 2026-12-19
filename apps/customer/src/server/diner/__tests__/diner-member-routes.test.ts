import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T-734 S3 - the diner member routes (handlers called with a Request; the domain and the transaction are stubbed: the rules and the database limits are tested on PostgreSQL in
 * packages/domain/tests/integration/t734-diner-member.test.ts). Pinned here: consent is required and versioned, sign-up is limited per address, a wrong sign-in answers 401 with
 * the one sentence, a paused one 429, the member comes ONLY from the signed cookie, the store ONLY from the table pass (never the body), and the cookies cannot stand in for each other.
 */
vi.mock('server-only', () => ({}));
const { principal, d } = vi.hoisted(() => ({
  principal: vi.fn(),
  d: { signOutMember: vi.fn(), changeMemberPassword: vi.fn(), signUpMember: vi.fn(), signInMember: vi.fn(), loadMemberCard: vi.fn(), createRedemptionCode: vi.fn(), cancelRedemptionCode: vi.fn(), linkCardByDiner: vi.fn(), checkDinerParticipant: vi.fn() },
}));
vi.mock('@shareat/db', async () => ({
  ...(await vi.importActual<object>('@shareat/db')),
  withDinerPrincipal: async (_o: string, fn: (tx: unknown) => unknown) => fn({}),
  withDinerMemberPrincipal: async (o: string, ctx: unknown, fn: (tx: unknown) => unknown) => {
    principal(o, ctx);
    return fn({});
  },
}));
vi.mock('@shareat/domain', async () => {
  const diner = await vi.importActual<typeof import('../../../../../../packages/domain/src/diner')>('../../../../../../packages/domain/src/diner');
  const loyalty = await vi.importActual<typeof import('../../../../../../packages/domain/src/loyalty/diner')>('../../../../../../packages/domain/src/loyalty/diner');
  const sentences = await vi.importActual<typeof import('../../../../../../packages/domain/src/loyalty/refusal')>('../../../../../../packages/domain/src/loyalty/refusal');
  const db = await vi.importActual<typeof import('@shareat/db')>('@shareat/db');
  return { ...diner, RefusalError: db.RefusalError, LOYALTY_CONSENT: loyalty.LOYALTY_CONSENT, LOYALTY_SENTENCES: sentences.LOYALTY_SENTENCES, ...Object.fromEntries(Object.entries(d).map(([k, v]) => [k, (...a: unknown[]) => v(...a)])) };
});

import { RefusalError } from '@shareat/db';
import { LOYALTY_CONSENT, LOYALTY_SENTENCES as S } from '@shareat/domain';
import { handleMemberCard, handleMemberCode, handleMemberCodeCancel, handleMemberConsent, handleMemberLink, handleMemberPassword, handleMemberSignIn, handleMemberSignOut, handleMemberSignUp, resetSignUpLimiterForTests } from '@/server/diner/member-handlers';
import { memberSetCookie, readMemberPass, readSessionPass, sessionSetCookie } from '@/server/diner/cookies';

const SECRET = 'diner-test-secret-0123456789-abcdefghijkl';
const ORG = '11111111-1111-4111-8111-111111111111';
const STORE = '22222222-2222-4222-8222-222222222222';
const SESSION = '33333333-3333-4333-8333-333333333333';
const MEMBER = '44444444-4444-4444-8444-444444444444';
const REWARD = '55555555-5555-4555-8555-555555555555';
const NOW = () => Math.floor(Date.now() / 1000);
const cookieOf = (res: Response, name: string): string | null => {
  const all = res.headers.getSetCookie();
  const hit = all.find((c) => c.startsWith(`${name}=`));
  return hit ? hit.split(';')[0]! : null;
};
const EPOCH = '1797389839082478';
const memberCookie = (id = MEMBER, epoch = EPOCH) => memberSetCookie(id, epoch, SECRET, NOW()).split(';')[0]!;
const tablePass = () => sessionSetCookie({ sessionId: SESSION, participantId: 'p1', version: 1, exp: NOW() + 3600 }, SECRET, NOW()).split(';')[0]!;
function req(path: string, body: unknown, o: { ip?: string; cookie?: string; method?: string } = {}): Request {
  return new Request(`http://x.test/api/diner/member/${path}`, {
    method: o.method ?? 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': o.ip ?? '203.0.113.7', ...(o.cookie ? { cookie: o.cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
const SIGN_UP = { phone: '0917 123 4567', name: 'Mia', password: 'correct horse', consent: true, consentVersion: LOYALTY_CONSENT.version };

beforeEach(() => {
  process.env.DINER_JOIN_SECRET = SECRET;
  process.env.DINER_ORG_ID = ORG;
  resetSignUpLimiterForTests();
  principal.mockReset();
  for (const f of Object.values(d)) f.mockReset();
  d.checkDinerParticipant.mockResolvedValue({ storeId: STORE, storeName: 'Lipa', tableLabel: 'Stand 4' });
});

describe('T-734 S3 member routes', () => {
  it('consent returns the notice and its version, uncached [kills: a notice with no version]', async () => {
    const res = await handleMemberConsent();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ ok: true, version: LOYALTY_CONSENT.version, text: LOYALTY_CONSENT.text });
    expect(LOYALTY_CONSENT.version).toMatch(/\S/);
    expect(LOYALTY_CONSENT.text.length).toBeGreaterThan(80);
  });

  it('sign-up needs the tick AND the current notice version, and records the SERVER\'s version [kills: consent not required; a stale or client-chosen version stored]', async () => {
    expect((await handleMemberSignUp(req('sign-up', { ...SIGN_UP, consent: false }))).status).toBe(400);
    const stale = await handleMemberSignUp(req('sign-up', { ...SIGN_UP, consentVersion: 'old' }));
    expect(stale.status).toBe(409);
    expect(d.signUpMember).not.toHaveBeenCalled();
    d.signUpMember.mockResolvedValue({ ok: true, memberId: MEMBER, claimed: false, epoch: EPOCH });
    const ok = await handleMemberSignUp(req('sign-up', SIGN_UP));
    expect(ok.status).toBe(200);
    expect(d.signUpMember.mock.calls[0]![2]).toMatchObject({ consentAccepted: true, consentVersion: LOYALTY_CONSENT.version });
    expect(principal).toHaveBeenCalledWith(ORG, { mode: 'auth' });
    const pass = readMemberPass(new Request('http://x.test', { headers: { cookie: cookieOf(ok, 'diner_member')! } }), SECRET, NOW());
    expect(pass?.memberId).toBe(MEMBER);
    expect(ok.headers.getSetCookie().join(';')).toMatch(/HttpOnly/);
  });

  it('sign-up is limited to 10 an hour per address, and another address is not affected [kills: no sign-up limit]', async () => {
    d.signUpMember.mockResolvedValue({ ok: true, memberId: MEMBER, claimed: false, epoch: EPOCH });
    for (let i = 0; i < 10; i++) expect((await handleMemberSignUp(req('sign-up', SIGN_UP, { ip: '198.51.100.9' }))).status).toBe(200);
    expect((await handleMemberSignUp(req('sign-up', SIGN_UP, { ip: '198.51.100.9' }))).status).toBe(429);
    expect((await handleMemberSignUp(req('sign-up', SIGN_UP, { ip: '198.51.100.10' }))).status).toBe(200);
  });

  it('T-758: the card code in the body reaches signUpMember with the join secret; a body without it gets the needed sentence [kills: a code dropped on the way; no secret passed]', async () => {
    d.signUpMember.mockResolvedValue({ ok: true, memberId: MEMBER, claimed: false, epoch: EPOCH });
    expect((await handleMemberSignUp(req('sign-up', { ...SIGN_UP, cardCode: 'abcd 2345' }))).status).toBe(200);
    expect(d.signUpMember.mock.calls[0]![2]).toMatchObject({ cardCode: 'abcd 2345' });
    expect(d.signUpMember.mock.calls[0]![3]).toEqual({ secret: SECRET });
    d.signUpMember.mockReset();
    d.signUpMember.mockRejectedValue(new RefusalError('loyalty: no card code', S.CARD_CODE_NEEDED));
    const res = await handleMemberSignUp(req('sign-up', SIGN_UP)); // no cardCode in the body
    expect(d.signUpMember.mock.calls[0]![2]).toMatchObject({ cardCode: '' });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, error: S.CARD_CODE_NEEDED });
  });

  it('T-758: a wrong card code is a RETURNED answer and reaches the phone as the same plain refusal, with no cookie [kills: a thrown wrong-code (its try rolled back); a cookie on a refusal]', async () => {
    d.signUpMember.mockResolvedValue({ ok: false, sentence: S.CARD_CODE_BAD });
    const res = await handleMemberSignUp(req('sign-up', { ...SIGN_UP, cardCode: 'WRONG123' }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, error: S.CARD_CODE_BAD });
    expect(cookieOf(res, 'diner_member')).toBeNull();
  });

  it('a phone that already has a card is a plain 409 sentence [kills: a 500 or a leak]', async () => {
    d.signUpMember.mockRejectedValue(new RefusalError('loyalty: phone already a member', S.PHONE_TAKEN));
    const res = await handleMemberSignUp(req('sign-up', SIGN_UP));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, error: S.PHONE_TAKEN });
  });

  it('sign-in: wrong answers 401 with the one sentence and no cookie; paused answers 429; right sets the cookie [kills: enumeration; lockout hidden; no cookie]', async () => {
    d.signInMember.mockResolvedValueOnce({ ok: false, sentence: S.WRONG });
    const wrong = await handleMemberSignIn(req('sign-in', { phone: '09171234567', password: 'nope nope' }));
    expect(wrong.status).toBe(401);
    expect(await wrong.json()).toEqual({ ok: false, error: S.WRONG });
    expect(cookieOf(wrong, 'diner_member')).toBeNull();
    d.signInMember.mockRejectedValueOnce(new RefusalError('loyalty: sign-in paused', S.PAUSED(15)));
    expect((await handleMemberSignIn(req('sign-in', { phone: '09171234567', password: 'x' }))).status).toBe(429);
    d.signInMember.mockResolvedValueOnce({ ok: true, memberId: MEMBER, name: 'Mia', mustChange: false, needsConsent: false, epoch: EPOCH });
    const ok = await handleMemberSignIn(req('sign-in', { phone: '09171234567', password: 'correct horse' }));
    expect(ok.status).toBe(200);
    expect(cookieOf(ok, 'diner_member')).not.toBeNull();
    const sent = d.signInMember.mock.calls[0]![1] as { ipHash: string };
    expect(sent.ipHash).not.toContain('203.0.113');
  });

  it('no address header is a plain 503, never a shared bucket [kills: all diners under one address]', async () => {
    const r = new Request('http://x.test/api/diner/member/sign-in', { method: 'POST', body: JSON.stringify({ phone: 'a', password: 'b' }) });
    expect((await handleMemberSignIn(r)).status).toBe(503);
  });

  it('sign-out clears the cookie [kills: a cookie that outlives sign-out]', async () => {
    const res = await handleMemberSignOut(req('sign-out', undefined));
    expect(res.status).toBe(200);
    expect(res.headers.getSetCookie().join(';')).toMatch(/diner_member=;.*Max-Age=0/);
    expect(d.signOutMember).not.toHaveBeenCalled(); // no cookie: nothing to end
  });

  it('T-760 S-15: sign-out with a signed member cookie ends the session of the member named in the cookie, the member coming ONLY from the cookie [kills: sign-out that only clears the cookie]', async () => {
    d.signOutMember.mockResolvedValue(true);
    const res = await handleMemberSignOut(req('sign-out', { memberId: '99999999-9999-4999-8999-999999999999' }, { cookie: memberCookie() }));
    expect(res.status).toBe(200);
    expect(res.headers.getSetCookie().join(';')).toMatch(/diner_member=;.*Max-Age=0/);
    expect(d.signOutMember).toHaveBeenCalledTimes(1);
    expect(d.signOutMember.mock.calls[0]![1]).toEqual({ orgId: ORG, memberId: MEMBER, epoch: EPOCH });
  });

  it('T-760 S-15: a forged cookie ends nothing and still gets the cleared cookie and 200 [kills: a bump from an unsigned cookie]', async () => {
    const forged = memberCookie().replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'));
    const res = await handleMemberSignOut(req('sign-out', undefined, { cookie: forged }));
    expect(res.status).toBe(200);
    expect(res.headers.getSetCookie().join(';')).toMatch(/diner_member=;.*Max-Age=0/);
    expect(d.signOutMember).not.toHaveBeenCalled();
  });

  it('T-760 S-15: a failure while ending the session still answers 200 with the cleared cookie', async () => {
    d.signOutMember.mockRejectedValue(new Error('db down'));
    const res = await handleMemberSignOut(req('sign-out', undefined, { cookie: memberCookie() }));
    expect(res.status).toBe(200);
    expect(res.headers.getSetCookie().join(';')).toMatch(/diner_member=;.*Max-Age=0/);
  });

  it('the card needs the signed member cookie: none or forged is 401, and the member id is the cookie\'s [kills: a member id taken from the request]', async () => {
    expect((await handleMemberCard(req('card', undefined, { method: 'GET' }))).status).toBe(401);
    const forged = memberCookie().replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'));
    expect((await handleMemberCard(req('card', undefined, { method: 'GET', cookie: forged }))).status).toBe(401);
    d.loadMemberCard.mockResolvedValue({ name: 'Mia', balance: 5, held: 0, available: 5, history: [], codes: [], table: null, rewards: [] });
    const ok = await handleMemberCard(req('card', undefined, { method: 'GET', cookie: memberCookie() }));
    expect(ok.status).toBe(200);
    expect(d.loadMemberCard.mock.calls[0]![1]).toEqual({ orgId: ORG, memberId: MEMBER, epoch: EPOCH });
    expect(d.loadMemberCard.mock.calls[0]![2]).toBeNull(); // no table pass: the card still works, with no table
  });

  it('with a joined table the store comes from the database check, not the request [kills: a store from the body]', async () => {
    d.loadMemberCard.mockResolvedValue({ name: 'Mia', balance: 5, held: 0, available: 5, history: [], codes: [], table: null, rewards: [] });
    await handleMemberCard(req('card', undefined, { method: 'GET', cookie: `${memberCookie()}; ${tablePass()}` }));
    expect(d.loadMemberCard.mock.calls[0]![2]).toEqual({ storeId: STORE, sessionId: SESSION });
    expect(principal).toHaveBeenLastCalledWith(ORG, { memberId: MEMBER, sessionId: SESSION });
  });

  it('Get code uses the table\'s store and session whatever the body says, and needs a joined table and a reward id [kills: store/session from the body]', async () => {
    expect((await handleMemberCode(req('code', { rewardId: REWARD }))).status).toBe(401);
    expect((await handleMemberCode(req('code', { rewardId: REWARD }, { cookie: memberCookie() }))).status).toBe(410); // no table joined
    expect((await handleMemberCode(req('code', { rewardId: 'nope' }, { cookie: `${memberCookie()}; ${tablePass()}` }))).status).toBe(400);
    d.createRedemptionCode.mockResolvedValue({ redemptionId: 'r1', code: 'ABC234', expiresAt: new Date('2030-01-01T00:00:00Z'), rewardName: '50 off', pointsCost: 60 });
    const res = await handleMemberCode(req('code', { rewardId: REWARD, storeId: 'evil', sessionId: 'evil', memberId: 'evil' }, { cookie: `${memberCookie()}; ${tablePass()}` }));
    expect(res.status).toBe(200);
    expect(d.createRedemptionCode.mock.calls[0]).toMatchObject([{}, { orgId: ORG, memberId: MEMBER, epoch: EPOCH }, { storeId: STORE, sessionId: SESSION, rewardId: REWARD }]);
    expect((await res.json()).code).toBe('ABC234');
  });

  it('a refusal from the domain is a 409 with its own sentence, never a machine code [kills: 500 on a normal refusal]', async () => {
    d.createRedemptionCode.mockRejectedValue(new RefusalError('loyalty: not enough points', S.BALANCE(10, 60)));
    const res = await handleMemberCode(req('code', { rewardId: REWARD }, { cookie: `${memberCookie()}; ${tablePass()}` }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, error: S.BALANCE(10, 60) });
  });

  it('Use my card links the member to the table; Cancel code needs only the member [kills: link without a joined table]', async () => {
    expect((await handleMemberLink(req('link', {}, { cookie: memberCookie() }))).status).toBe(410);
    expect((await handleMemberLink(req('link', {}, { cookie: `${memberCookie()}; ${tablePass()}` }))).status).toBe(200);
    expect(d.linkCardByDiner.mock.calls[0]).toMatchObject([{}, { orgId: ORG, memberId: MEMBER, epoch: EPOCH }, { storeId: STORE, sessionId: SESSION }]);
    expect((await handleMemberCodeCancel(req('code/cancel', { redemptionId: 'bad' }, { cookie: memberCookie() }))).status).toBe(400);
    expect((await handleMemberCodeCancel(req('code/cancel', { redemptionId: REWARD }, { cookie: memberCookie() }))).status).toBe(200);
    expect(d.cancelRedemptionCode.mock.calls[0]![2]).toEqual({ redemptionId: REWARD });
  });

  it('the member cookie and the table pass cannot stand in for each other, and an expired member cookie is refused [kills: shared signing label; no expiry]', () => {
    const asMember = new Request('http://x.test', { headers: { cookie: memberCookie().replace('diner_member=', 'diner_sess=') } });
    expect(readSessionPass(asMember, SECRET, NOW())).toBeNull();
    const asSession = new Request('http://x.test', { headers: { cookie: tablePass().replace('diner_sess=', 'diner_member=') } });
    expect(readMemberPass(asSession, SECRET, NOW())).toBeNull();
    const old = new Request('http://x.test', { headers: { cookie: memberSetCookie(MEMBER, EPOCH, SECRET, NOW() - 31 * 24 * 3600).split(';')[0]! } });
    expect(readMemberPass(old, SECRET, NOW())).toBeNull();
  });

  it('change password: needs the signed member cookie, takes the new password only, and a pending temporary password makes the card answer 403 "Set a new password first." [kills: a member id from the body; the card opening on a temporary password]', async () => {
    expect((await handleMemberPassword(req('password', { currentPassword: 'Temp1234ab', newPassword: 'my own new password' }))).status).toBe(401); // no cookie
    expect((await handleMemberPassword(req('password', {}, { cookie: memberCookie() }))).status).toBe(400); // no new password
    expect((await handleMemberPassword(req('password', { newPassword: 'my own new password' }, { cookie: memberCookie() }))).status).toBe(400); // no temporary password typed
    expect(d.changeMemberPassword).not.toHaveBeenCalled();
    d.changeMemberPassword.mockResolvedValue({ epoch: '1797389999999999' });
    const ok = await handleMemberPassword(req('password', { currentPassword: 'Temp1234ab', newPassword: 'my own new password', memberId: '99999999-9999-4999-8999-999999999999' }, { cookie: memberCookie() }));
    expect(ok.status).toBe(200);
    // the reply carries a NEW cookie on the NEW epoch (the old one is dead the moment the password changes)
    const fresh = readMemberPass(new Request('http://x.test', { headers: { cookie: cookieOf(ok, 'diner_member')! } }), SECRET, NOW());
    expect(fresh).toMatchObject({ memberId: MEMBER, epoch: '1797389999999999' });
    expect(d.changeMemberPassword.mock.calls[0]![1]).toEqual({ orgId: ORG, memberId: MEMBER, epoch: EPOCH }); // the cookie's member, never the body's
    expect(d.changeMemberPassword.mock.calls[0]![2]).toEqual({ currentPassword: 'Temp1234ab', newPassword: 'my own new password' });
    expect(principal).toHaveBeenCalledWith(ORG, { memberId: MEMBER });
    d.loadMemberCard.mockRejectedValue(new RefusalError('loyalty: set a new password first', S.MUST_CHANGE));
    const card = await handleMemberCard(req('card', undefined, { method: 'GET', cookie: memberCookie() }));
    expect(card.status).toBe(403);
    expect(await card.json()).toEqual({ ok: false, error: 'Set a new password first.' });
    d.changeMemberPassword.mockRejectedValue(new RefusalError('loyalty: password too short', S.PASSWORD_SHORT));
    expect((await handleMemberPassword(req('password', { currentPassword: 'Temp1234ab', newPassword: 'short' }, { cookie: memberCookie() }))).status).toBe(409);
  });

  it('a cookie from before a reset or a change is answered 401 "Please sign in again." and cleared; the epoch comes from the cookie, never the body; a cookie with no epoch is refused [kills: a stale cookie that still opens the card; an epoch from the request]', async () => {
    d.loadMemberCard.mockRejectedValue(new RefusalError('loyalty: stale session, sign in again', S.SIGN_IN_AGAIN));
    const stale = await handleMemberCard(req('card', undefined, { method: 'GET', cookie: memberCookie(MEMBER, '1797000000000000') }));
    expect(stale.status).toBe(401);
    expect(await stale.json()).toEqual({ ok: false, error: 'Please sign in again.' });
    expect(stale.headers.getSetCookie().join(';')).toMatch(/diner_member=;.*Max-Age=0/);
    expect(d.loadMemberCard.mock.calls[0]![1]).toEqual({ orgId: ORG, memberId: MEMBER, epoch: '1797000000000000' });
    d.cancelRedemptionCode.mockRejectedValue(new RefusalError('loyalty: stale session, sign in again', S.SIGN_IN_AGAIN));
    expect((await handleMemberCodeCancel(req('code/cancel', { redemptionId: REWARD, epoch: EPOCH }, { cookie: memberCookie(MEMBER, '1797000000000000') }))).status).toBe(401);
    expect(d.cancelRedemptionCode.mock.calls[0]![1]).toMatchObject({ epoch: '1797000000000000' });
    // an old-format cookie (id and expiry only, no epoch) is no longer a member pass
    const body = Buffer.from(JSON.stringify({ memberId: MEMBER, exp: NOW() + 3600 }), 'utf8').toString('base64url');
    const sig = memberCookie().split('.')[1]!;
    expect(readMemberPass(new Request('http://x.test', { headers: { cookie: `diner_member=${body}.${sig}` } }), SECRET, NOW())).toBeNull();
    const noEpoch = await handleMemberCard(req('card', undefined, { method: 'GET', cookie: `diner_member=${body}.${sig}` }));
    expect(noEpoch.status).toBe(401);
  });
});
