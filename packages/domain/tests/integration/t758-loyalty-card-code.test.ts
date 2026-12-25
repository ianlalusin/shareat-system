import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * T-758 (security audit S-09) - a loyalty card is opened or claimed only with a card code the cashier gave for THAT phone number, on real PostgreSQL.
 * Pinned: no code is refused before the limiter and counts nothing; a wrong code is a RETURNED answer (so its recorded try commits, each call in its own transaction as the route
 * runs them) and ends in the pause sentence; a wrong code on a free, a parked and a taken phone gives the SAME answer; a code for phone A never opens phone B; a good code opens a
 * new card and claims a parked one (keeping its points); who may give a code (record_sale at the store; a manager for an old card with points) and the audit row (no phone, no code).
 * Every case names the mutant it kills: [kills: ...].
 */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);

import { AuthorizationError } from '@shareat/auth';
import { RefusalError, withDinerMemberPrincipal, type Tx } from '@shareat/db';
import { toBusinessDate } from '@shareat/core/datetime';
import { issueLoyaltyCardCode, setLoyaltyStoreSwitch, signInMember, signUpMember, LOYALTY_SENTENCES as S, type SignUpInput } from '../../src';
import { asOrg, closeAll, sql, world } from './_fixtures/t531-day-close';
import { CARD_DEPS, CARD_SECRET, cardCodeFor, signUpGood } from './_fixtures/t758-card-code';

afterAll(closeAll);

const TODAY = toBusinessDate(new Date(Date.now() - 4 * 3_600_000));
let phoneSeq = 0;
const newPhone = () => `09${String(180_000_000 + (Date.now() % 1_000_000) * 10 + ++phoneSeq).slice(0, 9)}`;

async function rule(f: { orgId: string; adminId: string }, key: string, value: string) {
  await sql`insert into business_rule_values (org_id, key, value, effective_from, set_by, reason) values (${f.orgId}, ${key}, ${value}, '2000-01-01', ${f.adminId}, 'test')`;
}

/** A live world with loyalty ON (rule + store switch) unless `on` is false. */
async function loyal(o: { on?: boolean } = {}) {
  const f = await world('live', TODAY);
  if (o.on !== false) {
    await rule(f, 'loyalty.enabled', '1');
    await asOrg(f.orgId, (tx) => setLoyaltyStoreSwitch(tx, f.admin, { storeId: f.storeId, enabled: true }));
  }
  return { f };
}
type L = Awaited<ReturnType<typeof loyal>>;

const asAuth = <T>(orgId: string, fn: (tx: Tx) => Promise<T>) => withDinerMemberPrincipal(orgId, { mode: 'auth' }, fn);
const who = (l: L, ip = 'ip-t758') => ({ orgId: l.f.orgId, ipHash: ip });
const base = { name: 'Pia Phone', password: 'pw-for-pia-1', consentAccepted: true, consentVersion: 'v1' } as const;
/** One sign-up call in its OWN transaction (as the route runs it), with the code given as is. */
const signUp = (l: L, input: Pick<SignUpInput, 'phone'> & Partial<SignUpInput>, o: { ip?: string; deps?: { secret: string | null; now?: () => number } } = {}) =>
  asAuth(l.f.orgId, (tx) => signUpMember(tx, who(l, o.ip), { ...base, ...input }, o.deps ?? CARD_DEPS));

async function sentenceOf(p: Promise<unknown>): Promise<string> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'expected a refusal, got success').not.toBeNull();
  expect(err).toBeInstanceOf(RefusalError);
  return (err as RefusalError).userMessage;
}
async function badOf(p: Promise<{ ok: boolean; sentence?: string }>): Promise<string> {
  const r = await p;
  expect(r.ok, 'expected a returned wrong-code answer').toBe(false);
  return r.sentence as string;
}
async function denied(p: Promise<unknown>): Promise<void> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'expected the capability to refuse').toBeInstanceOf(AuthorizationError);
}

/** A parked v1 card (no sign-in) with 40 points, on a phone given as typed (09...) - returns the member id. */
async function parkCard(l: L, typed: string): Promise<string> {
  const phone = `+63${typed.slice(1)}`;
  const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${l.f.orgId}, 'Legacy Lola') returning id`;
  await sql`insert into person_identities (person_id, kind, value) values (${p!.id}, 'phone', ${phone})`;
  const [m] = await sql<{ id: string }[]>`insert into loyalty_members (org_id, person_id, display_name, source) values (${l.f.orgId}, ${p!.id}, 'Legacy Lola', 'v1_legacy_unclaimed') returning id`;
  await sql`insert into loyalty_ledger (org_id, member_id, kind, points) values (${l.f.orgId}, ${m!.id}, 'v1_opening', 40)`;
  return m!.id;
}
const balance = async (memberId: string) => Number((await sql<{ b: string }[]>`select coalesce(sum(points), 0) b from loyalty_ledger where member_id = ${memberId}`)[0]!.b);

const issue = (l: L, actor: L['f']['counter'], phone: string, deps: { secret: string | null; now?: () => number } = CARD_DEPS) =>
  asOrg(l.f.orgId, (tx) => issueLoyaltyCardCode(tx, actor, { storeId: l.f.storeId, phone }, deps));

describe('T-758 sign-up needs the card code', () => {
  it('no code sent is the needed sentence, thrown BEFORE the limiter, and counts nothing [kills: a missing code that is guessable or burns tries]', async () => {
    const l = await loyal();
    await rule(l.f, 'loyalty.login_max_tries', '2');
    const phone = newPhone();
    for (let i = 0; i < 5; i++) expect(await sentenceOf(signUp(l, { phone }))).toBe(S.CARD_CODE_NEEDED);
    expect(await sentenceOf(signUp(l, { phone, cardCode: '  ' }))).toBe(S.CARD_CODE_NEEDED);
    // five tries with no code left the limiter untouched: two wrong codes are still ANSWERED, the third is the pause
    expect(await badOf(signUp(l, { phone, cardCode: 'WRONGCODE' }))).toBe(S.CARD_CODE_BAD);
    expect(await badOf(signUp(l, { phone, cardCode: 'WRONGCODE' }))).toBe(S.CARD_CODE_BAD);
    expect(await sentenceOf(signUp(l, { phone, cardCode: 'WRONGCODE' }))).toMatch(/Too many tries/);
  });

  it('a wrong code on a FREE phone, a PARKED phone and a TAKEN phone is the same answer, and creates or claims nothing [kills: a phone-state leak; a claim without proof]', async () => {
    const l = await loyal();
    const free = newPhone();
    const parkedTyped = newPhone();
    const parkedId = await parkCard(l, parkedTyped);
    const taken = newPhone();
    await asAuth(l.f.orgId, (tx) => signUpGood(tx, who(l), { ...base, phone: taken }));
    const a = await badOf(signUp(l, { phone: free, cardCode: 'ABCDEFGH' }, { ip: 'ip-a' }));
    const b = await badOf(signUp(l, { phone: parkedTyped, cardCode: 'ABCDEFGH' }, { ip: 'ip-b' }));
    const c = await badOf(signUp(l, { phone: taken, cardCode: 'ABCDEFGH' }, { ip: 'ip-c' }));
    expect([a, b, c]).toEqual([S.CARD_CODE_BAD, S.CARD_CODE_BAD, S.CARD_CODE_BAD]);
    expect(await balance(parkedId)).toBe(40);
    const [still] = await sql<{ n: string }[]>`select count(*)::text n from loyalty_member_logins where member_id = ${parkedId}`;
    expect(still!.n).toBe('0');
    const [made] = await sql<{ n: string }[]>`select count(*)::text n from person_identities where kind = 'phone' and value = ${`+63${free.slice(1)}`}`;
    expect(made!.n).toBe('0');
  });

  it('a code issued for phone A does not open phone B [kills: a code that is not bound to the phone]', async () => {
    const l = await loyal();
    const a = newPhone();
    const b = newPhone();
    expect(await badOf(signUp(l, { phone: b, cardCode: cardCodeFor(l.f.orgId, a) }))).toBe(S.CARD_CODE_BAD);
    // and a code from another organisation does not open this one's phone either
    expect(await badOf(signUp(l, { phone: a, cardCode: cardCodeFor('00000000-0000-4000-8000-000000000000', a) }))).toBe(S.CARD_CODE_BAD);
  });

  it('a good code opens a NEW card on a free phone, and the same code cannot make a second one [kills: no card made; a reusable code]', async () => {
    const l = await loyal();
    const phone = newPhone();
    const r = await signUp(l, { phone, cardCode: cardCodeFor(l.f.orgId, phone) });
    expect(r).toMatchObject({ ok: true, claimed: false });
    expect(await sentenceOf(signUp(l, { phone, cardCode: cardCodeFor(l.f.orgId, phone) }, { ip: 'ip-second' }))).toBe(S.PHONE_TAKEN);
    // typed the way a person types it: lower case, a space in the middle
    const other = newPhone();
    const code = cardCodeFor(l.f.orgId, other);
    expect(await signUp(l, { phone: other, cardCode: `${code.slice(0, 4).toLowerCase()} ${code.slice(4)}` })).toMatchObject({ ok: true });
  });

  it('a good code on a PARKED phone claims the v1 card and keeps its points [kills: a claim that loses the points]', async () => {
    const l = await loyal();
    const typed = newPhone();
    const memberId = await parkCard(l, typed);
    const r = await signUp(l, { phone: typed, cardCode: cardCodeFor(l.f.orgId, typed) });
    expect(r).toMatchObject({ ok: true, claimed: true, memberId });
    expect(await balance(memberId)).toBe(40);
  });

  it('wrong codes count against the existing limiter and end in the pause sentence, each call in its own transaction [kills: a THROWN wrong code (its try rolled back, so guessing is free)]', async () => {
    const l = await loyal();
    await rule(l.f, 'loyalty.login_max_tries', '3');
    const phone = newPhone();
    for (let i = 0; i < 3; i++) expect(await badOf(signUp(l, { phone, cardCode: `WRONG00${i}` }, { ip: 'ip-guess' }))).toBe(S.CARD_CODE_BAD);
    expect(await sentenceOf(signUp(l, { phone, cardCode: 'WRONG004' }, { ip: 'ip-guess' }))).toMatch(/Too many tries/);
    // the pause holds for the GOOD code too, until it ends
    expect(await sentenceOf(signUp(l, { phone, cardCode: cardCodeFor(l.f.orgId, phone) }, { ip: 'ip-guess' }))).toMatch(/Too many tries/);
    // the tries are rows that COMMITTED (not an in-memory count)
    const [rows] = await sql<{ n: string }[]>`select count(*)::text n from loyalty_login_attempts where org_id = ${l.f.orgId}`;
    expect(Number(rows!.n)).toBeGreaterThanOrEqual(2);
    // a sign-up pause never locks a real member's sign-in (separate keys)
    const other = newPhone();
    await signUp(l, { phone: other, cardCode: cardCodeFor(l.f.orgId, other) }, { ip: 'ip-fine' });
    expect(await asAuth(l.f.orgId, (tx) => signInMember(tx, who(l, 'ip-guess'), { phone: other, password: base.password }))).toMatchObject({ ok: true });
  });

  it('without the join secret sign-up is refused closed, even with a code that looks right [kills: an open door when the secret is missing]', async () => {
    const l = await loyal();
    const phone = newPhone();
    expect(await badOf(signUp(l, { phone, cardCode: cardCodeFor(l.f.orgId, phone) }, { deps: { secret: null } }))).toBe(S.CARD_CODE_BAD);
    expect(await badOf(signUp(l, { phone, cardCode: cardCodeFor(l.f.orgId, phone) }, { deps: { secret: 'too-short' }, ip: 'ip-short' }))).toBe(S.CARD_CODE_BAD);
  });

  it('the rule decides the length and the lifetime, and the clock decides the window [kills: literals in code]', async () => {
    const l = await loyal();
    await rule(l.f, 'loyalty.card_code_length', '6');
    await rule(l.f, 'loyalty.card_code_minutes', '30');
    const phone = newPhone();
    const now = Date.now();
    const code = cardCodeFor(l.f.orgId, phone, { minutes: 30, length: 6, nowMs: now });
    expect(code).toHaveLength(6);
    expect(await badOf(signUp(l, { phone, cardCode: cardCodeFor(l.f.orgId, phone, { nowMs: now }) }, { deps: { ...CARD_DEPS, now: () => now }, ip: 'ip-len' }))).toBe(S.CARD_CODE_BAD); // an 8-character code under a 6-character rule
    // a code from two windows (60 minutes) ago has run out
    const old = cardCodeFor(l.f.orgId, phone, { minutes: 30, length: 6, nowMs: now - 61 * 60_000 });
    expect(await badOf(signUp(l, { phone, cardCode: old }, { deps: { ...CARD_DEPS, now: () => now }, ip: 'ip-old' }))).toBe(S.CARD_CODE_BAD);
    expect(await signUp(l, { phone, cardCode: code }, { deps: { ...CARD_DEPS, now: () => now }, ip: 'ip-good' })).toMatchObject({ ok: true });
  });
});

describe('T-758 who may give a card code', () => {
  it('a cashier gets a code for a free number; it works for that number, and the audit row carries no phone and no code [kills: a code that does not open the card; PII in the log]', async () => {
    const l = await loyal();
    const phone = newPhone();
    const given = await issue(l, l.f.counter, phone);
    expect(given).toMatchObject({ minutes: 15, parked: false });
    expect(given.code).toHaveLength(8);
    expect(await signUp(l, { phone, cardCode: given.code })).toMatchObject({ ok: true, claimed: false });
    const rows = await sql<{ action: string; entity_id: string | null; after: unknown; before: unknown }[]>`select action, entity_id, before, after from audit_log where org_id = ${l.f.orgId} and action = 'loyalty.card_code_issued'`;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.after).toEqual({ parked: false });
    const text = JSON.stringify(await sql`select * from audit_log where org_id = ${l.f.orgId}`);
    expect(text).not.toContain(given.code);
    expect(text).not.toContain(phone.slice(-7));
    expect(text).not.toContain(CARD_SECRET);
  });

  it('refused without record_sale, and refused at a store the actor has no access to [kills: a missing capability check]', async () => {
    const l = await loyal();
    const phone = newPhone();
    await denied(issue(l, l.f.kitchen, phone));
    await denied(issue(l, l.f.managerOther, phone));
    const rows = await sql<{ n: string }[]>`select count(*)::text n from audit_log where org_id = ${l.f.orgId} and action = 'loyalty.card_code_issued'`;
    expect(rows[0]!.n).toBe('0');
  });

  it('refused when loyalty is off at the store, for a bad number, when the secret is missing, and for a number that already signs in [kills: a code where no card can be made]', async () => {
    const off = await loyal({ on: false });
    expect(await sentenceOf(issue(off, off.f.counter, newPhone()))).toBe(S.OFF);
    const l = await loyal();
    expect(await sentenceOf(issue(l, l.f.counter, '12345'))).toBe(S.PHONE_BAD);
    expect(await sentenceOf(issue(l, l.f.counter, newPhone(), { secret: null }))).toBe(S.CARD_CODE_OFF);
    const phone = newPhone();
    await signUp(l, { phone, cardCode: cardCodeFor(l.f.orgId, phone) });
    expect(await sentenceOf(issue(l, l.f.counter, phone))).toBe(S.CARD_CODE_HAS_CARD);
  });

  it('an OLD card with points: a cashier without approve_pos_correction is refused, a manager who holds it is given the code with parked true, and the audit names the member [kills: a dialog that finds and claims old cards by itself]', async () => {
    const l = await loyal();
    const typed = newPhone();
    const memberId = await parkCard(l, typed);
    expect(await sentenceOf(issue(l, l.f.counter, typed))).toBe(S.CARD_CODE_OLD_CARD);
    const given = await issue(l, l.f.manager, typed);
    expect(given.parked).toBe(true);
    expect(await signUp(l, { phone: typed, cardCode: given.code })).toMatchObject({ ok: true, claimed: true, memberId });
    expect(await balance(memberId)).toBe(40);
    const rows = await sql<{ entity_id: string | null; after: unknown }[]>`select entity_id, after from audit_log where org_id = ${l.f.orgId} and action = 'loyalty.card_code_issued'`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ entity_id: memberId, after: { parked: true } });
    expect(JSON.stringify(rows)).not.toContain(typed.slice(-7));
  });
});
