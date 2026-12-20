import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it, vi } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';
import { generateSealKeyPair, sealSecrets } from '@shareat/core/face-seal';
import { PIN_DAY_MISS_CEILING, PIN_MISS_WAIT_SENTENCE, wrongPinSentence } from '@shareat/core/pin-rules';

/**
 * T-761 S1 - the clock takes Employee ID + PIN, works without the camera, and a PIN alone finds nobody. Against a real database.
 * Every test names the mutant that turns it red (each was run: the change was made, the test failed, `git checkout` put it back).
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - name must contain "_test".`);

// A throwaway key pair made here and never printed: the server's seal key, set BEFORE anything reads the environment.
const SEAL = await generateSealKeyPair();
process.env.FACE_SEAL_PRIVATE_KEY = SEAL.privateKeyPkcs8;

// Counts how many slow hashes ran (the "same work on every path" and "no hash after the ceiling" assertions).
const hashRuns = vi.hoisted(() => ({ n: 0 }));
vi.mock('../../../auth/src/credentials', async (orig) => {
  const real = await orig<typeof import('../../../auth/src/credentials')>();
  return {
    ...real,
    verifyPin: (...a: Parameters<typeof real.verifyPin>) => {
      hashRuns.n++;
      return real.verifyPin(...a);
    },
  };
});

import { APP_ROLE, closeDb, pinAttemptsRepo, transaction, type Tx } from '@shareat/db';
import {
  AuthenticationError,
  BAD_ID_OR_PIN,
  TILL_ID_STOPPED,
  TillIdCeilingError,
  CLOCK_ID_PAUSED,
  CLOCK_PASSCODE_PAUSED,
  CLOCK_PASSCODE_REFUSED,
  ClockIdCeilingError,
  hashPin,
  pairPosTablet,
  STAFF_CODE_PAUSED,
  pinLookupHash,
  reopenEmployeeIdPins,
  signInWithStaffCodeAndPin,
  verifyClockPasscode,
  type Actor,
} from '@shareat/auth';
import {
  acknowledgeFaceNotice,
  activateTerminal,
  beginFaceClock,
  createEmployment,
  inMemoryDriver,
  ingestEvents,
  listFaceReviewQueue,
  listQuarantine,
  provisionTerminal,
  discardQuarantined,
  raiseItemOnTillCeiling,
  retryQuarantined,
  PIN_CEILING_NOT_RETRYABLE,
  publishFaceNotice,
  recordOnlineFacePunch,
  seedAttendanceConfig,
  seedCanonicalPositions,
  shiftDayRange,
  toShiftDay,
  type StorageDriver,
  type TerminalIdentityDriver,
} from '@shareat/domain';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

const sql = postgres(url, { max: 5 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});
let seq = 0;
const uid = (p: string) => `${p}-${uniqueStamp()}-${++seq}`;

async function asOrg<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return transaction(async (tx) => {
    await tx.execute(dsql.raw(`set local role ${APP_ROLE}`));
    await tx.execute(dsql`select set_config('app.principal_kind', 'staff', true)`);
    await tx.execute(dsql`select set_config('app.org_id', ${orgId}, true)`);
    return fn(tx);
  });
}
const actor = (orgId: string, personId: string): Actor => ({ personId, orgId });
const idDriver: TerminalIdentityDriver = { async mintCustomToken() { return 'token'; }, async disable() {} };

const DAY = toShiftDay(new Date(Date.now() - 24 * 3_600_000));
const DAY_START = shiftDayRange(DAY).start.getTime();
const at = (hour: number, minute = 0) => DAY_START + (((((hour - 5) % 24) + 24) % 24) * 60 + minute) * 60_000;

const MARIA_PIN = '246810';
const ANA_PIN = '135791';
const WRONG_PIN = '908172';
// A recognisable marker inside a sealed blob: it must never be found in a stored quarantine row.
const EMBEDDING_MARKER = 0.31415926;

async function fixture(hint: string) {
  const code = uid(`t761-${hint}`);
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  const mkStore = async (n: string) => (await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid(n)}, ${`Store ${n}`}) returning id`)[0]!.id;
  const storeId = await mkStore('a');
  const otherStoreId = await mkStore('b');
  const mkPerson = async (name: string, role: 'admin' | 'staff' | 'manager', scope: string) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${scope})`;
    return p!.id;
  };
  const adminId = await mkPerson('Admin', 'admin', storeId);
  await sql`insert into person_store_scope (person_id, store_id) values (${adminId}, ${otherStoreId})`;
  const managerId = await mkPerson('Manager', 'manager', storeId);
  const mariaId = await mkPerson('Maria Santos', 'staff', storeId);
  const anaId = await mkPerson('Ana Cruz', 'staff', storeId);
  const carlaId = await mkPerson('Carla Reyes', 'staff', otherStoreId);
  const setPin = async (personId: string, pin: string, forStore: string) => {
    await sql`insert into person_credentials (person_id, kind, store_id, secret_hash, lookup_hash)
              values (${personId}, 'pin', ${forStore}, ${await hashPin(pin)}, ${pinLookupHash(orgId, pin)})`;
  };
  await asOrg(orgId, (tx) => seedCanonicalPositions(tx, orgId));
  await asOrg(orgId, (tx) => seedAttendanceConfig(tx, { orgId, storeId, effectiveFrom: '2026-01-01' }));
  await asOrg(orgId, (tx) => seedAttendanceConfig(tx, { orgId, storeId: otherStoreId, effectiveFrom: '2026-01-01' }));
  const admin = actor(orgId, adminId);
  const emp = (storeOf: string, personId: string) => asOrg(orgId, (tx) => createEmployment(tx, admin, { storeId: storeOf, personId, employmentStatus: 'regular', startedOn: '2026-01-05' }));
  const empMaria = await emp(storeId, mariaId);
  const empAna = await emp(storeId, anaId);
  const empManager = await emp(storeId, managerId);
  const empCarla = await emp(otherStoreId, carlaId);
  // Carla is staff number 9 at the OTHER store (and nobody holds 9 at the clock's store).
  await sql`update employments set staff_code = 'SE-009' where id = ${empCarla.id}`;
  await setPin(mariaId, MARIA_PIN, storeId);
  await setPin(anaId, ANA_PIN, storeId);
  await setPin(managerId, '112233', storeId);
  await setPin(carlaId, '556677', otherStoreId);
  const num = async (employmentId: string) => String(Number((await sql<{ staff_code: string }[]>`select staff_code from employments where id = ${employmentId}`)[0]!.staff_code.slice(3)));
  const ids = { maria: await num(empMaria.id), ana: await num(empAna.id), manager: await num(empManager.id) };
  const manager = actor(orgId, managerId);
  await asOrg(orgId, (tx) => publishFaceNotice(tx, admin, { body: 'Test notice, version one.' }));
  const mkTerminal = async (label: string) => {
    const { terminal } = await asOrg(orgId, (tx) => provisionTerminal(tx, admin, idDriver, { storeId, label }));
    await asOrg(orgId, (tx) => activateTerminal(tx, { terminalId: terminal.id }));
    return terminal;
  };
  const terminal = await mkTerminal('Counter');
  const pairingId = (await asOrg(orgId, (tx) => pairPosTablet(tx, admin, { storeId, label: 'Counter till' }))).pairingId;
  const consent = (employmentId: string, passcode: string) => asOrg(orgId, (tx) => acknowledgeFaceNotice(tx, manager, { employmentId, passcode }));
  return { orgId, storeId, otherStoreId, admin, manager, terminal, mkTerminal, pairingId, mariaId, anaId, carlaId, empMaria: empMaria.id, empAna: empAna.id, ids, consent };
}
type Fx = Awaited<ReturnType<typeof fixture>>;

const door = (fx: Fx, employeeId: string, passcode: string, terminalId = fx.terminal.id) => verifyClockPasscode(null, { orgId: fx.orgId, storeId: fx.storeId, terminalId, employeeId, passcode });
const err = (p: Promise<unknown>) => p.then(() => null, (e: Error) => e);

/** A face punch as the ONLINE route hands it to the ingestor: no embedding (a punch by ID and PIN alone), unless given. */
const punchEvent = (fx: Fx, over: Record<string, unknown> = {}) => ({
  clientPunchId: uid('cp'),
  occurredAt: at(14),
  deviceId: fx.terminal.id,
  storeId: fx.storeId,
  credentialKind: 'face',
  credentialRef: 'face',
  method: 'face',
  assertedIntent: 'in',
  facePasscode: MARIA_PIN,
  employeeId: fx.ids.maria,
  ...over,
});
const online = (fx: Fx, events: unknown[], storage: StorageDriver = inMemoryDriver()) => asOrg(fx.orgId, (tx) => ingestEvents(tx, events, { storage, faceVia: 'online' }));

const CLEAR_KEYS = ['facePasscode', 'overridePasscode', 'employeeId', 'overrideEmployeeId', 'faceEmbedding', 'faceQuality', 'challengeKind', 'challengeNonce', 'challengeStartedAt', 'challengeCompletedAt'];
/** An OFFLINE punch as the tablet files it: the secrets and the claimed ID sealed, plus the punch's own id, intent and time inside the seal. `omit` drops named keys from the blob (an incomplete blob). */
async function sealDoc(e: Record<string, unknown>, opts: { omit?: string[]; bindOverride?: Record<string, unknown> } = {}): Promise<Record<string, unknown>> {
  const secrets: Record<string, unknown> = {};
  const doc = { ...e };
  for (const k of CLEAR_KEYS) {
    if (doc[k] !== undefined) {
      secrets[k] = doc[k];
      delete doc[k];
    }
  }
  Object.assign(secrets, { sealedClientPunchId: e.clientPunchId, sealedIntent: e.assertedIntent, sealedOccurredAt: e.occurredAt }, opts.bindOverride ?? {});
  for (const k of opts.omit ?? []) delete secrets[k];
  doc.faceCipher = await sealSecrets(SEAL.publicKeySpki, { clientPunchId: String(e.clientPunchId), deviceId: String(e.deviceId), occurredAt: Number(e.occurredAt) }, secrets);
  return doc;
}
const relay = async (fx: Fx, docs: Record<string, unknown>[], storage: StorageDriver = inMemoryDriver()) => asOrg(fx.orgId, (tx) => ingestEvents(tx, docs, { storage, faceVia: 'relay' }));
const punchesOf = (orgId: string) => sql<{ id: string }[]>`select id from attendance_punches where org_id = ${orgId}`;
const facesOf = (orgId: string) => sql<{ verdict: string }[]>`select verdict from attendance_punch_faces where org_id = ${orgId}`;
const quarantineRows = (orgId: string) => sql<{ client_punch_id: string; reason_code: string; reason_detail: string; raw_event: unknown; attempts: number }[]>`select client_punch_id, reason_code, reason_detail, raw_event, attempts from inbox_quarantine where org_id = ${orgId} order by first_seen_at`;
const throttleRow = async (storeId: string, staffCode: string) =>
  (await sql<{ fail_count: number; locked_until: Date | null; stopped_at: Date | null }[]>`select fail_count, locked_until, stopped_at from pin_attempt_throttle where store_id = ${storeId} and staff_code = ${staffCode}`)[0];
/** The short wait after a wrong try, lapsed: tests that make several tries in a row step over it (the wait itself has its own tests). */
const skipWait = async (fx: Fx) => {
  await sql`update pin_attempt_throttle set locked_until = null where store_id = ${fx.storeId} and staff_code like 'PINDAY-%'`;
  // ...and the tablet's and the store's 5-minute / 60-second counters (their miss ROWS stay), so a long run of tries is not stopped by a door-level pause that is not the subject.
  await sql`update pin_attempt_throttle set fail_count = 0, window_started_at = null, locked_until = null where store_id = ${fx.storeId} and (staff_code like 'CLOCK-%' or staff_code is null)`;
};
/** The daily count of one ID as the door reads it: its wrong tries since the last clear or reset. */
const dayCount = async (fx: Fx, n: string) =>
  (await sql<{ n: number }[]>`select count(*)::int as n from sign_in_attempts a join pin_attempt_throttle t on t.store_id = a.store_id and t.staff_code = a.staff_code
     where a.store_id = ${fx.storeId} and a.staff_code = ${`PINDAY-${n}`} and a.kind = 'miss' and a.occurred_at > coalesce(t.reopened_at, '-infinity')`)[0]!.n;
/** Past the daily ceiling without the slow hashes: the misses a real attacker would have made, written as the throttle writes them. */
async function seedMisses(fx: Fx, number: string, n: number) {
  for (let i = 0; i < n; i++) {
    await sql`insert into sign_in_attempts (org_id, store_id, staff_code, kind) values (${fx.orgId}, ${fx.storeId}, ${`PINDAY-${number}`}, 'miss')`;
  }
}

describe('1.1 / 1.8 - who says who: the Employee ID, then the PIN', () => {
  it('a right ID + a right PIN records the punch', async () => {
    const fx = await fixture('ok');
    const r = await online(fx, [punchEvent(fx)]);
    expect(r.ingested).toBe(1);
    expect(await punchesOf(fx.orgId)).toHaveLength(1);
  });

  it('a right PIN with ANOTHER person\'s ID refuses and records nothing', async () => {
    // mutant: when the ID names someone whose PIN is wrong, fall back to finding the person by the PIN alone (the old lookup)
    const fx = await fixture('other-id');
    const r = await online(fx, [punchEvent(fx, { employeeId: fx.ids.ana })]);
    expect(r.ingested).toBe(0);
    expect(Object.keys(r.refused)).toHaveLength(1);
    expect(await punchesOf(fx.orgId)).toHaveLength(0);
    await skipWait(fx);
    expect((await err(door(fx, fx.ids.ana, MARIA_PIN)))?.message).toBe(wrongPinSentence(CLOCK_PASSCODE_REFUSED, 3));
  });

  it('an ID that belongs to another store refuses: the number is resolved AT THIS store', async () => {
    // mutant: the staff number is resolved without the store (the other store's person is reached)
    const fx = await fixture('store');
    const e = await err(door(fx, '9', '556677'));
    expect(e).toBeInstanceOf(AuthenticationError);
    expect(e!.message).toBe(wrongPinSentence(CLOCK_PASSCODE_REFUSED, 4));
  });

  it('every refusal is the ONE sentence, and an unknown ID costs the same slow-hash work as a wrong PIN for a real one', async () => {
    // mutant: the unknown-ID path returns before the dummy hash runs (no slow hash)
    const fx = await fixture('same');
    const run = async (id: string, pin: string) => {
      const before = hashRuns.n;
      const e = await err(door(fx, id, pin));
      return { msg: e?.message, hashes: hashRuns.n - before };
    };
    const wrongPin = await run(fx.ids.maria, WRONG_PIN);
    const unknownId = await run('77', WRONG_PIN);
    const otherStore = await run('9', '556677');
    // the same sentence, and the same tries left, for a real ID, an unknown one and one that belongs to another store
    expect(wrongPin.msg).toBe(wrongPinSentence(CLOCK_PASSCODE_REFUSED, 4));
    expect(unknownId.msg).toBe(wrongPinSentence(CLOCK_PASSCODE_REFUSED, 4));
    expect(otherStore.msg).toBe(wrongPinSentence(CLOCK_PASSCODE_REFUSED, 4));
    expect(wrongPin.hashes).toBe(1);
    expect(unknownId.hashes).toBe(wrongPin.hashes);
    expect(otherStore.hashes).toBe(wrongPin.hashes);
    expect(CLOCK_PASSCODE_REFUSED).toBe('That Employee ID and PIN do not match.');
  });

  it('a person with no PIN, and a malformed ID, are the same sentence', async () => {
    const fx = await fixture('nopin');
    await sql`delete from person_credentials where person_id = ${fx.anaId}`;
    expect((await err(door(fx, fx.ids.ana, ANA_PIN)))?.message).toBe(wrongPinSentence(CLOCK_PASSCODE_REFUSED, 4));
    expect((await err(door(fx, '1234', MARIA_PIN)))?.message, 'a malformed ID is refused before anything is counted').toBe(CLOCK_PASSCODE_REFUSED);
    expect((await err(door(fx, 'ab', MARIA_PIN)))?.message).toBe(CLOCK_PASSCODE_REFUSED);
  });
});

describe('1.3 - the throttle: the tablet and the claimed ID, never the till or the store', () => {
  it('5 wrong PINs stop the ID (and start the CLOCKID key\'s pause), the fifth reads the STOP sentence, and the till\'s own bucket and the store bucket stay untouched', async () => {
    // mutant: the clock charges the till's per-ID bucket (SE-001) or the store bucket instead of its own CLOCKID key
    const fx = await fixture('pause');
    // One miss from each of five tablets: the ID's own keys reach 5 while no single tablet's does.
    for (let i = 0; i < 5; i++) {
      const tablet = await fx.mkTerminal(`Tablet ${i}`);
      await skipWait(fx);
      const m = (await err(door(fx, fx.ids.maria, WRONG_PIN, tablet.id)))?.message;
      expect(m).toBe(i < 4 ? wrongPinSentence(CLOCK_PASSCODE_REFUSED, 4 - i) : CLOCK_ID_PAUSED);
    }
    const paused = await err(door(fx, fx.ids.maria, MARIA_PIN));
    expect(paused).toBeInstanceOf(AuthenticationError);
    expect((paused as AuthenticationError).throttled).toBe(true);
    expect(paused!.message).toBe(CLOCK_ID_PAUSED);
    expect(CLOCK_ID_PAUSED).toBe('Too many wrong tries for that Employee ID. Use your face or badge, or ask a manager.');
    const idRow = await throttleRow(fx.storeId, `CLOCKID-${fx.ids.maria}`);
    expect(idRow?.locked_until).not.toBeNull();
    const tillRows = await sql`select 1 from pin_attempt_throttle where store_id = ${fx.storeId} and staff_code = ${`SE-${fx.ids.maria.padStart(3, '0')}`}`;
    expect(tillRows, 'the till\'s per-ID bucket was never touched').toHaveLength(0);
    const storeBucket = await sql`select 1 from pin_attempt_throttle where store_id = ${fx.storeId} and staff_code is null`;
    expect(storeBucket, 'the store-wide bucket is no longer charged by the clock').toHaveLength(0);
    // another person at the same tablet is not paused
    expect((await door(fx, fx.ids.ana, ANA_PIN)).personId).toBe(fx.anaId);
  });
});

describe('1.4 - the backup: no face, no camera, the punch still stands as "ID and PIN only"', () => {
  it('a punch with no face is recorded no_face and is listed on the manager\'s check list', async () => {
    // mutant: a face event with no embedding is refused or recorded with no verdict row (never listed)
    const fx = await fixture('noface');
    await fx.consent(fx.empMaria, MARIA_PIN);
    const r = await online(fx, [punchEvent(fx)]);
    expect(r.ingested).toBe(1);
    expect((await facesOf(fx.orgId)).map((f) => f.verdict)).toEqual(['no_face']);
    const queue = await asOrg(fx.orgId, (tx) => listFaceReviewQueue(tx, fx.manager, { storeId: fx.storeId }));
    expect(queue.map((q) => q.verdict)).toEqual(['no_face']);
  });
});

describe('1.5 - offline: the claimed ID and the punch\'s own facts ride inside the seal', () => {
  it('a sealed offline punch with a right ID + PIN ingests (flagged: never matched)', async () => {
    const fx = await fixture('sealed-ok');
    const r = await relay(fx, [await sealDoc(punchEvent(fx))]);
    expect(r.ingested).toBe(1);
    expect(await punchesOf(fx.orgId)).toHaveLength(1);
  });

  it('a sealed blob with NO Employee ID is malformed: quarantined, nothing recorded, no bucket of any key charged, no slow hash', async () => {
    // mutant: the blob check hangs on `if (sealed.employeeId !== undefined)` again (a blob with no ID passes the shape check and is judged later)
    const fx = await fixture('blob-noid');
    const before = hashRuns.n;
    const r = await relay(fx, [await sealDoc(punchEvent(fx), { omit: ['employeeId'] })]);
    expect(r.ingested).toBe(0);
    expect(r.byReason.malformed).toBe(1);
    expect(await punchesOf(fx.orgId)).toHaveLength(0);
    expect(await sql`select 1 from pin_attempt_throttle where org_id = ${fx.orgId}`, 'no bucket row of any key').toHaveLength(0);
    expect(await sql`select 1 from sign_in_attempts where org_id = ${fx.orgId}`, 'no miss row of any key').toHaveLength(0);
    expect(hashRuns.n - before, 'the slow hash never ran').toBe(0);
  });

  it.each(['sealedIntent', 'sealedClientPunchId', 'sealedOccurredAt'])('a sealed blob missing %s is malformed', async (field) => {
    // mutant: the check of that bound field is made only when it is present
    const fx = await fixture(`blob-no-${field}`);
    const before = hashRuns.n;
    const r = await relay(fx, [await sealDoc(punchEvent(fx), { omit: [field] })]);
    expect(r.ingested).toBe(0);
    expect(r.byReason.malformed).toBe(1);
    expect(await punchesOf(fx.orgId)).toHaveLength(0);
    expect(await sql`select 1 from sign_in_attempts where org_id = ${fx.orgId}`).toHaveLength(0);
    expect(hashRuns.n - before).toBe(0);
  });

  it('an ONLINE punch with no Employee ID is refused on the online path too', async () => {
    // mutant: the online door falls back to the PIN alone
    const fx = await fixture('online-noid');
    const e = punchEvent(fx);
    delete (e as Record<string, unknown>).employeeId;
    const r = await online(fx, [e]);
    expect(r.ingested).toBe(0);
    expect(Object.keys(r.refused)).toHaveLength(1);
  });

  it('an old sealed blob re-posted under a NEW event id is refused', async () => {
    // mutant: the seal's binding drops the punch id (sealAad without clientPunchId) AND the plaintext id check is removed
    const fx = await fixture('replay-id');
    const original = punchEvent(fx);
    const doc = await sealDoc(original);
    const moved = { ...doc, clientPunchId: uid('cp') };
    const r = await relay(fx, [moved]);
    expect(r.ingested).toBe(0);
    expect(r.byReason.malformed).toBe(1);
    expect(await punchesOf(fx.orgId)).toHaveLength(0);
  });

  it('a genuine blob whose in/out is flipped on the outer document is refused (the seal never bound the intent; the plaintext check does)', async () => {
    // mutant: the check of sealedIntent against the outer assertedIntent is removed
    const fx = await fixture('replay-intent');
    const doc = await sealDoc(punchEvent(fx, { assertedIntent: 'in' }));
    const r = await relay(fx, [{ ...doc, assertedIntent: 'out' }]);
    expect(r.ingested).toBe(0);
    expect(r.byReason.malformed).toBe(1);
  });

  it('a blob that claims a different punch time inside the seal than the document carries is refused', async () => {
    // mutant: the check of sealedOccurredAt against the outer occurredAt is removed
    const fx = await fixture('replay-time');
    const r = await relay(fx, [await sealDoc(punchEvent(fx), { bindOverride: { sealedOccurredAt: at(3) } })]);
    expect(r.ingested).toBe(0);
    expect(r.byReason.malformed).toBe(1);
  });

  it('a clear Employee ID on the document is not believed: the sealed one decides', async () => {
    const fx = await fixture('clear-id');
    const doc = await sealDoc(punchEvent(fx, { employeeId: fx.ids.maria }));
    const r = await relay(fx, [{ ...doc, employeeId: fx.ids.ana }]);
    expect(r.ingested).toBe(1);
    const punch = await sql<{ employment_id: string }[]>`select employment_id from attendance_punches where org_id = ${fx.orgId}`;
    expect(punch[0]!.employment_id).toBe(fx.empMaria);
  });
});

describe('1.6 - a wrong PIN typed offline is kept for the manager, without a secret', () => {
  it('leaves ONE quarantine row that names the ID, the in/out and the time, and holds no PIN, no face data and no blob', async () => {
    // mutant: the redacted copy drops the claimed ID (or keeps the secrets)
    const fx = await fixture('offline-wrong');
    const e = punchEvent(fx, { facePasscode: WRONG_PIN, faceEmbedding: [EMBEDDING_MARKER, 0.2, 0.3], faceQuality: 0.9 });
    const r = await relay(fx, [await sealDoc(e)]);
    expect(r.ingested).toBe(0);
    expect(r.quarantined).toBe(1);
    expect(await punchesOf(fx.orgId)).toHaveLength(0);
    const rows = await quarantineRows(fx.orgId);
    expect(rows).toHaveLength(1);
    const text = JSON.stringify(rows[0]);
    expect(text).not.toContain(WRONG_PIN);
    expect(text).not.toContain(MARIA_PIN);
    expect(text).not.toContain(String(EMBEDDING_MARKER));
    expect(text).not.toContain('faceCipher');
    expect((rows[0]!.raw_event as { claimedEmployeeId?: string }).claimedEmployeeId).toBe(fx.ids.maria);
    expect(rows[0]!.reason_detail).toMatch(new RegExp(`^ID ${fx.ids.maria} tried to clock in at .+; the PIN did not match$`));
    const listed = await asOrg(fx.orgId, (tx) => listQuarantine(tx, fx.manager, { storeId: fx.storeId }));
    expect(listed.open[0]!.sentence).toContain(`ID ${fx.ids.maria} tried to clock in at`);
  });

  it('a paused older per-ID bucket (the clock\'s 5-minute pause) still defers the event; it is not quarantined', async () => {
    const fx = await fixture('offline-pause');
    await sql`insert into pin_attempt_throttle (org_id, store_id, staff_code, locked_until) values (${fx.orgId}, ${fx.storeId}, ${`CLOCKID-${fx.ids.maria}`}, now() + interval '5 minutes')`;
    const r = await relay(fx, [await sealDoc(punchEvent(fx))]);
    expect(r.ingested).toBe(0);
    expect(Object.keys(r.deferred)).toHaveLength(1);
    expect(r.quarantined).toBe(0);
  });
});

describe('1.6b - the daily ceiling for one claimed ID, across BOTH doors', () => {
  it('the miss after the ceiling is NOT verified: no slow hash runs, and even the right PIN is refused', async () => {
    // mutant: the ceiling is not read (the door keeps verifying past 5 misses) or the peek is removed
    const fx = await fixture('ceiling');
    await seedMisses(fx, fx.ids.maria, PIN_DAY_MISS_CEILING - 1);
    const fifth = await err(door(fx, fx.ids.maria, WRONG_PIN));
    expect(fifth, 'the 5th miss is still CHECKED (it ran the hash) and reads the stop sentence').toBeInstanceOf(ClockIdCeilingError);
    expect((fifth as ClockIdCeilingError).checked).toBe(true);
    await skipWait(fx);
    const before = hashRuns.n;
    const e = await err(door(fx, fx.ids.maria, MARIA_PIN));
    expect(e).toBeInstanceOf(ClockIdCeilingError);
    expect(e!.message).toBe(CLOCK_ID_PAUSED);
    expect(hashRuns.n - before, 'no hash ran after the ceiling').toBe(0);
  });

  it('a right PIN after the ceiling goes to quarantine unevaluated; ONE item is raised for the manager per ID per day', async () => {
    // mutant: the ceiling item is keyed per attempt (a pile) or never raised
    const fx = await fixture('ceiling-item');
    await seedMisses(fx, fx.ids.maria, PIN_DAY_MISS_CEILING);
    const r1 = await relay(fx, [await sealDoc(punchEvent(fx))]);
    const r2 = await relay(fx, [await sealDoc(punchEvent(fx, { occurredAt: at(15) }))]);
    expect(r1.ingested + r2.ingested).toBe(0);
    expect(await punchesOf(fx.orgId)).toHaveLength(0);
    const rows = await quarantineRows(fx.orgId);
    const items = rows.filter((x) => x.client_punch_id.startsWith('pinday-'));
    expect(items).toHaveLength(1);
    expect(items[0]!.reason_detail).toContain(`Many wrong PINs for ID ${fx.ids.maria} today`);
    expect(items[0]!.attempts).toBeGreaterThanOrEqual(2);
    expect(rows.filter((x) => !x.client_punch_id.startsWith('pinday-'))).toHaveLength(2);
    const listed = await asOrg(fx.orgId, (tx) => listQuarantine(tx, fx.manager, { storeId: fx.storeId }));
    const item = listed.open.find((x) => x.clientPunchId.startsWith('pinday-'));
    expect(item?.retryable).toBe(false);
    expect(item?.sentence).toContain(`Many wrong PINs for ID ${fx.ids.maria} today`);
    // The online route tells the person in other words and does not make the tablet queue the punch.
    const out = await recordOnlineFacePunch({ terminalId: fx.terminal.id, storeId: fx.storeId, body: { clientPunchId: uid('cp'), occurredAt: at(16), assertedIntent: 'in', facePasscode: MARIA_PIN, employeeId: fx.ids.maria } });
    expect(out).toMatchObject({ ok: false, kind: 'rejected', message: CLOCK_ID_PAUSED });
  });

  it('misses at the till count toward the clock\'s ceiling, and the clock\'s misses count toward the till\'s', async () => {
    // mutant: the till does not charge the PINDAY key (or the clock does not)
    const fx = await fixture('both-doors');
    const tillMiss = (id: string, pin: string) => signInWithStaffCodeAndPin(null, { orgId: fx.orgId, storeId: fx.storeId, pairingId: fx.pairingId, staffCode: id, pin }).catch((e: Error) => e);
    const count = async () => (await sql<{ n: number }[]>`select count(*)::int as n from sign_in_attempts where store_id = ${fx.storeId} and staff_code = ${`PINDAY-${fx.ids.maria}`} and kind = 'miss'`)[0]!.n;
    expect(((await tillMiss(fx.ids.maria, WRONG_PIN)) as Error).message).toBe(wrongPinSentence(BAD_ID_OR_PIN, 4));
    expect(await count()).toBe(1);
    await skipWait(fx);
    await err(door(fx, fx.ids.maria, WRONG_PIN));
    expect(await count(), 'a clock miss and a till miss are the one count').toBe(2);
    // The rest (written as the throttle writes them): the next try at the till is past the ceiling, and is refused with the stopped sentence.
    await seedMisses(fx, fx.ids.maria, PIN_DAY_MISS_CEILING - 2);
    const stopped = (await tillMiss(fx.ids.maria, MARIA_PIN)) as Error;
    expect(stopped).toBeInstanceOf(TillIdCeilingError);
    expect(stopped.message).toBe(TILL_ID_STOPPED);
    // ...and the clock is stopped by the same count.
    expect(await err(door(fx, fx.ids.maria, MARIA_PIN))).toBeInstanceOf(ClockIdCeilingError);
  });

  it('a manager clears it on the person\'s staff page and BOTH doors open again', async () => {
    // mutant: the clear touches only the store bucket (the existing reopen) and leaves the per-ID keys stopped
    const fx = await fixture('clear');
    await seedMisses(fx, fx.ids.maria, PIN_DAY_MISS_CEILING);
    expect(await err(door(fx, fx.ids.maria, MARIA_PIN))).toBeInstanceOf(ClockIdCeilingError);
    const cleared = await asOrg(fx.orgId, (tx) => reopenEmployeeIdPins(tx, fx.manager, { storeId: fx.storeId, staffCode: `SE-${fx.ids.maria.padStart(3, '0')}` }));
    expect(cleared.cleared).toBe(true);
    expect((await door(fx, fx.ids.maria, MARIA_PIN)).personId).toBe(fx.mariaId);
    const till = (await signInWithStaffCodeAndPin(null, { orgId: fx.orgId, storeId: fx.storeId, pairingId: fx.pairingId, staffCode: fx.ids.maria, pin: WRONG_PIN }).catch((e: Error) => e)) as Error;
    expect(till.message, 'the till is checking again, and the next miss says 4 tries left').toBe(wrongPinSentence(BAD_ID_OR_PIN, 4));
    // nothing to clear: nothing written
    const again = await asOrg(fx.orgId, (tx) => reopenEmployeeIdPins(tx, fx.manager, { storeId: fx.storeId, staffCode: `SE-${fx.ids.ana.padStart(3, '0')}` }));
    expect(again.cleared).toBe(false);
  });
});

const till = (fx: Fx, id: string, pin: string) => raiseItemOnTillCeiling(() => signInWithStaffCodeAndPin(null, { orgId: fx.orgId, storeId: fx.storeId, pairingId: fx.pairingId, staffCode: id, pin })).catch((e: Error) => e);
const itemsOf = async (fx: Fx) => (await quarantineRows(fx.orgId)).filter((x) => x.client_punch_id.startsWith('pinday-'));

describe('C2 - the till names the stopped ID, and the manager sees it', () => {
  it('past the daily ceiling the till says the ID is stopped (not the store), and the store bucket has no stop', async () => {
    // mutant: the till returns the store-wide stopped sentence for the ID's own key
    const fx = await fixture('till-sentence');
    await seedMisses(fx, fx.ids.maria, PIN_DAY_MISS_CEILING);
    const e = (await till(fx, fx.ids.maria, MARIA_PIN)) as Error;
    expect(e).toBeInstanceOf(TillIdCeilingError);
    expect(e.message).toBe("Too many wrong PINs for that Employee ID today. A manager can clear it on that person's staff page.");
    expect(e.message).not.toMatch(/stopped at this store/);
    const store = await sql<{ stopped_at: Date | null }[]>`select stopped_at from pin_attempt_throttle where store_id = ${fx.storeId} and staff_code is null`;
    expect(store.every((r) => r.stopped_at === null), 'the store bucket is not stopped').toBe(true);
    expect(((await till(fx, fx.ids.ana, WRONG_PIN)) as Error).message, 'another person is checked as before').toBe(wrongPinSentence(BAD_ID_OR_PIN, 4));
  });

  it('the till raises ONE item per ID per day, and a clock refusal the same day raises the SAME item', async () => {
    // mutant: the till does not raise the item (or keys it on something else than the clock's key)
    const fx = await fixture('till-item');
    await seedMisses(fx, fx.ids.maria, PIN_DAY_MISS_CEILING);
    expect(await itemsOf(fx)).toHaveLength(0);
    await till(fx, fx.ids.maria, MARIA_PIN);
    const first = await itemsOf(fx);
    expect(first).toHaveLength(1);
    expect(first[0]!.reason_detail).toContain(`Many wrong PINs for ID ${fx.ids.maria} today`);
    await till(fx, fx.ids.maria, WRONG_PIN);
    await recordOnlineFacePunch({ terminalId: fx.terminal.id, storeId: fx.storeId, body: { clientPunchId: uid('cp'), occurredAt: at(16), assertedIntent: 'in', facePasscode: MARIA_PIN, employeeId: fx.ids.maria } });
    const after = await itemsOf(fx);
    expect(after, 'one item, shared by both doors').toHaveLength(1);
    expect(after[0]!.client_punch_id).toBe(first[0]!.client_punch_id);
    expect(after[0]!.attempts, 'seen 3 times').toBe(3);
  });

  it("the manager's clear opens both doors again after the till raised the item", async () => {
    const fx = await fixture('till-clear');
    await seedMisses(fx, fx.ids.maria, PIN_DAY_MISS_CEILING);
    expect(await till(fx, fx.ids.maria, MARIA_PIN)).toBeInstanceOf(TillIdCeilingError);
    expect(await err(door(fx, fx.ids.maria, MARIA_PIN))).toBeInstanceOf(ClockIdCeilingError);
    await asOrg(fx.orgId, (tx) => reopenEmployeeIdPins(tx, fx.manager, { storeId: fx.storeId, staffCode: `SE-${fx.ids.maria.padStart(3, '0')}` }));
    expect((await door(fx, fx.ids.maria, MARIA_PIN)).personId).toBe(fx.mariaId);
    expect(await till(fx, fx.ids.maria, WRONG_PIN)).not.toBeInstanceOf(TillIdCeilingError);
  });
});

describe("the manager's note about an ID cannot be fed back as a punch", () => {
  it('Retry refuses it with a plain sentence and Discard only closes it: neither reaches the ingestor', async () => {
    // mutant: retryQuarantined hands the stored note to ingestEvents like any other quarantined event
    const fx = await fixture('item-retry');
    await seedMisses(fx, fx.ids.maria, PIN_DAY_MISS_CEILING);
    await till(fx, fx.ids.maria, MARIA_PIN);
    const before = await quarantineRows(fx.orgId);
    const [item] = await sql<{ id: string }[]>`select id from inbox_quarantine where org_id = ${fx.orgId} and client_punch_id like 'pinday-%'`;
    const retry = await err(asOrg(fx.orgId, (tx) => retryQuarantined(tx, fx.manager, { quarantineId: item!.id, storeId: fx.storeId })));
    expect(retry?.message).toBe(PIN_CEILING_NOT_RETRYABLE);
    expect(await punchesOf(fx.orgId)).toHaveLength(0);
    expect(await quarantineRows(fx.orgId), 'no new row, no change in attempts').toEqual(before);
    await asOrg(fx.orgId, (tx) => discardQuarantined(tx, fx.admin, { quarantineId: item!.id, storeId: fx.storeId, reason: 'Cleared on the staff page.' }));
    expect(await punchesOf(fx.orgId)).toHaveLength(0);
    const resolved = await sql<{ resolution: string }[]>`select resolution from inbox_quarantine where id = ${item!.id}`;
    expect(resolved[0]!.resolution).toBe('discarded');
    expect(await quarantineRows(fx.orgId)).toHaveLength(before.length);
  });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// C3 - the owner's ruling of 20 Dec 2026: five wrong PINs stop the ID, a right PIN clears the count, the person is told the tries left,
// and a 5-second wait follows every wrong try. Both doors (the clock's begin step and the till's sign-in), one rule.
// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
type DoorName = 'clock' | 'till';
const DOORS: DoorName[] = ['clock', 'till'];
const BASE = { clock: CLOCK_PASSCODE_REFUSED, till: BAD_ID_OR_PIN } as const;
const STOP = { clock: CLOCK_ID_PAUSED, till: TILL_ID_STOPPED } as const;
const OLD_PAUSE = { clock: CLOCK_PASSCODE_PAUSED, till: STAFF_CODE_PAUSED } as const;
const otherDoor = (d: DoorName): DoorName => (d === 'clock' ? 'till' : 'clock');
/** One try at a door as a person makes it. The clock's goes through "who is this" (which raises the manager's item at the ceiling); the till's through the wrapper that does the same. */
async function attempt(fx: Fx, d: DoorName, id: string, pin: string): Promise<{ ok: boolean; message: string; error: Error | null }> {
  if (d === 'clock') {
    const e = await err(beginFaceClock({ terminalId: fx.terminal.id, storeId: fx.storeId, employeeId: id, passcode: pin }));
    return { ok: e === null, message: e?.message ?? '', error: e };
  }
  const r = await till(fx, id, pin);
  return r instanceof Error ? { ok: false, message: r.message, error: r } : { ok: true, message: '', error: null };
}
const missAt = async (fx: Fx, d: DoorName, id: string, pin = WRONG_PIN) => {
  await skipWait(fx);
  return attempt(fx, d, id, pin);
};

describe.each(DOORS)('C3 - the %s door', (d) => {
  it('4 misses then the right PIN is accepted and the count is back to 0; the next miss says 4 tries left', async () => {
    // mutant (e): a correct PIN does not clear the count
    const fx = await fixture(`c3-clear-${d}`);
    for (let i = 0; i < 4; i++) expect((await missAt(fx, d, fx.ids.maria)).message).toBe(wrongPinSentence(BASE[d], 4 - i));
    expect(await dayCount(fx, fx.ids.maria)).toBe(4);
    await skipWait(fx);
    expect((await attempt(fx, d, fx.ids.maria, MARIA_PIN)).ok).toBe(true);
    expect(await dayCount(fx, fx.ids.maria), 'back to zero').toBe(0);
    expect((await missAt(fx, d, fx.ids.maria)).message).toBe('' + wrongPinSentence(BASE[d], 4));
  });

  it('5 misses stop the ID at BOTH doors: the 5th reads the STOP sentence (not the pause), the right PIN is refused, and ONE item is raised', async () => {
    // mutants (d): the ceiling is back to 20. (g) is covered by the shared-count test below.
    const fx = await fixture(`c3-stop-${d}`);
    for (let i = 0; i < 4; i++) expect((await missAt(fx, d, fx.ids.maria)).message).toBe(wrongPinSentence(BASE[d], 4 - i));
    const fifth = await missAt(fx, d, fx.ids.maria);
    expect(fifth.message, 'the stop sentence wins over the 5-minute pause the older per-ID key starts at the same count').toBe(STOP[d]);
    expect(fifth.message).not.toBe(OLD_PAUSE[d]);
    expect(fifth.message).not.toMatch(/0 tries/);
    // the older bucket really did trip at the same count: the trap this guards against is real
    const older = await throttleRow(fx.storeId, d === 'clock' ? `CLOCKID-${fx.ids.maria}` : `SE-${fx.ids.maria.padStart(3, '0')}`);
    expect(older?.locked_until, 'the older per-ID bucket is paused too').not.toBeNull();
    for (const door2 of DOORS) {
      await skipWait(fx);
      const r = await attempt(fx, door2, fx.ids.maria, MARIA_PIN);
      expect(r.ok, `the right PIN is refused at the ${door2}`).toBe(false);
      expect(r.message).toBe(STOP[door2]);
    }
    expect(await itemsOf(fx), 'one item per ID per day, shared by both doors').toHaveLength(1);
  });

  it("the manager's Clear opens both doors, and the next miss says 4 tries left", async () => {
    const fx = await fixture(`c3-reopen-${d}`);
    for (let i = 0; i < 5; i++) await missAt(fx, d, fx.ids.maria);
    const cleared = await asOrg(fx.orgId, (tx) => reopenEmployeeIdPins(tx, fx.manager, { storeId: fx.storeId, staffCode: `SE-${fx.ids.maria.padStart(3, '0')}` }));
    expect(cleared.cleared).toBe(true);
    expect((await missAt(fx, d, fx.ids.maria)).message).toBe(wrongPinSentence(BASE[d], 4));
    expect((await missAt(fx, otherDoor(d), fx.ids.maria)).message, 'the other door counts the same four').toBe(wrongPinSentence(BASE[otherDoor(d)], 3));
    await skipWait(fx);
    expect((await attempt(fx, d, fx.ids.maria, MARIA_PIN)).ok).toBe(true);
  });

  it('a try within 5 seconds of a miss is refused WITHOUT being checked: no hash, no charge, no miss row, the count does not move; after the wait it is checked', async () => {
    // mutant (f): the 5-second refusal is removed (the wait is never started)
    const fx = await fixture(`c3-wait-${d}`);
    expect((await attempt(fx, d, fx.ids.maria, WRONG_PIN)).message).toBe(wrongPinSentence(BASE[d], 4));
    const waitLeft = (await sql<{ s: number }[]>`select extract(epoch from locked_until - now())::float as s from pin_attempt_throttle where store_id = ${fx.storeId} and staff_code = ${`PINDAY-${fx.ids.maria}`}`)[0]!.s;
    expect(waitLeft, 'about five seconds').toBeGreaterThan(3);
    expect(waitLeft).toBeLessThanOrEqual(5);
    const rowsBefore = await sql<{ n: number }[]>`select count(*)::int as n from sign_in_attempts where store_id = ${fx.storeId}`;
    const hashesBefore = hashRuns.n;
    for (const door2 of DOORS) {
      const r = await attempt(fx, door2, fx.ids.maria, MARIA_PIN);
      expect(r.ok).toBe(false);
      expect(r.message).toBe(PIN_MISS_WAIT_SENTENCE);
      expect(r.message).toBe('Wait 5 seconds, then try again.');
    }
    expect(hashRuns.n, 'no slow hash ran').toBe(hashesBefore);
    expect((await sql<{ n: number }[]>`select count(*)::int as n from sign_in_attempts where store_id = ${fx.storeId}`)[0]!.n, 'no miss row of any key was written').toBe(rowsBefore[0]!.n);
    expect(await dayCount(fx, fx.ids.maria)).toBe(1);
    // five seconds later (the clock moved on): it is checked, and a right PIN is accepted
    await skipWait(fx);
    expect((await attempt(fx, d, fx.ids.maria, MARIA_PIN)).ok).toBe(true);
  });

  it('an unknown ID gets the same sentence and the same tries left as a real one, and the same wait', async () => {
    const fx = await fixture(`c3-unknown-${d}`);
    const run = async (id: string) => {
      const out: string[] = [];
      for (let i = 0; i < 5; i++) out.push((await missAt(fx, d, id)).message);
      return out;
    };
    const real = await run(fx.ids.ana);
    const unknown = await run('77');
    expect(unknown).toEqual(real);
    expect(real).toEqual([4, 3, 2, 1].map((n) => wrongPinSentence(BASE[d], n)).concat(STOP[d]));
    const fresh = await fixture(`c3-unknown-wait-${d}`);
    await attempt(fresh, d, '77', WRONG_PIN);
    expect((await attempt(fresh, d, '77', WRONG_PIN)).message, 'an unknown ID waits too').toBe(PIN_MISS_WAIT_SENTENCE);
  });

  it("another person's right PIN never clears someone else's count", async () => {
    const fx = await fixture(`c3-other-${d}`);
    await missAt(fx, d, fx.ids.maria);
    await missAt(fx, d, fx.ids.maria);
    await skipWait(fx);
    expect((await attempt(fx, d, fx.ids.ana, ANA_PIN)).ok, 'Ana signs in with her own PIN').toBe(true);
    expect(await dayCount(fx, fx.ids.maria), "Maria's count is untouched").toBe(2);
    expect((await missAt(fx, d, fx.ids.maria)).message).toBe(wrongPinSentence(BASE[d], 2));
    // Ana's right PIN under MARIA's ID is a miss, not a reset
    expect((await missAt(fx, d, fx.ids.maria, ANA_PIN)).message).toBe(wrongPinSentence(BASE[d], 1));
  });

  it("R1: 4 misses, a success, 4 more misses: not stopped, and the door's own count is not reset by anybody's success", async () => {
    const fx = await fixture(`c3-r1-${d}`);
    for (let i = 0; i < 4; i++) await missAt(fx, d, fx.ids.maria);
    await skipWait(fx);
    expect((await attempt(fx, d, fx.ids.maria, MARIA_PIN)).ok).toBe(true);
    // let the 5-minute window of the older per-ID and door keys decay as it would, WITHOUT touching their miss rows
    await sql`update pin_attempt_throttle set fail_count = 0, window_started_at = null, locked_until = null where store_id = ${fx.storeId}`;
    for (let i = 0; i < 4; i++) {
      const r = await missAt(fx, d, fx.ids.maria);
      expect(r.message, 'not stopped: the count started again after the success').toBe(wrongPinSentence(BASE[d], 4 - i));
    }
    if (d === 'clock') {
      const tablet = `CLOCK-${fx.terminal.id}`.toUpperCase();
      expect((await sql<{ n: number }[]>`select count(*)::int as n from sign_in_attempts where store_id = ${fx.storeId} and staff_code = ${tablet} and kind = 'miss'`)[0]!.n, "the tablet's own daily count reads 8").toBe(8);
      expect((await sql<{ r: Date | null }[]>`select reopened_at as r from pin_attempt_throttle where store_id = ${fx.storeId} and staff_code = ${tablet}`)[0]!.r, 'the tablet bucket was never reset').toBeNull();
    } else {
      expect((await sql<{ n: number }[]>`select count(*)::int as n from sign_in_attempts where store_id = ${fx.storeId} and staff_code is null and kind = 'miss'`)[0]!.n, "the till's store bucket count reads 8").toBe(8);
      expect((await sql<{ r: Date | null }[]>`select reopened_at as r from pin_attempt_throttle where store_id = ${fx.storeId} and staff_code is null`)[0]!.r, 'the store bucket was never reset').toBeNull();
    }
  });
});

describe('C3 - one count for both doors, read from the daily key only', () => {
  it('misses at both doors share the count: 3 at the clock and 1 at the till leave 1 try', async () => {
    // mutant (g): "tries left" is read from the wrong key (the clock's own CLOCKID key, or the till's)
    const fx = await fixture('c3-shared');
    for (let i = 0; i < 3; i++) await missAt(fx, 'clock', fx.ids.maria);
    expect((await missAt(fx, 'till', fx.ids.maria)).message).toBe(wrongPinSentence(BAD_ID_OR_PIN, 1));
    expect((await missAt(fx, 'clock', fx.ids.maria)).message).toBe(CLOCK_ID_PAUSED);
    expect(await itemsOf(fx)).toHaveLength(1);
  });

  it('the wait is written with greatest(): a running longer pause is never shortened and a stop is never overwritten', async () => {
    const fx = await fixture('c3-greatest');
    await missAt(fx, 'clock', fx.ids.maria);
    const key = `PINDAY-${fx.ids.maria}`;
    await sql`update pin_attempt_throttle set locked_until = now() + interval '5 minutes' where store_id = ${fx.storeId} and staff_code = ${key}`;
    const bucket = { store: fx.storeId, staffCode: key };
    const first = await asOrg(fx.orgId, (tx) => pinAttemptsRepo.recordWrongPinForId(tx, fx.orgId, bucket, { ceiling: PIN_DAY_MISS_CEILING, stopAutoReopenMinutes: 1440 }));
    expect(first.stopped).toBe(false);
    const left = (await sql<{ s: number }[]>`select extract(epoch from locked_until - now())::float as s from pin_attempt_throttle where store_id = ${fx.storeId} and staff_code = ${key}`)[0]!.s;
    expect(left, 'the 5-minute pause was not shortened to 5 seconds').toBeGreaterThan(200);
    // a stop: forced by asking with a ceiling of 1; the stop time is written once and never moved
    await asOrg(fx.orgId, (tx) => pinAttemptsRepo.recordWrongPinForId(tx, fx.orgId, bucket, { ceiling: 1, stopAutoReopenMinutes: 1440 }));
    const stoppedAt = (await throttleRow(fx.storeId, key))!.stopped_at;
    expect(stoppedAt).not.toBeNull();
    await sql`select pg_sleep(0.05)`;
    await asOrg(fx.orgId, (tx) => pinAttemptsRepo.recordWrongPinForId(tx, fx.orgId, bucket, { ceiling: 1, stopAutoReopenMinutes: 1440 }));
    expect((await throttleRow(fx.storeId, key))!.stopped_at, 'a stop is not overwritten').toEqual(stoppedAt);
  });
});

describe('C3 - offline: the wait is a throttle, wrong PINs still count', () => {
  it.each([['a real ID', 'maria'], ['an unknown ID', 'unknown']])('R2(d): two queued punches for %s within 5 seconds: the second is DEFERRED (not quarantined, not lost) and is checked after the wait', async (_n, who) => {
    const fx = await fixture(`c3-relay-wait-${who}`);
    const id = who === 'maria' ? fx.ids.maria : '77';
    const first = punchEvent(fx, { employeeId: id, facePasscode: WRONG_PIN, occurredAt: at(14) });
    const second = punchEvent(fx, { employeeId: id, facePasscode: who === 'maria' ? MARIA_PIN : WRONG_PIN, occurredAt: at(15) });
    const r = await relay(fx, [await sealDoc(first), await sealDoc(second)]);
    expect(r.quarantined, 'the first (a wrong PIN) is quarantined as before').toBe(1);
    expect(Object.keys(r.deferred), 'the second waits').toEqual([second.clientPunchId]);
    expect(await punchesOf(fx.orgId)).toHaveLength(0);
    expect(await dayCount(fx, id), 'the deferred event was not counted').toBe(1);
    await skipWait(fx);
    const r2 = await relay(fx, [await sealDoc(second)]);
    if (who === 'maria') expect(r2.ingested).toBe(1);
    else expect(r2.quarantined, 'checked now, and wrong').toBe(1);
    expect(await dayCount(fx, id) === (who === 'maria' ? 0 : 2)).toBe(true);
  });

  it('a wrong PIN typed offline counts toward the five; the fifth stops the ID and raises the manager\'s item', async () => {
    const fx = await fixture('c3-relay-five');
    for (let i = 0; i < 5; i++) {
      await skipWait(fx);
      await relay(fx, [await sealDoc(punchEvent(fx, { facePasscode: WRONG_PIN, occurredAt: at(10 + i) }))]);
    }
    expect(await dayCount(fx, fx.ids.maria)).toBe(5);
    await skipWait(fx);
    expect(await err(door(fx, fx.ids.maria, MARIA_PIN))).toBeInstanceOf(ClockIdCeilingError);
    expect(await itemsOf(fx)).toHaveLength(1);
  });

  it('online, the wait is answered at once (not queued) and carries the numbers as data', async () => {
    const fx = await fixture('c3-online-data');
    const body = (over: Record<string, unknown> = {}) => ({ clientPunchId: uid('cp'), occurredAt: at(16), assertedIntent: 'in', facePasscode: WRONG_PIN, employeeId: fx.ids.maria, ...over });
    const wrong = await recordOnlineFacePunch({ terminalId: fx.terminal.id, storeId: fx.storeId, body: body() });
    expect(wrong).toMatchObject({ ok: false, kind: 'wrong_passcode', message: wrongPinSentence(CLOCK_PASSCODE_REFUSED, 4), triesLeft: 4, waitSeconds: 5 });
    const waiting = await recordOnlineFacePunch({ terminalId: fx.terminal.id, storeId: fx.storeId, body: body({ facePasscode: MARIA_PIN }) });
    expect(waiting).toMatchObject({ ok: false, kind: 'rejected', message: PIN_MISS_WAIT_SENTENCE, waitSeconds: 5 });
  });
});

describe('begin ("who is this") takes the ID too', () => {
  it('a right ID + PIN answers with the greeting; the right PIN under the wrong ID is the one sentence', async () => {
    const fx = await fixture('begin');
    const ok = await beginFaceClock({ terminalId: fx.terminal.id, storeId: fx.storeId, employeeId: fx.ids.maria, passcode: MARIA_PIN });
    expect(ok.firstName).toBe('Maria');
    const bad = await err(beginFaceClock({ terminalId: fx.terminal.id, storeId: fx.storeId, employeeId: fx.ids.ana, passcode: MARIA_PIN }));
    expect(bad?.message).toBe(wrongPinSentence(CLOCK_PASSCODE_REFUSED, 4));
  });
});

