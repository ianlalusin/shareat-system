import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { afterAll, describe, expect, it, vi } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';
import { generateSealKeyPair, sealSecrets } from '@shareat/core/face-seal';
import { PIN_DAY_MISS_CEILING } from '@shareat/core/pin-rules';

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

import { APP_ROLE, closeDb, transaction, type Tx } from '@shareat/db';
import {
  AuthenticationError,
  BAD_ID_OR_PIN,
  TILL_ID_STOPPED,
  TillIdCeilingError,
  CLOCK_ID_PAUSED,
  CLOCK_PASSCODE_REFUSED,
  ClockIdCeilingError,
  hashPin,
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
  const consent = (employmentId: string, passcode: string) => asOrg(orgId, (tx) => acknowledgeFaceNotice(tx, manager, { employmentId, passcode }));
  return { orgId, storeId, otherStoreId, admin, manager, terminal, mkTerminal, mariaId, anaId, carlaId, empMaria: empMaria.id, empAna: empAna.id, ids, consent };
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
/** Past the daily ceiling without 20 slow hashes: the misses a real attacker would have made, written as the throttle writes them. */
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
    expect((await err(door(fx, fx.ids.ana, MARIA_PIN)))?.message).toBe(CLOCK_PASSCODE_REFUSED);
  });

  it('an ID that belongs to another store refuses: the number is resolved AT THIS store', async () => {
    // mutant: the staff number is resolved without the store (the other store's person is reached)
    const fx = await fixture('store');
    const e = await err(door(fx, '9', '556677'));
    expect(e).toBeInstanceOf(AuthenticationError);
    expect(e!.message).toBe(CLOCK_PASSCODE_REFUSED);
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
    expect(wrongPin.msg).toBe(CLOCK_PASSCODE_REFUSED);
    expect(unknownId.msg).toBe(CLOCK_PASSCODE_REFUSED);
    expect(otherStore.msg).toBe(CLOCK_PASSCODE_REFUSED);
    expect(wrongPin.hashes).toBe(1);
    expect(unknownId.hashes).toBe(wrongPin.hashes);
    expect(otherStore.hashes).toBe(wrongPin.hashes);
    expect(CLOCK_PASSCODE_REFUSED).toBe('That Employee ID and PIN do not match.');
  });

  it('a person with no PIN, and a malformed ID, are the same sentence', async () => {
    const fx = await fixture('nopin');
    await sql`delete from person_credentials where person_id = ${fx.anaId}`;
    expect((await err(door(fx, fx.ids.ana, ANA_PIN)))?.message).toBe(CLOCK_PASSCODE_REFUSED);
    expect((await err(door(fx, '1234', MARIA_PIN)))?.message).toBe(CLOCK_PASSCODE_REFUSED);
    expect((await err(door(fx, 'ab', MARIA_PIN)))?.message).toBe(CLOCK_PASSCODE_REFUSED);
  });
});

describe('1.3 - the throttle: the tablet and the claimed ID, never the till or the store', () => {
  it('5 wrong PINs pause the CLOCKID key (even for the right PIN), and leave the till\'s own bucket and the store bucket untouched', async () => {
    // mutant: the clock charges the till's per-ID bucket (SE-001) or the store bucket instead of its own CLOCKID key
    const fx = await fixture('pause');
    // One miss from each of five tablets: the ID's own bucket reaches 5 while no single tablet's does.
    for (let i = 0; i < 5; i++) {
      const tablet = await fx.mkTerminal(`Tablet ${i}`);
      expect((await err(door(fx, fx.ids.maria, WRONG_PIN, tablet.id)))?.message).toBe(CLOCK_PASSCODE_REFUSED);
    }
    const paused = await err(door(fx, fx.ids.maria, MARIA_PIN));
    expect(paused).toBeInstanceOf(AuthenticationError);
    expect((paused as AuthenticationError).throttled).toBe(true);
    expect(paused!.message).toBe(CLOCK_ID_PAUSED);
    expect(CLOCK_ID_PAUSED).toBe('Too many wrong tries for that Employee ID. Use your face or badge, or ask a manager.');
    const idRow = await throttleRow(fx.storeId, `CLOCKID-${fx.ids.maria}`);
    expect(idRow?.locked_until).not.toBeNull();
    const till = await sql`select 1 from pin_attempt_throttle where store_id = ${fx.storeId} and staff_code = ${`SE-${fx.ids.maria.padStart(3, '0')}`}`;
    expect(till, 'the till\'s per-ID bucket was never touched').toHaveLength(0);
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

  it('charges the CLOCKID bucket like an online miss; a paused bucket defers the event (it is not quarantined)', async () => {
    const fx = await fixture('offline-pause');
    for (let i = 0; i < 5; i++) await err(door(fx, fx.ids.maria, WRONG_PIN, (await fx.mkTerminal(`T${i}`)).id));
    const r = await relay(fx, [await sealDoc(punchEvent(fx))]);
    expect(r.ingested).toBe(0);
    expect(Object.keys(r.deferred)).toHaveLength(1);
    expect(r.quarantined).toBe(0);
  });
});

describe('1.6b - the daily ceiling for one claimed ID, across BOTH doors', () => {
  it('the 21st miss of the day is NOT verified: no slow hash runs, and even the right PIN is refused', async () => {
    // mutant: the ceiling is not read (the door keeps verifying past 20 misses) or the peek is removed
    const fx = await fixture('ceiling');
    await seedMisses(fx, fx.ids.maria, PIN_DAY_MISS_CEILING - 1);
    expect((await err(door(fx, fx.ids.maria, WRONG_PIN)))?.message, 'the 20th miss is still checked').toBe(CLOCK_PASSCODE_REFUSED);
    // Let the short pause lapse so only the daily ceiling is in the way.
    await sql`update pin_attempt_throttle set locked_until = null, fail_count = 0 where store_id = ${fx.storeId} and staff_code = ${`CLOCKID-${fx.ids.maria}`}`;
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
    const tillMiss = (id: string, pin: string) => signInWithStaffCodeAndPin(null, { orgId: fx.orgId, storeId: fx.storeId, pairingId: '00000000-0000-4000-8000-000000000001', staffCode: id, pin }).catch((e: Error) => e);
    const count = async () => (await sql<{ n: number }[]>`select count(*)::int as n from sign_in_attempts where store_id = ${fx.storeId} and staff_code = ${`PINDAY-${fx.ids.maria}`} and kind = 'miss'`)[0]!.n;
    expect(((await tillMiss(fx.ids.maria, WRONG_PIN)) as Error).message).toBe(BAD_ID_OR_PIN);
    expect(await count()).toBe(1);
    await err(door(fx, fx.ids.maria, WRONG_PIN));
    expect(await count(), 'a clock miss and a till miss are the one count').toBe(2);
    // 18 more (written as the throttle writes them): the next miss at the till is the 21st, and is refused with the stopped sentence.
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
    const till = (await signInWithStaffCodeAndPin(null, { orgId: fx.orgId, storeId: fx.storeId, pairingId: '00000000-0000-4000-8000-000000000001', staffCode: fx.ids.maria, pin: WRONG_PIN }).catch((e: Error) => e)) as Error;
    expect(till.message, 'the till is checking again (a wrong PIN is a wrong PIN, not the stopped sentence)').toBe(BAD_ID_OR_PIN);
    // nothing to clear: nothing written
    const again = await asOrg(fx.orgId, (tx) => reopenEmployeeIdPins(tx, fx.manager, { storeId: fx.storeId, staffCode: `SE-${fx.ids.ana.padStart(3, '0')}` }));
    expect(again.cleared).toBe(false);
  });
});

const PAIRING = '00000000-0000-4000-8000-000000000001';
const till = (fx: Fx, id: string, pin: string) => raiseItemOnTillCeiling(() => signInWithStaffCodeAndPin(null, { orgId: fx.orgId, storeId: fx.storeId, pairingId: PAIRING, staffCode: id, pin })).catch((e: Error) => e);
const itemsOf = async (fx: Fx) => (await quarantineRows(fx.orgId)).filter((x) => x.client_punch_id.startsWith('pinday-'));

describe('C2 - the till names the stopped ID, and the manager sees it', () => {
  it('past the daily ceiling the till says the ID is stopped (not the store), and the store bucket has no stop', async () => {
    // mutant: the till returns the store-wide stopped sentence for the ID's own key
    const fx = await fixture('till-sentence');
    await seedMisses(fx, fx.ids.maria, PIN_DAY_MISS_CEILING);
    const e = await till(fx, fx.ids.maria, MARIA_PIN);
    expect(e).toBeInstanceOf(TillIdCeilingError);
    expect(e.message).toBe("Too many wrong PINs for that Employee ID today. A manager can clear it on that person's staff page.");
    expect(e.message).not.toMatch(/stopped at this store/);
    const store = await sql<{ stopped_at: Date | null }[]>`select stopped_at from pin_attempt_throttle where store_id = ${fx.storeId} and staff_code is null`;
    expect(store.every((r) => r.stopped_at === null), 'the store bucket is not stopped').toBe(true);
    expect(((await till(fx, fx.ids.ana, WRONG_PIN)) as Error).message, 'another person is checked as before').toBe(BAD_ID_OR_PIN);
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

describe('begin ("who is this") takes the ID too', () => {
  it('a right ID + PIN answers with the greeting; the right PIN under the wrong ID is the one sentence', async () => {
    const fx = await fixture('begin');
    const ok = await beginFaceClock({ terminalId: fx.terminal.id, storeId: fx.storeId, employeeId: fx.ids.maria, passcode: MARIA_PIN });
    expect(ok.firstName).toBe('Maria');
    const bad = await err(beginFaceClock({ terminalId: fx.terminal.id, storeId: fx.storeId, employeeId: fx.ids.ana, passcode: MARIA_PIN }));
    expect(bad?.message).toBe(CLOCK_PASSCODE_REFUSED);
  });
});

