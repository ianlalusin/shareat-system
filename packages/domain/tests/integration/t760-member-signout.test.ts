import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * T-760 S-15 - signing out really ends the member's session, on real PostgreSQL, run AS the diner role like the sign-in itself. A copy of the cookie (the same member id and epoch) is
 * refused after the sign-out; a stale cookie (an old epoch) and a member that does not exist change nothing. Each case names the mutant it kills.
 */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);

import { withDinerMemberPrincipal, RefusalError } from '@shareat/db';
import { toBusinessDate } from '@shareat/core/datetime';
import { LOYALTY_CONSENT, requireCurrentSession, signOutMember } from '../../src';
import { closeAll, sql, uuid, world } from './_fixtures/t531-day-close';
import { signUpGood } from './_fixtures/t758-card-code';

afterAll(closeAll);

const TODAY = toBusinessDate(new Date(Date.now() - 4 * 3_600_000));
const epochOf = async (memberId: string) => (await sql<{ e: string }[]>`select ((extract(epoch from set_at) * 1000000)::bigint)::text e from loyalty_member_logins where member_id = ${memberId}`)[0]!.e;

async function member() {
  const f = await world('live', TODAY);
  const phone = `09${String(190_000_000 + (Date.now() % 1_000_000) * 10 + Math.floor(Math.random() * 9)).slice(0, 9)}`;
  const { memberId } = await withDinerMemberPrincipal(f.orgId, { mode: 'auth' }, (tx) =>
    signUpGood(tx, { orgId: f.orgId, ipHash: 'ip-t760' }, { phone, name: 'Sam Signout', password: 'correct horse', consentAccepted: true, consentVersion: LOYALTY_CONSENT.version }),
  );
  return { orgId: f.orgId, memberId };
}
const signOut = (m: { orgId: string }, memberId: string, epoch: string) => withDinerMemberPrincipal(m.orgId, { memberId }, (tx) => signOutMember(tx, { orgId: m.orgId, memberId, epoch }));
const stillGood = (m: { orgId: string }, memberId: string, epoch: string) =>
  withDinerMemberPrincipal(m.orgId, { memberId }, (tx) => requireCurrentSession(tx, { orgId: m.orgId, memberId, epoch })).then(() => true, (e: unknown) => (e instanceof RefusalError ? false : Promise.reject(e)));

describe('T-760 S-15 sign-out ends the session', () => {
  it('after sign-out the SAME cookie (member id + epoch) is refused [kills: sign-out that only clears the cookie]', async () => {
    const m = await member();
    const before = await epochOf(m.memberId);
    expect(await stillGood(m, m.memberId, before)).toBe(true);
    expect(await signOut(m, m.memberId, before)).toBe(true);
    expect(await stillGood(m, m.memberId, before)).toBe(false);
    expect(await epochOf(m.memberId)).not.toBe(before);
  });

  it('a stale cookie (an old epoch) bumps nothing [kills: a bump from any cookie]', async () => {
    const m = await member();
    const now = await epochOf(m.memberId);
    expect(await signOut(m, m.memberId, '1')).toBe(false);
    expect(await epochOf(m.memberId)).toBe(now);
    expect(await stillGood(m, m.memberId, now)).toBe(true);
  });

  it('a member id that does not exist changes nothing and does not throw', async () => {
    const m = await member();
    expect(await signOut(m, uuid(), '1')).toBe(false);
  });

  it('signing out one member does not touch another member of the same org [kills: an update with no member filter]', async () => {
    const a = await member();
    const b = await withDinerMemberPrincipal(a.orgId, { mode: 'auth' }, (tx) =>
      signUpGood(tx, { orgId: a.orgId, ipHash: 'ip-t760' }, { phone: `09${String(195_000_000 + (Date.now() % 1_000_000) * 10 + Math.floor(Math.random() * 9)).slice(0, 9)}`, name: 'Bea Other', password: 'correct horse', consentAccepted: true, consentVersion: LOYALTY_CONSENT.version }),
    );
    const bEpoch = await epochOf(b.memberId);
    await signOut(a, a.memberId, await epochOf(a.memberId));
    expect(await epochOf(b.memberId)).toBe(bEpoch);
  });
});
