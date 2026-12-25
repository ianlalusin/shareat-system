import { config } from 'dotenv';
import postgres from 'postgres';
import { afterAll, describe, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => ({ jar: new Map<string, string>() }));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (n: string) => (H.jar.has(n) ? { name: n, value: H.jar.get(n)! } : undefined), set: (n: string, v: string) => H.jar.set(n, v), delete: (n: string | { name: string }) => H.jar.delete(typeof n === 'string' ? n : n.name), getAll: () => [] }),
  headers: async () => new Headers(),
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));

import { AuthenticationError, POS_TABLET_COOKIE, newSessionToken, posTabletTokenHash, resolveActor, setPin, signInOnPairedTablet, signInOnStockroomPhone, staffCodeToTabletEmployeeId } from '@shareat/auth';
import { closeDb, sessionsRepo } from '@shareat/db';
import { missingAction } from '../../src/app/inventory/deliveries/waiting-actions';
import { setTabletStockroomAction } from '../../src/app/settings/tablets/actions';
import { GET as posState } from '../../src/app/api/pos/state/route';
import { currentSession, requireActor, sessionCookieName } from '../../src/lib/session';
import { asOrg, uid } from '../../../../packages/domain/tests/integration/_fixtures/t475-ap';
import { t785Fixture } from '../../../../packages/domain/tests/integration/_fixtures/t785';

/** T-785 S3: a session made on the stockroom phone opens nothing else, whichever cookie carries it, and is never a cashier session. */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
const sql = postgres(url, { max: 4 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

let pinSeq = 0;
const nextPin = () => String(410_000 + ((process.pid * 89 + (pinSeq += 7907)) % 260_000));

async function setup(hint: string) {
  H.jar.clear();
  const f = await t785Fixture(sql, hint);
  const token = newSessionToken();
  const [pairing] = await sql<{ id: string }[]>`
    insert into pos_tablet_pairings (org_id, store_id, label, cookie_digest, paired_by, stockroom_enabled)
    values (${f.orgId}, ${f.storeId}, ${uid('Phone')}, ${posTabletTokenHash(token)}, ${f.adminId}, true) returning id`;
  const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${f.orgId}, ${uid('Stock')}) returning id`;
  await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${f.orgId}, 'admin')`;
  await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${f.storeId})`;
  await sql`insert into employments (org_id, person_id, store_id, staff_code, employment_status, started_on) values (${f.orgId}, ${p!.id}, ${f.storeId}, 'SE-007', 'regular', '2026-01-01')`;
  const pin = nextPin();
  await asOrg(f.orgId, (tx) => setPin(tx, { orgId: f.orgId, personId: p!.id, storeId: f.storeId, pin }));
  const who = { cookieToken: token, staffCode: staffCodeToTabletEmployeeId('SE-007')!, pin };
  return { ...f, token, pairingId: pairing!.id, personId: p!.id, who };
}

describe('a stockroom session opens /stockroom only', () => {
  it('resolveActor refuses it, so every page and action that reads a session refuses it', async () => {
    const f = await setup('s3act');
    const s = await signInOnStockroomPhone(null, f.who);
    await expect(resolveActor(null, s.token)).rejects.toThrow(AuthenticationError);

    H.jar.set(sessionCookieName(), s.token);
    expect(await currentSession()).toBeNull();
    await expect(requireActor('/dashboard')).rejects.toThrow('REDIRECT /sign-in?next=%2Fdashboard');
    await expect(missingAction(new FormData())).rejects.toThrow('REDIRECT /sign-in');
    await expect(setTabletStockroomAction(new FormData())).rejects.toThrow('REDIRECT /sign-in');
    expect((await posState(new Request('http://localhost/api/pos/state'))).status).toBe(401);
  });

  it('even for an administrator, who may do everything on their own sign-in', async () => {
    const f = await setup('s3admin');
    const s = await signInOnStockroomPhone(null, f.who);
    H.jar.set(sessionCookieName(), s.token);
    H.jar.set(POS_TABLET_COOKIE, f.token);
    expect(await currentSession()).toBeNull();
  });
});

describe('it is never a cashier session', () => {
  it('a stockroom sign-in ends no cashier sign-in and is ended by none; it gives no offline POS sign-in', async () => {
    const f = await setup('s3cash');
    const till = await signInOnPairedTablet(null, f.who);
    const room = await signInOnStockroomPhone(null, f.who);
    const again = await signInOnPairedTablet(null, f.who);
    const rows = await sql<{ device_id: string; ended_reason: string | null }[]>`select device_id, ended_reason from sessions where person_id = ${f.personId} order by issued_at, id`;
    expect(rows.map((r) => [r.device_id.startsWith('stockroom:'), r.ended_reason])).toEqual([
      [false, 'signed_out'],
      [true, null],
      [false, null],
    ]);
    const live = await asOrg(f.orgId, (tx) => sessionsRepo.listLiveCashierSessionsForStore(tx, f.orgId, f.storeId));
    expect(live.map((l) => l.id)).toEqual([again.sessionId]);
    await expect(resolveActor(null, again.token)).resolves.toMatchObject({ actor: { personId: f.personId } });
    expect([till.sessionId, room.sessionId]).toHaveLength(2);
  });
});
