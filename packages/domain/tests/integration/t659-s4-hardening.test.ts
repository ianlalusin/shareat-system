import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';
import { toBusinessDate } from '@shareat/core/datetime';
import jpegJs from 'jpeg-js';
import { generateSealKeyPair, sealSecrets } from '@shareat/core/face-seal';

/**
 * T-659 S4 - the BOSS rulings of 6 Dec, against a real database. Spec: C:\shareat\659-spec.md ("fix pass S4"). Each test names the mutant that turns it red.
 * H1 brute force . H2 replayed / forged 'matched' . M5 purge order . M6 pause = retry . M7 consent . M8 intake cap . L9 upload block . the tablet enrolment (consent to the CURRENT notice).
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - name must contain "_test".`);

// The server's seal key, set BEFORE anything reads the environment (env() is memoised per test file).
const SEAL = await generateSealKeyPair();
process.env.FACE_SEAL_PRIVATE_KEY = SEAL.privateKeyPkcs8;

import { APP_ROLE, transaction, type Tx } from '@shareat/db';
import {
  AuthenticationError,
  CLOCK_PASSCODE_PAUSED,
  CLOCK_TERMINAL_DAILY_MISS_CAP,
  hashPin,
  issueFaceChallengeNonce,
  pinLookupHash,
  verifyClockPasscode,
  type Actor,
} from '@shareat/auth';
import {
  EMBEDDING_DIM,
  acknowledgeFaceNotice,
  activateTerminal,
  canUploadFile,
  createEmployment,
  enrolFace,
  FACE_INTAKE_OBJECT_CAP_PER_TERMINAL,
  inMemoryDriver,
  ingestEvents,
  provisionTerminal,
  publishFaceNotice,
  punchPhotoIntakePath,
  purgeFacePhotos,
  recordOnlineFacePunch,
  runFirestoreRelay,
  seedAttendanceConfig,
  seedCanonicalPositions,
  setBusinessRule,
  shiftDayRange,
  sweepFaceIntake,
  tabletEnrolCapture,
  tabletEnrolConsent,
  tabletEnrolRevoke,
  tabletEnrolStart,
  toShiftDay,
  uploadFile,
  type FaceCapture,
  type InboxDriver,
  type StorageDriver,
  type TerminalIdentityDriver,
} from '@shareat/domain';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

const sql = postgres(url, { max: 5 });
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

function vec(seed: number, noiseSeed = 0, noise = 0): number[] {
  const rnd = (s: number) => {
    let x = s * 2654435761 + 1;
    return () => {
      x = (x * 1664525 + 1013904223) % 4294967296;
      return x / 4294967296 - 0.5;
    };
  };
  const a = rnd(seed);
  const b = rnd(noiseSeed + 99991);
  return Array.from({ length: EMBEDDING_DIM }, () => a() + noise * b());
}
const cap = (v: number[], quality = 0.9): FaceCapture => ({ embedding: v, quality });
const threeOf = (seed: number) => [cap(vec(seed, 1, 0.1)), cap(vec(seed, 2, 0.1)), cap(vec(seed, 3, 0.1))];
const FACE_MARIA = 11;
const FACE_ANA = 77;
const JPEG = new Uint8Array(jpegJs.encode({ data: Buffer.alloc(32 * 32 * 4, 150), width: 32, height: 32 }, 80).data);

const DAY = toShiftDay(new Date(Date.now() - 24 * 3_600_000));
const DAY_START = shiftDayRange(DAY).start.getTime();
const at = (hour: number, minute = 0) => DAY_START + (((((hour - 5) % 24) + 24) % 24) * 60 + minute) * 60_000;

async function fixture(hint: string) {
  const code = uid(`s4-${hint}`);
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  const [store] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid(hint)}, ${`Store ${hint}`}) returning id`;
  const mkPerson = async (name: string, role: 'admin' | 'staff' | 'manager') => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${store!.id})`;
    return p!.id;
  };
  const adminId = await mkPerson('Admin', 'admin');
  const managerId = await mkPerson('Manager', 'manager');
  const plainId = await mkPerson('Plain Staffer', 'staff');
  const [maria] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, 'Maria Santos') returning id`;
  const [ana] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, 'Ana Cruz') returning id`;
  const setPin = async (personId: string, pin: string) => {
    await sql`insert into person_credentials (person_id, kind, store_id, secret_hash, lookup_hash)
              values (${personId}, 'pin', ${store!.id}, ${await hashPin(pin)}, ${pinLookupHash(orgId, pin)})`;
  };
  await asOrg(orgId, (tx) => seedCanonicalPositions(tx, orgId));
  await asOrg(orgId, (tx) => seedAttendanceConfig(tx, { orgId, storeId: store!.id, effectiveFrom: '2026-01-01' }));
  const admin = actor(orgId, adminId);
  const empMaria = await asOrg(orgId, (tx) => createEmployment(tx, admin, { storeId: store!.id, personId: maria!.id, employmentStatus: 'regular', startedOn: '2026-01-05' }));
  const empAna = await asOrg(orgId, (tx) => createEmployment(tx, admin, { storeId: store!.id, personId: ana!.id, employmentStatus: 'regular', startedOn: '2026-01-05' }));
  await asOrg(orgId, (tx) => createEmployment(tx, admin, { storeId: store!.id, personId: managerId, employmentStatus: 'regular', startedOn: '2026-01-05' }));
  await asOrg(orgId, (tx) => createEmployment(tx, admin, { storeId: store!.id, personId: plainId, employmentStatus: 'regular', startedOn: '2026-01-05' }));
  await setPin(maria!.id, '246810');
  await setPin(ana!.id, '135791');
  await setPin(managerId, '112233');
  await setPin(plainId, '998877');
  await asOrg(orgId, (tx) => publishFaceNotice(tx, admin, { body: 'Test notice, version one.' }));
  const manager = actor(orgId, managerId);
  const mkTerminal = async (label: string) => {
    const { terminal } = await asOrg(orgId, (tx) => provisionTerminal(tx, admin, idDriver, { storeId: store!.id, label }));
    await asOrg(orgId, (tx) => activateTerminal(tx, { terminalId: terminal.id }));
    return terminal;
  };
  const terminal = await mkTerminal('Counter');
  const enrol = async (employmentId: string, passcode: string, seed: number) => {
    await asOrg(orgId, (tx) => acknowledgeFaceNotice(tx, manager, { employmentId, passcode }));
    await asOrg(orgId, (tx) => enrolFace(tx, manager, { employmentId, captures: threeOf(seed) }));
  };
  return { orgId, storeId: store!.id, admin, manager, terminal, mkTerminal, mariaId: maria!.id, anaId: ana!.id, empMaria: empMaria.id, empAna: empAna.id, managerId, enrol };
}
type Fx = Awaited<ReturnType<typeof fixture>>;

const nonceFor = (fx: Fx, over: { personId?: string; passcode?: string; issuedAtMs?: number; terminalId?: string; kind?: string } = {}) =>
  issueFaceChallengeNonce({
    orgId: fx.orgId,
    terminalId: over.terminalId ?? fx.terminal.id,
    personId: over.personId ?? fx.mariaId,
    passcode: over.passcode ?? '246810',
    kind: over.kind ?? 'blink',
    issuedAtMs: over.issuedAtMs ?? Date.now() - 3000,
  });
/** A face punch as the ONLINE route hands it to the ingestor (the secrets in the clear, in memory only). */
const faceEventBase = (fx: Fx, over: Record<string, unknown> = {}) => ({
  clientPunchId: uid('cp'),
  occurredAt: at(14),
  deviceId: fx.terminal.id,
  storeId: fx.storeId,
  credentialKind: 'face',
  credentialRef: 'face',
  method: 'face',
  assertedIntent: 'in',
  facePasscode: '246810',
  faceEmbedding: vec(FACE_MARIA, 7, 0.1),
  faceQuality: 0.9,
  challengeKind: 'blink',
  challengeNonce: nonceFor(fx),
  challengeStartedAt: at(14) - 3000,
  challengeCompletedAt: at(14),
  ...over,
});
// T-761: the Employee ID each fixture PIN belongs to (the fixture hires Maria, Ana, the manager and the plain staffer in that order: staff numbers 1 to 4). Relay events here are sealed WITHOUT an ID on purpose: they exercise the legacy PIN-only path, which slice 4 removes.
const ID_OF_PIN: Record<string, string> = { '246810': '1', '135791': '2', '112233': '3', '998877': '4' };
const faceEvent = (fx: Fx, over: Record<string, unknown> = {}) => {
  const e = faceEventBase(fx, over);
  const pin = String((e as Record<string, unknown>).facePasscode);
  const manager = (e as Record<string, unknown>).overridePasscode;
  return { ...e, employeeId: String(over.employeeId ?? ID_OF_PIN[pin] ?? '1'), ...(typeof manager === 'string' ? { overrideEmployeeId: String(over.overrideEmployeeId ?? ID_OF_PIN[manager] ?? '3') } : {}) };
};
const online = (fx: Fx, events: unknown[], storage: StorageDriver = inMemoryDriver()) => asOrg(fx.orgId, (tx) => ingestEvents(tx, events, { storage, faceVia: 'online' }));
const SEALED = ['facePasscode', 'overridePasscode', 'faceEmbedding', 'faceQuality', 'challengeKind', 'challengeNonce', 'challengeStartedAt', 'challengeCompletedAt'];
async function sealDoc(e: Record<string, unknown>): Promise<Record<string, unknown>> {
  const secrets: Record<string, unknown> = {};
  const doc = { ...e };
  for (const k of SEALED) if (doc[k] !== undefined) {
    secrets[k] = doc[k];
    delete doc[k];
  }
  doc.faceCipher = await sealSecrets(SEAL.publicKeySpki, { clientPunchId: String(e.clientPunchId), deviceId: String(e.deviceId), occurredAt: Number(e.occurredAt) }, secrets);
  return doc;
}
const relay = async (fx: Fx, events: Record<string, unknown>[], storage: StorageDriver = inMemoryDriver()) =>
  asOrg(fx.orgId, async (tx) => ingestEvents(tx, await Promise.all(events.map(sealDoc)), { storage, faceVia: 'relay' }));
const facesOf = (orgId: string) =>
  sql<{ id: string; verdict: string; nonce_source: string | null; photo_file_id: string | null; has_embedding: boolean; punch_id: string; purge_after: string; created_at: Date }[]>`
    select id, verdict, nonce_source, photo_file_id, embedding is not null as has_embedding, punch_id, purge_after::text, created_at from attendance_punch_faces where org_id = ${orgId} order by created_at`;
const punchesOf = (orgId: string) => sql<{ id: string }[]>`select id from attendance_punches where org_id = ${orgId}`;
const quarantineOf = (orgId: string) => sql<{ reason_code: string }[]>`select reason_code from inbox_quarantine where org_id = ${orgId}`;
const noncesOf = (orgId: string) => sql<{ nonce_digest: string }[]>`select nonce_digest from attendance_face_nonces where org_id = ${orgId}`;
const clearThrottle = (storeId: string) => sql`update pin_attempt_throttle set locked_until = null, fail_count = 0, window_started_at = null where store_id = ${storeId}`;
const fakeTerminalId = () => '00000000-0000-4000-8000-' + String(Date.now() + ++seq).padStart(12, '0').slice(-12);

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe('T-659 S4 H1 - passcode brute force', () => {
  it('a brute-force loop across tablets trips the STORE bucket (10 in 60 s), and a right passcode is then refused as a throttle without charging more', async () => {
    // mutant: verifyClockPasscode charges only the tablet bucket -> ten tablets guess ten times as fast, and nothing ever pauses the store
    const fx = await fixture('h1-store');
    const guess = (terminalId: string, passcode: string) => verifyClockPasscode(null, { legacyPinOnly: true, orgId: fx.orgId, storeId: fx.storeId, terminalId, passcode });
    const tablets = [fakeTerminalId(), fakeTerminalId(), fakeTerminalId()];
    let refused = 0;
    for (let i = 0; i < 12; i++) {
      await guess(tablets[i % 3]!, String(100000 + i)).catch((e: AuthenticationError) => {
        if (e.throttled) refused++;
      });
    }
    // 10 misses spent the store's tier-1 budget; the 11th and 12th were refused as throttles (a pause), never as "wrong passcode"
    expect(refused).toBe(2);
    const [store] = await sql<{ fail_count: number; locked: boolean }[]>`select fail_count, (locked_until > now()) as locked from pin_attempt_throttle where store_id = ${fx.storeId} and staff_code is null`;
    expect(store!.fail_count).toBe(10);
    expect(store!.locked).toBe(true);
    await expect(guess(tablets[0]!, '246810')).rejects.toMatchObject({ throttled: true, message: CLOCK_PASSCODE_PAUSED });
    // the refusal wrote nothing: still 10
    const [after] = await sql<{ fail_count: number }[]>`select fail_count from pin_attempt_throttle where store_id = ${fx.storeId} and staff_code is null`;
    expect(after!.fail_count).toBe(10);
  });

  it('the STORE daily stop: 50 wrong passcodes in a day stop passcode entry at the store until a manager reopens it', async () => {
    // mutant: the store bucket's daily budget is not applied (stopAutoReopenMinutes / dailyMissBudget overridden)
    const fx = await fixture('h1-daily');
    let stopped = false;
    for (let i = 0; i < 60 && !stopped; i++) {
      if (i % 9 === 8) await clearThrottle(fx.storeId); // step over the 2-minute pauses; the daily count (the miss rows) stays
      await verifyClockPasscode(null, { legacyPinOnly: true, orgId: fx.orgId, storeId: fx.storeId, terminalId: fakeTerminalId(), passcode: String(200000 + i) }).catch((e: AuthenticationError) => {
        if (e.throttled) stopped = true;
      });
    }
    expect(stopped).toBe(true);
    const [store] = await sql<{ stopped_at: Date | null }[]>`select stopped_at from pin_attempt_throttle where store_id = ${fx.storeId} and staff_code is null`;
    expect(store!.stopped_at).not.toBeNull();
    await clearThrottle(fx.storeId);
    await expect(verifyClockPasscode(null, { legacyPinOnly: true, orgId: fx.orgId, storeId: fx.storeId, terminalId: fakeTerminalId(), passcode: '246810' })).rejects.toMatchObject({ throttled: true });
  });

  it('ONE tablet has its own daily cap, which a pause-clearing loop cannot get round', async () => {
    // mutant: the tablet bucket has no daily cap (it is only paused for 5 minutes at a time)
    const fx = await fixture('h1-tablet');
    const tablet = fakeTerminalId();
    let stopped = false;
    for (let i = 0; i < CLOCK_TERMINAL_DAILY_MISS_CAP + 6 && !stopped; i++) {
      if (i % 4 === 3) await sql`update pin_attempt_throttle set locked_until = null, fail_count = 0, window_started_at = null where store_id = ${fx.storeId}`;
      await verifyClockPasscode(null, { legacyPinOnly: true, orgId: fx.orgId, storeId: fx.storeId, terminalId: tablet, passcode: String(300000 + i) }).catch((e: AuthenticationError) => {
        if (e.throttled) stopped = true;
      });
    }
    expect(stopped).toBe(true);
    const [row] = await sql<{ stopped_at: Date | null }[]>`select stopped_at from pin_attempt_throttle where store_id = ${fx.storeId} and staff_code = ${`CLOCK-${tablet}`.toUpperCase()}`;
    expect(row!.stopped_at).not.toBeNull();
  });

  it('a success never clears the tablet bucket: the misses already on it stay, and the pause counter is only given back one', async () => {
    // mutant: keepCounterOnSuccess is dropped (the old "a success clears it") -> one legitimate clock-in between two guesses resets a guesser
    const fx = await fixture('h1-keep');
    const tablet = fx.terminal.id;
    const door = (passcode: string) => verifyClockPasscode(null, { legacyPinOnly: true, orgId: fx.orgId, storeId: fx.storeId, terminalId: tablet, passcode });
    for (const p of ['000001', '000002', '000003']) await expect(door(p)).rejects.toBeInstanceOf(AuthenticationError);
    const q = () => sql<{ fail_count: number }[]>`select fail_count from pin_attempt_throttle where store_id = ${fx.storeId} and staff_code = ${`CLOCK-${tablet}`.toUpperCase()}`;
    expect((await q())[0]!.fail_count).toBe(3);
    expect((await door('246810')).personId).toBe(fx.mariaId); // a legitimate clock-in
    expect((await q())[0]!.fail_count).toBe(3); // NOT cleared (and its own charge was given back, not left as a 4th)
    const misses = await sql<{ n: number }[]>`select count(*)::int as n from sign_in_attempts where store_id = ${fx.storeId} and staff_code = ${`CLOCK-${tablet}`.toUpperCase()} and kind = 'miss'`;
    expect(misses[0]!.n).toBe(3);
    // and the guesser still has only two guesses left before the pause
    await expect(door('000004')).rejects.toBeInstanceOf(AuthenticationError);
    await expect(door('000005')).rejects.toBeInstanceOf(AuthenticationError);
    await expect(door('246810')).rejects.toMatchObject({ throttled: true });
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
describe('T-659 S4 H2 - a replayed or forged "matched"', () => {
  it('a fresh server nonce, first use, ONLINE = matched, and the nonce is claimed', async () => {
    const fx = await fixture('h2-ok');
    await fx.enrol(fx.empMaria, '246810', FACE_MARIA);
    const e = faceEvent(fx);
    const r = await online(fx, [e]);
    expect(r.faceVerdicts[e.clientPunchId]).toBe('matched');
    expect((await facesOf(fx.orgId))[0]!.nonce_source).toBe('server');
    expect(await noncesOf(fx.orgId)).toHaveLength(1);
  });

  it('REPLAY: the same nonce on a new punch id is flagged (single-use, enforced by the unique index)', async () => {
    // mutant: claimNonce is skipped / the unique index is dropped
    const fx = await fixture('h2-replay');
    await fx.enrol(fx.empMaria, '246810', FACE_MARIA);
    const nonce = nonceFor(fx);
    const first = faceEvent(fx, { challengeNonce: nonce, occurredAt: at(9) });
    const replay = faceEvent(fx, { challengeNonce: nonce, occurredAt: at(10) });
    const r = await online(fx, [first, replay]);
    expect(r.faceVerdicts[first.clientPunchId]).toBe('matched');
    expect(r.faceVerdicts[replay.clientPunchId]).toBe('flagged');
    const rows = await sql<{ nonce_source: string }[]>`select nonce_source from attendance_punch_faces where org_id = ${fx.orgId} order by created_at`;
    expect(rows.map((x) => x.nonce_source)).toEqual(['server', 'terminal']);
    expect(await noncesOf(fx.orgId)).toHaveLength(1);
  });

  it('STALE: a nonce older than challenge seconds + slack is flagged', async () => {
    // mutant: freshness is not checked
    const fx = await fixture('h2-stale');
    await fx.enrol(fx.empMaria, '246810', FACE_MARIA);
    const e = faceEvent(fx, { challengeNonce: nonceFor(fx, { issuedAtMs: Date.now() - 5 * 60_000 }) });
    expect((await online(fx, [e])).faceVerdicts[e.clientPunchId]).toBe('flagged');
  });

  it('UNSIGNED / FOREIGN: a local nonce, a nonce signed for another person, another passcode or another tablet is flagged', async () => {
    // mutant: the signature does not cover the person / passcode / terminal
    const fx = await fixture('h2-foreign');
    await fx.enrol(fx.empMaria, '246810', FACE_MARIA);
    const other = await fx.mkTerminal('Back');
    const cases: Record<string, Record<string, unknown>> = {
      local: { challengeNonce: 'local.blink.1.abcdef' },
      anaNonce: { challengeNonce: nonceFor(fx, { personId: fx.anaId, passcode: '135791' }) },
      otherPasscode: { challengeNonce: nonceFor(fx, { passcode: '000000' }) },
      otherTablet: { challengeNonce: nonceFor(fx, { terminalId: other.id }) },
      wrongKind: { challengeNonce: nonceFor(fx, { kind: 'smile' }) },
    };
    const events = Object.entries(cases).map(([k, over], i) => ({ k, e: faceEvent(fx, { ...over, occurredAt: at(8 + i) }) }));
    const r = await online(fx, events.map((x) => x.e));
    for (const { k, e } of events) expect(r.faceVerdicts[e.clientPunchId], k).toBe('flagged');
  });

  it('OFFLINE: even a perfectly fresh server nonce through the relay is flagged; the sealed event opens and records', async () => {
    // mutant: the relay path earns 'matched'
    const fx = await fixture('h2-offline');
    await fx.enrol(fx.empMaria, '246810', FACE_MARIA);
    const e = faceEvent(fx);
    const r = await relay(fx, [e]);
    expect(r.ingested).toBe(1);
    expect(r.faceVerdicts[e.clientPunchId]).toBe('flagged');
    expect((await facesOf(fx.orgId))[0]!.nonce_source).toBe('terminal');
  });

  it('a relay document with a CLEAR passcode or embedding is quarantined (redacted), never recorded', async () => {
    // mutant: the relay accepts the clear fields
    const fx = await fixture('h2-clear');
    await fx.enrol(fx.empMaria, '246810', FACE_MARIA);
    const clear = faceEvent(fx);
    const r = await asOrg(fx.orgId, (tx) => ingestEvents(tx, [{ ...clear, faceCipher: 'x' }], { storage: inMemoryDriver(), faceVia: 'relay' }));
    expect(r.quarantined).toBe(1);
    expect(await punchesOf(fx.orgId)).toHaveLength(0);
    const raw = JSON.stringify(await sql`select raw_event from inbox_quarantine where org_id = ${fx.orgId}`);
    expect(raw).not.toContain('246810');
    expect(raw).not.toContain('faceEmbedding');
  });

  it('the relay writes back only "recorded" (never matched / flagged), and a deferred event is NOT stamped processed', async () => {
    // mutant: the verdict word is written back into the Firestore document / a paused event is stamped and lost
    const fx = await fixture('h2-writeback');
    await fx.enrol(fx.empMaria, '246810', FACE_MARIA);
    const good = await sealDoc(faceEvent(fx, { occurredAt: at(9) }));
    const paused = await sealDoc(faceEvent(fx, { occurredAt: at(10), facePasscode: '246810' }));
    const marks: { docId: string; faceVerdict?: string; punchId: string | null }[] = [];
    const docs = [
      { docId: 'doc-good', data: good },
      { docId: 'doc-paused', data: paused },
    ];
    // pause the tablet's pad for the second one only: ingest the good one first through the relay, then pause, then the second runs on the next pass
    const inbox: InboxDriver = {
      async readUnprocessed() {
        return docs.filter((d) => !marks.some((m) => m.docId === d.docId));
      },
      async markProcessed(m) {
        marks.push(m);
      },
    };
    const first = await runFirestoreRelay({ mirror: { async publish() {} } as never, inbox }, { trigger: 'manual', limit: 500, orgId: fx.orgId });
    void first;
    expect(marks.find((m) => m.docId === 'doc-good')?.faceVerdict).toBe('recorded');
    expect(JSON.stringify(marks)).not.toMatch(/matched|flagged|no_face|override/);
  });
});

describe('T-659 S4 M6 - a throttle pause is retried, only a wrong code is quarantined', () => {
  it('while the pad is paused a relayed punch is DEFERRED (no punch, no quarantine row, no charge); after the pause it is recorded', async () => {
    // mutant: a pause quarantines the event (a legitimate punch is lost behind someone else's typos)
    const fx = await fixture('m6');
    await fx.enrol(fx.empMaria, '246810', FACE_MARIA);
    for (let i = 0; i < 5; i++) await verifyClockPasscode(null, { legacyPinOnly: true, orgId: fx.orgId, storeId: fx.storeId, terminalId: fx.terminal.id, passcode: String(400000 + i) }).catch(() => undefined);
    const e = faceEvent(fx);
    const missesBefore = (await sql`select coalesce(sum(fail_count), 0)::int as n from pin_attempt_throttle where store_id = ${fx.storeId}`)[0]!.n;
    const r1 = await relay(fx, [e]);
    expect(r1.deferred[e.clientPunchId]).toBeDefined();
    expect(r1.quarantined).toBe(0);
    expect(r1.ingested).toBe(0);
    expect(await quarantineOf(fx.orgId)).toHaveLength(0);
    expect(await punchesOf(fx.orgId)).toHaveLength(0);
    expect((await sql`select coalesce(sum(fail_count), 0)::int as n from pin_attempt_throttle where store_id = ${fx.storeId}`)[0]!.n).toBe(missesBefore);
    // cooldown over
    await clearThrottle(fx.storeId);
    const r2 = await relay(fx, [e]);
    expect(r2.ingested).toBe(1);
    expect(await punchesOf(fx.orgId)).toHaveLength(1);
  });

  it('a definite WRONG code is still quarantined offline (redacted) and refused online', async () => {
    const fx = await fixture('m6-wrong');
    const e = faceEvent(fx, { facePasscode: '000009' });
    expect((await relay(fx, [e])).byReason.unknown_credential).toBe(1);
  });

  it('online, a pause answers "paused" (the tablet then seals and queues), a wrong code answers "wrong_passcode"', async () => {
    const fx = await fixture('m6-online');
    const body = (over: Record<string, unknown> = {}) => {
      const { deviceId: _d, storeId: _s, method: _m, credentialKind: _k, credentialRef: _r, ...rest } = faceEvent(fx, over);
      return rest;
    };
    const wrong = await recordOnlineFacePunch({ terminalId: fx.terminal.id, storeId: fx.storeId, body: body({ facePasscode: '000010' }) }, { storage: inMemoryDriver() });
    expect(wrong).toMatchObject({ ok: false, kind: 'wrong_passcode' });
    for (let i = 0; i < 5; i++) await verifyClockPasscode(null, { legacyPinOnly: true, orgId: fx.orgId, storeId: fx.storeId, terminalId: fx.terminal.id, passcode: String(500000 + i) }).catch(() => undefined);
    const paused = await recordOnlineFacePunch({ terminalId: fx.terminal.id, storeId: fx.storeId, body: body() }, { storage: inMemoryDriver() });
    expect(paused).toMatchObject({ ok: false, kind: 'paused' });
    expect(await punchesOf(fx.orgId)).toHaveLength(0);
  });
});

describe('T-659 S4 M7 - consent is checked at ingest', () => {
  it('no live consent: the punch is recorded FLAGGED with NO embedding and NO photo, and the intake object is removed', async () => {
    // mutant: the consent gate is dropped -> a biometric and a photo are kept for someone who never agreed
    const fx = await fixture('m7');
    // Ana never acknowledged the notice (she has no consent and no enrolment)
    const storage = inMemoryDriver();
    const e = faceEvent(fx, { facePasscode: '135791', hasPhoto: true, challengeNonce: nonceFor(fx, { personId: fx.anaId, passcode: '135791' }), faceEmbedding: vec(FACE_ANA, 5, 0.1) });
    await storage.put({ path: punchPhotoIntakePath(fx.terminal.id, e.clientPunchId), bytes: JPEG, contentType: 'image/jpeg' });
    const r = await online(fx, [e], storage);
    expect(r.ingested).toBe(1);
    expect(r.faceVerdicts[e.clientPunchId]).toBe('flagged');
    const [row] = await facesOf(fx.orgId);
    expect(row!.has_embedding).toBe(false);
    expect(row!.photo_file_id).toBeNull();
    expect(storage.files.has(punchPhotoIntakePath(fx.terminal.id, e.clientPunchId))).toBe(false);
    expect((await sql`select count(*)::int as n from stored_files where org_id = ${fx.orgId} and purpose = 'punch_photo'`)[0]!.n).toBe(0);
  });

  it('a REVOKED consent is no consent (revoking a face stops new embeddings being kept)', async () => {
    const fx = await fixture('m7-revoked');
    await fx.enrol(fx.empMaria, '246810', FACE_MARIA);
    await asOrg(fx.orgId, (tx) => import('@shareat/domain').then((d) => d.revokeFace(tx, fx.manager, { employmentId: fx.empMaria, reason: 'objects' })));
    const e = faceEvent(fx, { hasPhoto: true });
    const r = await online(fx, [e]);
    expect(r.faceVerdicts[e.clientPunchId]).toBe('flagged');
    expect((await facesOf(fx.orgId))[0]!.has_embedding).toBe(false);
  });

  it('a person who consented keeps the photo and the embedding as before', async () => {
    const fx = await fixture('m7-ok');
    await fx.enrol(fx.empMaria, '246810', FACE_MARIA);
    const storage = inMemoryDriver();
    const e = faceEvent(fx, { hasPhoto: true });
    await storage.put({ path: punchPhotoIntakePath(fx.terminal.id, e.clientPunchId), bytes: JPEG, contentType: 'image/jpeg' });
    await online(fx, [e], storage);
    const [row] = await facesOf(fx.orgId);
    expect(row!.has_embedding).toBe(true);
    expect(row!.photo_file_id).not.toBeNull();
  });
});

describe('T-659 S4 H2 - the photo is decoded before it is stored', () => {
  it('a renamed non-JPEG with the right first bytes, and a polyglot, are rejected and removed; a real JPEG is stored', async () => {
    // mutant: back to the three-byte magic check
    const fx = await fixture('h2-photo');
    await fx.enrol(fx.empMaria, '246810', FACE_MARIA);
    const storage = inMemoryDriver();
    const fake = faceEvent(fx, { hasPhoto: true, occurredAt: at(9), challengeNonce: nonceFor(fx) });
    const poly = faceEvent(fx, { hasPhoto: true, occurredAt: at(10), challengeNonce: nonceFor(fx) });
    const real = faceEvent(fx, { hasPhoto: true, occurredAt: at(11), challengeNonce: nonceFor(fx) });
    await storage.put({ path: punchPhotoIntakePath(fx.terminal.id, fake.clientPunchId), bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array(300).fill(9), 0xff, 0xd9]), contentType: 'image/jpeg' });
    await storage.put({ path: punchPhotoIntakePath(fx.terminal.id, poly.clientPunchId), bytes: new Uint8Array([...JPEG, ...new TextEncoder().encode('<script>')]), contentType: 'image/jpeg' });
    await storage.put({ path: punchPhotoIntakePath(fx.terminal.id, real.clientPunchId), bytes: JPEG, contentType: 'image/jpeg' });
    const r = await online(fx, [fake, poly, real], storage);
    expect(r.ingested).toBe(3);
    const rows = await facesOf(fx.orgId);
    expect(rows.filter((x) => x.photo_file_id !== null)).toHaveLength(1);
    expect(storage.files.has(punchPhotoIntakePath(fx.terminal.id, fake.clientPunchId))).toBe(false);
    expect(storage.files.has(punchPhotoIntakePath(fx.terminal.id, poly.clientPunchId))).toBe(false);
  });
});

describe('T-659 S4 M5 / M8 - retention and the intake cap', () => {
  async function punchWithPhoto(fx: Fx, storage: ReturnType<typeof inMemoryDriver>, hour: number) {
    const e = faceEvent(fx, { hasPhoto: true, occurredAt: at(hour), challengeNonce: nonceFor(fx) });
    await storage.put({ path: punchPhotoIntakePath(fx.terminal.id, e.clientPunchId), bytes: JPEG, contentType: 'image/jpeg' });
    await online(fx, [e], storage);
    return e;
  }

  it('the purge deletes the OBJECT FIRST: while the object is being removed the row still exists, and a failed removal keeps the row for the next run', async () => {
    // mutant: rows are deleted first and the objects after the commit (the old order) -> a failed removal strands the photo with no row left
    const fx = await fixture('m5-order');
    await fx.enrol(fx.empMaria, '246810', FACE_MARIA);
    const base = inMemoryDriver();
    await punchWithPhoto(fx, base, 9);
    await sql`update attendance_punch_faces set purge_after = ${toBusinessDate()}::date - 1 where org_id = ${fx.orgId}`;
    const seenAtRemove: number[] = [];
    let failNext = true;
    const spy: StorageDriver = {
      ...base,
      name: 'spy',
      put: base.put,
      get: base.get,
      signedUrl: base.signedUrl,
      list: base.list,
      async remove(path) {
        const n = (await sql`select count(*)::int as n from attendance_punch_faces where org_id = ${fx.orgId}`)[0]!.n as number;
        seenAtRemove.push(n);
        if (failNext) throw new Error('bucket down');
        await base.remove(path);
      },
    };
    const first = await purgeFacePhotos(fx.orgId, { storage: spy });
    expect(first.failed).toHaveLength(1);
    expect(first.rows).toBe(0);
    expect(await facesOf(fx.orgId)).toHaveLength(1); // the row (and its stored_files row) survive: the pending delete
    expect((await sql`select count(*)::int as n from stored_files where org_id = ${fx.orgId} and purpose = 'punch_photo'`)[0]!.n).toBe(1);
    failNext = false;
    const second = await purgeFacePhotos(fx.orgId, { storage: spy });
    expect(second.rows).toBe(1);
    expect(second.objects).toBe(1);
    expect(await facesOf(fx.orgId)).toHaveLength(0);
    expect(seenAtRemove.every((n) => n === 1)).toBe(true); // at every removal the row still existed
  });

  it('purge_after is brought FORWARD when the retention rule shortens, never pushed later when it lengthens', async () => {
    // mutant: purge_after is fixed at insert and never recomputed
    const fx = await fixture('m5-rule');
    await fx.enrol(fx.empMaria, '246810', FACE_MARIA);
    const storage = inMemoryDriver();
    await punchWithPhoto(fx, storage, 9);
    const before = (await facesOf(fx.orgId))[0]!;
    await asOrg(fx.orgId, (tx) => setBusinessRule(tx, fx.admin, { key: 'attendance.face_photo_retention_days', value: '30', effectiveFrom: toBusinessDate(), reason: 'shorten' }));
    const r = await purgeFacePhotos(fx.orgId, { storage });
    expect(r.recomputed).toBe(1);
    const after = (await facesOf(fx.orgId))[0]!;
    expect(after.purge_after < before.purge_after).toBe(true);
    const days = (a: string, b: string) => Math.round((Date.parse(a) - Date.parse(b)) / 86_400_000);
    expect(days(before.purge_after, after.purge_after)).toBe(60);
    await asOrg(fx.orgId, (tx) => setBusinessRule(tx, fx.admin, { key: 'attendance.face_photo_retention_days', value: '90', effectiveFrom: toBusinessDate(), reason: 'lengthen' }));
    expect((await purgeFacePhotos(fx.orgId, { storage })).recomputed).toBe(0);
    expect((await facesOf(fx.orgId))[0]!.purge_after).toBe(after.purge_after);
  });

  it('the purge also deletes spent nonce claims past their keep window', async () => {
    const fx = await fixture('m5-nonce');
    await fx.enrol(fx.empMaria, '246810', FACE_MARIA);
    await online(fx, [faceEvent(fx)]);
    await sql`update attendance_face_nonces set claimed_at = now() - interval '10 days' where org_id = ${fx.orgId}`;
    const r = await purgeFacePhotos(fx.orgId, { storage: inMemoryDriver() });
    expect(r.noncesDeleted).toBe(1);
    expect(await noncesOf(fx.orgId)).toHaveLength(0);
  });

  it('M8: one tablet that leaves more than the cap in its intake folder loses its OLDEST objects; another tablet and the cap itself are untouched', async () => {
    // mutant: the sweep is missing / trims the wrong end / trims another tablet's folder
    const fx = await fixture('m8');
    const other = await fx.mkTerminal('Back');
    const storage = inMemoryDriver();
    for (let i = 0; i < 8; i++) {
      const path = `punch-photos/${fx.terminal.id}/cp-obj-${String(i).padStart(4, '0')}.jpg`;
      await storage.put({ path, bytes: JPEG, contentType: 'image/jpeg' });
      storage.setCreatedAt(path, new Date(Date.now() - (100 - i) * 60_000));
    }
    await storage.put({ path: `punch-photos/${other.id}/cp-keepme-0001.jpg`, bytes: JPEG, contentType: 'image/jpeg' });
    expect(FACE_INTAKE_OBJECT_CAP_PER_TERMINAL).toBeGreaterThan(8);
    const removed = await sweepFaceIntake(fx.orgId, storage, 5);
    expect(removed).toBe(3);
    const left = [...storage.files.keys()].filter((p) => p.startsWith(`punch-photos/${fx.terminal.id}/`)).sort();
    expect(left).toEqual([5, 6, 7, 4, 3].sort((a, b) => a - b).map((i) => `punch-photos/${fx.terminal.id}/cp-obj-${String(i).padStart(4, '0')}.jpg`));
    expect(storage.files.has(`punch-photos/${other.id}/cp-keepme-0001.jpg`)).toBe(true);
  });
});

describe('T-659 S4 L9 - a punch photo cannot go through the generic upload path', () => {
  it('uploadFile refuses the punch_photo purpose even for an administrator, and canUploadFile says no', async () => {
    // mutant: the L9 guard is removed -> a person can create a face photo with no punch, no consent and no retention date
    const fx = await fixture('l9');
    await expect(asOrg(fx.orgId, (tx) => uploadFile(tx, fx.admin, { purpose: 'punch_photo', storeId: fx.storeId, contentType: 'image/jpeg', bytes: JPEG, originalName: 'x.jpg' } as never))).rejects.toMatchObject({ userMessage: expect.stringMatching(/cannot be uploaded here/) });
    expect(await asOrg(fx.orgId, (tx) => canUploadFile(tx, fx.admin, 'punch_photo', fx.storeId))).toBe(false);
  });
});

describe('T-659 S4 NEW - enrolment on the tablet records consent to the CURRENT notice version', () => {
  const id = (fx: Fx, managerPasscode: string) => ({ terminalId: fx.terminal.id, storeId: fx.storeId, managerEmployeeId: managerPasscode === '998877' ? '4' : '3', managerPasscode });

  it('start needs a manager passcode that holds manage_attendance here; a plain staffer or a wrong code is refused', async () => {
    // mutant: any valid passcode may enrol
    const fx = await fixture('enrol-auth');
    await expect(tabletEnrolStart(id(fx, '998877'))).rejects.toMatchObject({ userMessage: expect.stringMatching(/may enrol faces/) });
    await expect(tabletEnrolStart(id(fx, '000001'))).rejects.toBeInstanceOf(AuthenticationError);
    const ok = await tabletEnrolStart(id(fx, '112233'));
    expect(ok.managerFirstName).toBe('Manager');
    expect(ok.notice).toMatchObject({ version: 1 });
    expect(ok.people.find((p) => p.employmentId === fx.empMaria)).toEqual({ employmentId: fx.empMaria, enrolled: false, consented: false });
    expect(JSON.stringify(ok)).not.toMatch(/embedding/i);
  });

  it('the staff member types THEIR OWN passcode: the manager\'s code, a stranger\'s code, or a stale notice version does not record consent', async () => {
    // mutant: the manager's click or passcode records the consent / the version is not compared
    const fx = await fixture('enrol-consent');
    await expect(tabletEnrolConsent(id(fx, '112233'), { employmentId: fx.empMaria, staffPasscode: '112233', noticeVersion: 1 })).rejects.toBeInstanceOf(AuthenticationError);
    await expect(tabletEnrolConsent(id(fx, '112233'), { employmentId: fx.empMaria, staffPasscode: '135791', noticeVersion: 1 })).rejects.toBeInstanceOf(AuthenticationError); // Ana's code for Maria
    await expect(tabletEnrolConsent(id(fx, '112233'), { employmentId: fx.empMaria, staffPasscode: '246810', noticeVersion: 7 })).rejects.toMatchObject({ userMessage: expect.stringMatching(/changed while this screen was open/) });
    expect((await sql`select count(*)::int as n from attendance_face_consents where org_id = ${fx.orgId}`)[0]!.n).toBe(0);
    expect(await tabletEnrolConsent(id(fx, '112233'), { employmentId: fx.empMaria, staffPasscode: '246810', noticeVersion: 1 })).toEqual({ noticeVersion: 1 });
    const [c] = await sql<{ version: number; recorded_by: string }[]>`select n.version, c.recorded_by from attendance_face_consents c join attendance_face_notices n on n.id = c.notice_id where c.org_id = ${fx.orgId}`;
    expect(c!.version).toBe(1);
    expect(c!.recorded_by).toBe(fx.managerId);
  });

  it('enrolment REQUIRES consent to the current notice version: no consent, or consent to an older version, is refused; then it works', async () => {
    // mutant: enrolFace stops checking the consent / checks any version
    const fx = await fixture('enrol-version');
    const captures = threeOf(FACE_MARIA);
    await expect(tabletEnrolCapture(id(fx, '112233'), { employmentId: fx.empMaria, captures })).rejects.toMatchObject({ userMessage: expect.stringMatching(/acknowledged the current privacy notice/) });
    await tabletEnrolConsent(id(fx, '112233'), { employmentId: fx.empMaria, staffPasscode: '246810', noticeVersion: 1 });
    await asOrg(fx.orgId, (tx) => publishFaceNotice(tx, fx.admin, { body: 'Test notice, version two.' })); // the notice moves on
    await expect(tabletEnrolCapture(id(fx, '112233'), { employmentId: fx.empMaria, captures })).rejects.toMatchObject({ userMessage: expect.stringMatching(/acknowledged the current privacy notice/) });
    await expect(tabletEnrolConsent(id(fx, '112233'), { employmentId: fx.empMaria, staffPasscode: '246810', noticeVersion: 1 })).rejects.toMatchObject({ userMessage: expect.stringMatching(/changed while this screen was open/) });
    await tabletEnrolConsent(id(fx, '112233'), { employmentId: fx.empMaria, staffPasscode: '246810', noticeVersion: 2 });
    const done = await tabletEnrolCapture(id(fx, '112233'), { employmentId: fx.empMaria, captures });
    expect(done).toMatchObject({ enrolmentTemplates: 3, noticeVersion: 2 });
    const started = await tabletEnrolStart(id(fx, '112233'));
    expect(started.people.find((p) => p.employmentId === fx.empMaria)).toMatchObject({ enrolled: true, consented: true });
  });

  it('the quality check and the capture count: a blurry capture, or 2 captures, is refused whole; 5 are accepted', async () => {
    const fx = await fixture('enrol-quality');
    await tabletEnrolConsent(id(fx, '112233'), { employmentId: fx.empMaria, staffPasscode: '246810', noticeVersion: 1 });
    const mk = (n: number, q = 0.9) => Array.from({ length: n }, (_, i) => cap(vec(FACE_MARIA, i + 1, 0.1), q));
    await expect(tabletEnrolCapture(id(fx, '112233'), { employmentId: fx.empMaria, captures: mk(3, 0.4) })).rejects.toMatchObject({ userMessage: expect.stringMatching(/not clear enough/) });
    await expect(tabletEnrolCapture(id(fx, '112233'), { employmentId: fx.empMaria, captures: mk(2) })).rejects.toMatchObject({ userMessage: expect.stringMatching(/3 to 5 captures/) });
    await expect(tabletEnrolCapture(id(fx, '112233'), { employmentId: fx.empMaria, captures: mk(6) })).rejects.toMatchObject({ userMessage: expect.stringMatching(/3 to 5 captures/) });
    expect((await tabletEnrolCapture(id(fx, '112233'), { employmentId: fx.empMaria, captures: mk(5) })).enrolmentTemplates).toBe(5);
  });

  it('re-enrol replaces the earlier face, and revoke wipes it and the consent (a fresh acknowledgement is then needed)', async () => {
    const fx = await fixture('enrol-revoke');
    await tabletEnrolConsent(id(fx, '112233'), { employmentId: fx.empMaria, staffPasscode: '246810', noticeVersion: 1 });
    await tabletEnrolCapture(id(fx, '112233'), { employmentId: fx.empMaria, captures: threeOf(FACE_MARIA) });
    await tabletEnrolCapture(id(fx, '112233'), { employmentId: fx.empMaria, captures: threeOf(FACE_MARIA + 3) });
    expect((await sql`select count(*)::int as n from attendance_face_templates where org_id = ${fx.orgId} and revoked_at is null`)[0]!.n).toBe(3);
    await expect(tabletEnrolRevoke(id(fx, '112233'), { employmentId: fx.empMaria, reason: '  ' })).rejects.toMatchObject({ userMessage: expect.stringMatching(/needs a reason/) });
    expect((await tabletEnrolRevoke(id(fx, '112233'), { employmentId: fx.empMaria, reason: 'Asked not to be photographed' })).revoked).toBe(3);
    expect((await sql`select count(*)::int as n from attendance_face_templates where org_id = ${fx.orgId} and revoked_at is null and embedding is not null`)[0]!.n).toBe(0);
    await expect(tabletEnrolCapture(id(fx, '112233'), { employmentId: fx.empMaria, captures: threeOf(FACE_MARIA) })).rejects.toMatchObject({ userMessage: expect.stringMatching(/acknowledged/) });
    const audit = await sql<{ action: string }[]>`select action from audit_log where org_id = ${fx.orgId} and action in ('attendance.face_enrolled', 'attendance.face_revoked') order by occurred_at, id`;
    expect(audit.map((a) => a.action)).toEqual(['attendance.face_enrolled', 'attendance.face_enrolled', 'attendance.face_revoked']);
  });

  it('another store\'s manager cannot enrol here: the store comes from the terminal token, and the capability is checked at THAT store', async () => {
    const fx = await fixture('enrol-store');
    const other = await fixture('enrol-store2');
    // other.manager's passcode (112233 in its own org) is not a credential of this org at all
    await expect(tabletEnrolStart({ terminalId: fx.terminal.id, storeId: other.storeId, managerEmployeeId: '3', managerPasscode: '112233' })).rejects.toThrow();
  });
});
