import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T-757 c (S-27) - per-member limits on the loyalty member routes (handlers called with a Request; the domain and the transaction are stubbed). Each route: limit+1 calls from one member in one
 * window, the last is 429 with the existing too-many sentence and the domain function is not called for it; a second member is not affected; after the window the first member is accepted again.
 * The numbers are written out here on purpose (not read from the constants), so lifting a limit makes exactly its own test go red.
 */
vi.mock('server-only', () => ({}));
const { d } = vi.hoisted(() => ({
  d: { changeMemberPassword: vi.fn(), loadMemberCard: vi.fn(), createRedemptionCode: vi.fn(), cancelRedemptionCode: vi.fn(), linkCardByDiner: vi.fn(), checkDinerParticipant: vi.fn() },
}));
vi.mock('@shareat/db', async () => ({
  ...(await vi.importActual<object>('@shareat/db')),
  withDinerPrincipal: async (_o: string, fn: (tx: unknown) => unknown) => fn({}),
  withDinerMemberPrincipal: async (_o: string, _ctx: unknown, fn: (tx: unknown) => unknown) => fn({}),
}));
vi.mock('@shareat/domain', async () => {
  const diner = await vi.importActual<typeof import('../../../../../../packages/domain/src/diner')>('../../../../../../packages/domain/src/diner');
  const loyalty = await vi.importActual<typeof import('../../../../../../packages/domain/src/loyalty/diner')>('../../../../../../packages/domain/src/loyalty/diner');
  const sentences = await vi.importActual<typeof import('../../../../../../packages/domain/src/loyalty/refusal')>('../../../../../../packages/domain/src/loyalty/refusal');
  const db = await vi.importActual<typeof import('@shareat/db')>('@shareat/db');
  return { ...diner, RefusalError: db.RefusalError, LOYALTY_CONSENT: loyalty.LOYALTY_CONSENT, LOYALTY_SENTENCES: sentences.LOYALTY_SENTENCES, ...Object.fromEntries(Object.entries(d).map(([k, v]) => [k, (...a: unknown[]) => v(...a)])) };
});

import { handleMemberCard, handleMemberCode, handleMemberCodeCancel, handleMemberLink, handleMemberPassword, resetMemberLimitersForTests } from '@/server/diner/member-handlers';
import { memberSetCookie, sessionSetCookie } from '@/server/diner/cookies';

const SECRET = 'diner-test-secret-0123456789-abcdefghijkl';
const ORG = '11111111-1111-4111-8111-111111111111';
const SESSION = '33333333-3333-4333-8333-333333333333';
const MEMBER_A = '44444444-4444-4444-8444-444444444444';
const MEMBER_B = '66666666-6666-4666-8666-666666666666';
const REWARD = '55555555-5555-4555-8555-555555555555';
const REDEMPTION = '77777777-7777-4777-8777-777777777777';
const TOO_MANY = 'Too many tries. Wait a few minutes, then try again.';
const NOW = () => Math.floor(Date.now() / 1000);
const EPOCH = '1797389839082478';

const memberCookie = (id: string) => memberSetCookie(id, EPOCH, SECRET, NOW()).split(';')[0]!;
const tablePass = () => sessionSetCookie({ sessionId: SESSION, participantId: 'p1', version: 1, exp: NOW() + 3600 }, SECRET, NOW()).split(';')[0]!;
function call(path: string, id: string | null, body: BodyInit | undefined, method = 'POST'): Request {
  const cookie = [id ? memberCookie(id) : null, tablePass()].filter(Boolean).join('; ');
  return new Request(`http://x.test/api/diner/member/${path}`, { method, headers: { 'content-type': 'application/json', 'x-real-ip': '203.0.113.7', cookie }, ...(body === undefined ? {} : { body }) });
}
const json = (v: unknown) => JSON.stringify(v);

let clock = 0;
beforeEach(() => {
  process.env.DINER_JOIN_SECRET = SECRET;
  process.env.DINER_ORG_ID = ORG;
  clock = Date.now();
  resetMemberLimitersForTests(() => clock);
  for (const m of Object.values(d)) m.mockReset();
  d.checkDinerParticipant.mockResolvedValue({ storeId: 'store' });
  d.loadMemberCard.mockResolvedValue({ points: 0 });
  d.linkCardByDiner.mockResolvedValue(undefined);
  d.createRedemptionCode.mockResolvedValue({ code: 'ABC123', expiresAt: new Date('2026-12-20T10:00:00Z'), rewardName: 'r', pointsCost: 1, redemptionId: REDEMPTION });
  d.cancelRedemptionCode.mockResolvedValue(undefined);
  d.changeMemberPassword.mockResolvedValue({ epoch: EPOCH });
});

/** n calls from member A must pass; one more is the 429 and reaches no domain function; member B passes; after the window member A passes again. */
async function pinLimit(name: string, n: number, run: (id: string | null) => Promise<Response>, domain: ReturnType<typeof vi.fn>): Promise<void> {
  for (let i = 0; i < n; i++) expect((await run(MEMBER_A)).status, `${name} #${i + 1}`).not.toBe(429);
  domain.mockClear();
  const over = await run(MEMBER_A);
  expect(over.status, `${name} over the limit`).toBe(429);
  expect(await over.json()).toEqual({ ok: false, error: TOO_MANY });
  expect(domain, `${name}: the domain was asked on a refused call`).not.toHaveBeenCalled();
  expect((await run(MEMBER_B)).status, `${name} second member`).not.toBe(429);
  clock += 60_000;
  expect((await run(MEMBER_A)).status, `${name} after the window`).not.toBe(429);
}

describe('T-757 c (S-27) per-member limits on the loyalty member routes', () => {
  it('card: the 61st read in a minute is refused [kills: no card limit]', async () => {
    await pinLimit('card', 60, (id) => handleMemberCard(call('card', id, undefined, 'GET')), d.loadMemberCard);
  });

  it('link: the 11th call in a minute is refused [kills: no link limit]', async () => {
    await pinLimit('link', 10, (id) => handleMemberLink(call('link', id, json({}))), d.linkCardByDiner);
  });

  it('code: the 11th call in a minute is refused [kills: no code limit]', async () => {
    await pinLimit('code', 10, (id) => handleMemberCode(call('code', id, json({ rewardId: REWARD }))), d.createRedemptionCode);
  });

  it('code cancel: the 11th call in a minute is refused [kills: no cancel limit]', async () => {
    await pinLimit('cancel', 10, (id) => handleMemberCodeCancel(call('code/cancel', id, json({ redemptionId: REDEMPTION }))), d.cancelRedemptionCode);
  });

  it('password: the 6th call in a minute is refused [kills: no password limit]', async () => {
    await pinLimit('password', 5, (id) => handleMemberPassword(call('password', id, json({ currentPassword: 'old one', newPassword: 'a new one' }))), d.changeMemberPassword);
  });

  it('a refused password call reads no body: the sentence comes back even for a body that is not JSON [kills: limit after the body read]', async () => {
    const raw = () => handleMemberPassword(call('password', MEMBER_A, '{not json'));
    for (let i = 0; i < 5; i++) expect((await raw()).status).toBe(400);
    const over = await raw();
    expect(over.status).toBe(429);
    expect(await over.json()).toEqual({ ok: false, error: TOO_MANY });
    expect(d.changeMemberPassword).not.toHaveBeenCalled();
  });

  it('a refused link call reads no body either [kills: limit after the body read, table routes]', async () => {
    const raw = () => handleMemberLink(call('link', MEMBER_A, '{not json'));
    for (let i = 0; i < 10; i++) expect((await raw()).status).not.toBe(429);
    expect((await raw()).status).toBe(429);
  });

  it('a call with no valid member cookie is refused as before and is not counted [kills: counting unsigned callers]', async () => {
    for (let i = 0; i < 80; i++) expect((await handleMemberPassword(call('password', null, json({})))).status).toBe(401);
    for (let i = 0; i < 80; i++) expect((await handleMemberCard(call('card', null, undefined, 'GET'))).status).toBe(401);
    expect((await handleMemberPassword(call('password', MEMBER_A, json({ currentPassword: 'old one', newPassword: 'a new one' })))).status).toBe(200);
  });

  it('the five routes keep separate counts for one member [kills: one shared counter]', async () => {
    for (let i = 0; i < 5; i++) await handleMemberPassword(call('password', MEMBER_A, json({ currentPassword: 'o', newPassword: 'n' })));
    expect((await handleMemberPassword(call('password', MEMBER_A, json({ currentPassword: 'o', newPassword: 'n' })))).status).toBe(429);
    expect((await handleMemberCard(call('card', MEMBER_A, undefined, 'GET'))).status).toBe(200);
    expect((await handleMemberLink(call('link', MEMBER_A, json({})))).status).toBe(200);
  });
});
