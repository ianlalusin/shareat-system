import { config } from 'dotenv';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import {
  AuthorizationError,
  BAD_ID_OR_PIN,
  STOCKROOM_NOT_ALLOWED,
  STOCKROOM_OFF,
  newSessionToken,
  posTabletTokenHash,
  resolveStockroomSession,
  setPin,
  signInOnStockroomPhone,
  staffCodeToTabletEmployeeId,
  touchStockroomSession,
  unpairPosTablet,
} from '@shareat/auth';
import { closeDb } from '@shareat/db';
import { setTabletPosEnabled, setTabletStockroomEnabled } from '../../src/pos/tablet-link';
import { asOrg, uid } from './_fixtures/t475-ap';
import { t785Fixture } from './_fixtures/t785';

/** T-785 S3 (WO-24): the Stockroom switch and the Employee ID + PIN sign-in on a linked phone. */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
const sql = postgres(url, { max: 4 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

let pinSeq = 0;
const nextPin = () => String(730_000 + ((process.pid * 97 + (pinSeq += 7919)) % 260_000));

async function setup(hint: string) {
  const f = await t785Fixture(sql, hint);
  const token = newSessionToken();
  const [pairing] = await sql<{ id: string }[]>`
    insert into pos_tablet_pairings (org_id, store_id, label, cookie_digest, paired_by)
    values (${f.orgId}, ${f.storeId}, ${uid('Phone')}, ${posTabletTokenHash(token)}, ${f.adminId}) returning id`;
  const staff = async (grants: string[] = ['put_away_stock'], code = 7) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${f.orgId}, ${uid('Stock')}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${f.orgId}, 'staff')`;
    await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${f.storeId})`;
    const staffCode = `SE-${String(code).padStart(3, '0')}`;
    await sql`insert into employments (org_id, person_id, store_id, staff_code, employment_status, started_on) values (${f.orgId}, ${p!.id}, ${f.storeId}, ${staffCode}, 'regular', '2026-01-01')`;
    for (const g of grants) await sql`insert into person_grants (person_id, grant_name, granted_by, grant_source) values (${p!.id}, ${g}, ${f.adminId}, 'grant')`;
    const pin = nextPin();
    await asOrg(f.orgId, (tx) => setPin(tx, { orgId: f.orgId, personId: p!.id, storeId: f.storeId, pin }));
    return { personId: p!.id, pin, id: staffCodeToTabletEmployeeId(staffCode)! };
  };
  const setStockroom = (enabled: boolean, actor = f.admin) => asOrg(f.orgId, (tx) => setTabletStockroomEnabled(tx, actor, { pairingId: pairing!.id, enabled }));
  const signIn = (who: { pin: string; id: string }, cookie = token) => signInOnStockroomPhone(null, { cookieToken: cookie, staffCode: who.id, pin: who.pin });
  const resolve = (sessionToken: string, pairingCookie = token) => resolveStockroomSession(null, { sessionToken, pairingCookie });
  const sessionsOfPhone = () => sql<{ ended_reason: string | null; device_id: string }[]>`select ended_reason, device_id from sessions where device_id like ${'%' + pairing!.id} order by issued_at, id`;
  return { ...f, token, pairingId: pairing!.id, staff, setStockroom, signIn, resolve, sessionsOfPhone };
}

const refused = (p: Promise<unknown>) => p.then(() => null, (e: Error) => e);

describe('the Stockroom switch', () => {
  it('a new phone has it off, and sign-in is refused without a session', async () => {
    const f = await setup('s3off');
    const who = await f.staff();
    await expect(f.signIn(who)).rejects.toThrow(STOCKROOM_OFF);
    expect(await f.sessionsOfPhone()).toEqual([]);
  });

  it('only pair_pos_tablet at the store switches it', async () => {
    const f = await setup('s3cap');
    expect(await refused(f.setStockroom(true, f.floor))).toBeInstanceOf(AuthorizationError);
    await expect(f.setStockroom(true)).resolves.toMatchObject({ enabled: true });
    const [audit] = await sql<{ n: number }[]>`select count(*)::int n from audit_log where org_id = ${f.orgId} and action = 'pos_tablet.stockroom_set'`;
    expect(audit!.n).toBe(1);
  });

  it('switching it off ends the session and refuses the next sign-in', async () => {
    const f = await setup('s3end');
    await f.setStockroom(true);
    const who = await f.staff();
    const s = await f.signIn(who);
    await expect(f.resolve(s.token)).resolves.toMatchObject({ actor: { personId: who.personId }, storeId: f.storeId });
    await expect(f.setStockroom(false)).resolves.toMatchObject({ sessionsEnded: 1 });
    await expect(f.resolve(s.token)).resolves.toBeNull();
    await expect(f.signIn(who)).rejects.toThrow(STOCKROOM_OFF);
  });

  it('the POS switch does not touch a stockroom session', async () => {
    const f = await setup('s3pos');
    await f.setStockroom(true);
    const s = await f.signIn(await f.staff());
    await asOrg(f.orgId, (tx) => setTabletPosEnabled(tx, f.admin, { pairingId: f.pairingId, enabled: false }));
    await expect(f.resolve(s.token)).resolves.not.toBeNull();
  });

  it('removing the phone ends the session', async () => {
    const f = await setup('s3remove');
    await f.setStockroom(true);
    const s = await f.signIn(await f.staff());
    const [p] = await sql<{ label: string }[]>`select label from pos_tablet_pairings where id = ${f.pairingId}`;
    await asOrg(f.orgId, (tx) => unpairPosTablet(tx, f.admin, { pairingId: f.pairingId, confirmLabel: p!.label }));
    expect((await f.sessionsOfPhone()).map((r) => r.ended_reason)).toEqual(['revoked']);
    await expect(f.resolve(s.token)).resolves.toBeNull();
  });
});

describe('sign-in', () => {
  it('needs Put goods in a room at the store', async () => {
    const f = await setup('s3right');
    await f.setStockroom(true);
    await expect(f.signIn(await f.staff([]))).rejects.toThrow(STOCKROOM_NOT_ALLOWED);
    expect(await f.sessionsOfPhone()).toEqual([]);
  });

  it('a wrong PIN is refused with the till sentence, and the lockout stops the Employee ID', async () => {
    const f = await setup('s3lock');
    await f.setStockroom(true);
    const who = await f.staff();
    const wrong = { id: who.id, pin: who.pin === '999999' ? '888888' : '999999' };
    await expect(f.signIn(wrong)).rejects.toThrow(BAD_ID_OR_PIN);
    for (let i = 0; i < 6; i++) await refused(f.signIn(wrong));
    const err = await refused(f.signIn(who));
    expect(err).toBeInstanceOf(Error);
    expect((err as { throttled?: boolean }).throttled).toBe(true);
  });

  it('an unlinked phone is refused', async () => {
    const f = await setup('s3nolink');
    await f.setStockroom(true);
    await expect(f.signIn(await f.staff(), newSessionToken())).rejects.toThrow(STOCKROOM_OFF);
    expect(await f.sessionsOfPhone()).toEqual([]);
  });
});

describe('5 minutes without a tap', () => {
  const minutesLeft = async (pairingId: string) =>
    Number((await sql<{ m: string }[]>`select extract(epoch from expires_at - now()) / 60 as m from sessions where device_id = ${'stockroom:' + pairingId}`)[0]!.m);

  it('the session lasts 5 minutes, a tap slides it, and an idle one is gone', async () => {
    const f = await setup('s3idle');
    await f.setStockroom(true);
    const s = await f.signIn(await f.staff());
    expect(await minutesLeft(f.pairingId)).toBeLessThanOrEqual(5);
    expect(await minutesLeft(f.pairingId)).toBeGreaterThan(4);
    await sql`update sessions set expires_at = now() + interval '1 minute' where device_id = ${'stockroom:' + f.pairingId}`;
    await expect(touchStockroomSession(null, { sessionToken: s.token, pairingCookie: f.token })).resolves.toBe(true);
    expect(await minutesLeft(f.pairingId)).toBeGreaterThan(4);
    await sql`update sessions set issued_at = now() - interval '6 minutes', expires_at = now() - interval '1 second' where device_id = ${'stockroom:' + f.pairingId}`;
    await expect(touchStockroomSession(null, { sessionToken: s.token, pairingCookie: f.token })).resolves.toBe(false);
    await expect(f.resolve(s.token)).resolves.toBeNull();
  });

  it('never outlives 12 hours', async () => {
    const f = await setup('s3cap12');
    await f.setStockroom(true);
    const s = await f.signIn(await f.staff());
    await sql`update sessions set issued_at = now() - interval '11 hours 59 minutes' where device_id = ${'stockroom:' + f.pairingId}`;
    await touchStockroomSession(null, { sessionToken: s.token, pairingCookie: f.token });
    expect(await minutesLeft(f.pairingId)).toBeLessThanOrEqual(1.1);
  });

  it('a session works only with the cookie of the phone it was made on', async () => {
    const a = await setup('s3a');
    const b = await setup('s3b');
    await a.setStockroom(true);
    await b.setStockroom(true);
    const s = await a.signIn(await a.staff());
    await expect(a.resolve(s.token, b.token)).resolves.toBeNull();
  });
});
