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
 * T-659 S4 FIX PASS (BOSS rulings, 10 Dec 2026): deferral cap, photo copy after commit, trial regex, consent and override audit rows. Each test names the mutant that turns it red.
 * H1 brute force . H2 replayed / forged 'matched' . M5 purge order . M6 pause = retry . M7 consent . M8 intake cap . L9 upload block . the tablet enrolment (consent to the CURRENT notice).
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - name must contain "_test".`);

// The server's seal key, set BEFORE anything reads the environment (env() is memoised per test file).
const SEAL = await generateSealKeyPair();
process.env.FACE_SEAL_PRIVATE_KEY = SEAL.privateKeyPkcs8;

import { APP_ROLE, attendanceFaceRepo, transaction, type Tx } from '@shareat/db';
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
  createPhotoLedger,
  inMemoryDriver,
  punchPhotoPath,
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
// T-761: the Employee ID each fixture PIN belongs to (the fixture hires Maria, Ana, the manager and the plain staffer in that order: staff numbers 1 to 4). Relay events here are sealed WITH their ID (and the punch's own id, in/out and time), as every sealed blob must be.
const ID_OF_PIN: Record<string, string> = { '246810': '1', '135791': '2', '112233': '3', '998877': '4' };
const faceEvent = (fx: Fx, over: Record<string, unknown> = {}) => {
  const e = faceEventBase(fx, over);
  const pin = String((e as Record<string, unknown>).facePasscode);
  const manager = (e as Record<string, unknown>).overridePasscode;
  return { ...e, employeeId: String(over.employeeId ?? ID_OF_PIN[pin] ?? '1'), ...(typeof manager === 'string' ? { overrideEmployeeId: String(over.overrideEmployeeId ?? ID_OF_PIN[manager] ?? '3') } : {}) };
};
const online = (fx: Fx, events: unknown[], storage: StorageDriver = inMemoryDriver()) => asOrg(fx.orgId, (tx) => ingestEvents(tx, events, { storage, faceVia: 'online' }));
const SEALED = ['facePasscode', 'overridePasscode', 'employeeId', 'overrideEmployeeId', 'faceEmbedding', 'faceQuality', 'challengeKind', 'challengeNonce', 'challengeStartedAt', 'challengeCompletedAt'];
async function sealDoc(e: Record<string, unknown>): Promise<Record<string, unknown>> {
  const secrets: Record<string, unknown> = {};
  const doc = { ...e };
  for (const k of SEALED) if (doc[k] !== undefined) {
    secrets[k] = doc[k];
    delete doc[k];
  }
  // Every sealed blob carries the Employee ID and the punch's own id, in/out and time.
  Object.assign(secrets, { sealedClientPunchId: e.clientPunchId, sealedIntent: e.assertedIntent, sealedOccurredAt: e.occurredAt });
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

const DAY_MS = 86_400_000;
/** `expireAt` the tablet stamps at write time (write + 14 days): a document written `ageMs` ago. */
const writtenAgo = (ageMs: number) => ({ expireAt: new Date(Date.now() - ageMs + 14 * DAY_MS) });
const pauseThePad = async (fx: Fx) => {
  // Five wrong tries at this tablet, each for a different (unknown) Employee ID, so only the tablet's own bucket reaches its pause.
  for (let i = 0; i < 5; i++) await verifyClockPasscode(null, { orgId: fx.orgId, storeId: fx.storeId, terminalId: fx.terminal.id, employeeId: String(50 + i), passcode: String(400000 + i) }).catch(() => undefined);
};

describe('T-659 S4 fix 2 - a face event may be deferred for 24 hours at most', () => {
  it('a deferred event older than 24 h is QUARANTINED (face_deferred_too_long); a fresh one stays deferred', async () => {
    // mutant: the deferral has no age cap -> the stale document is read again for ever
    const fx = await fixture('fx2-cap');
    await fx.enrol(fx.empMaria, '246810', FACE_MARIA);
    await pauseThePad(fx);
    const stale = faceEvent(fx, { ...writtenAgo(25 * 3_600_000) });
    const fresh = faceEvent(fx, { ...writtenAgo(2 * 3_600_000), occurredAt: at(15) });
    const r = await relay(fx, [stale, fresh]);
    expect(r.deferred[stale.clientPunchId]).toBeUndefined();
    expect(r.deferred[fresh.clientPunchId]).toBeDefined();
    expect(r.quarantined).toBe(1);
    expect(r.byReason.face_deferred_too_long).toBe(1);
    const q = await sql<{ reason_code: string; client_punch_id: string; raw_event: unknown }[]>`select reason_code, client_punch_id, raw_event from inbox_quarantine where org_id = ${fx.orgId}`;
    expect(q.map((x) => x.client_punch_id)).toEqual([stale.clientPunchId]);
    expect(q[0]!.reason_code).toBe('face_deferred_too_long');
    expect(JSON.stringify(q[0]!.raw_event)).not.toContain('246810');
  });

  it('a pile of stale deferred documents no longer keeps a normal punch out of the same relay run', async () => {
    // mutant: the relay reads one window of `limit` unordered documents and stops: the stale pile fills it and the normal punch waits for the next run
    const stuck = await fixture('fx2-pile');
    await stuck.enrol(stuck.empMaria, '246810', FACE_MARIA);
    await pauseThePad(stuck);
    const ok = await fixture('fx2-normal');
    await ok.enrol(ok.empMaria, '246810', FACE_MARIA);
    const LIMIT = 8;
    const piled = await Promise.all(Array.from({ length: LIMIT + 4 }, (_, i) => sealDoc(faceEvent(stuck, { ...writtenAgo(30 * 3_600_000), occurredAt: at(6) + i * 1000 }))));
    const normal = await sealDoc(faceEvent(ok, { ...writtenAgo(60_000), occurredAt: at(9) }));
    const docs = [...piled.map((d, i) => ({ docId: `pile-${i}`, data: d })), { docId: 'normal', data: normal }];
    const marks: { docId: string; punchId: string | null }[] = [];
    const inbox: InboxDriver = {
      async readUnprocessed({ limit }) {
        return docs.filter((d) => !marks.some((m) => m.docId === d.docId)).slice(0, limit);
      },
      async markProcessed(m) {
        marks.push(m);
      },
    };
    await runFirestoreRelay({ mirror: { async publish() {} } as never, inbox }, { trigger: 'manual', limit: LIMIT });
    expect(marks.find((m) => m.docId === 'normal')?.punchId).toBeTruthy();
    expect((await punchesOf(ok.orgId)).length).toBe(1);
    expect((await quarantineOf(stuck.orgId)).filter((q) => q.reason_code === 'face_deferred_too_long')).toHaveLength(LIMIT + 4);
  }, 90_000); // PIN hashing for 13 sealed events: 2 to 14 s in CI, over 30 s once on a busy runner
});

describe('T-659 S4 fix 3 - the intake photo is deleted only after the transaction commits', () => {
  it('a forced rollback leaves NO canonical object and KEEPS the intake object; a commit removes the intake', async () => {
    // mutant: attachPhoto deletes the intake copy inside the transaction -> a rollback loses the photo and orphans the canonical copy
    const fx = await fixture('fx3-photo');
    await fx.enrol(fx.empMaria, '246810', FACE_MARIA);
    const storage = inMemoryDriver();
    const e = faceEvent(fx, { hasPhoto: true });
    const intake = punchPhotoIntakePath(fx.terminal.id, e.clientPunchId);
    const canonical = punchPhotoPath(fx.orgId, fx.terminal.id, e.clientPunchId);
    await storage.put({ path: intake, bytes: JPEG, contentType: 'image/jpeg' });

    const failing = createPhotoLedger();
    await expect(
      asOrg(fx.orgId, async (tx) => {
        await ingestEvents(tx, [e], { storage, faceVia: 'online', photoLedger: failing });
        expect(storage.files.has(canonical)).toBe(true); // copied inside the transaction
        expect(storage.files.has(intake)).toBe(true); // not yet deleted
        throw new Error('forced rollback');
      }),
    ).rejects.toThrow('forced rollback');
    await failing.abandon();
    expect(storage.files.has(canonical)).toBe(false);
    expect(storage.files.has(intake)).toBe(true);
    expect(await punchesOf(fx.orgId)).toHaveLength(0);

    const ok = createPhotoLedger();
    await asOrg(fx.orgId, (tx) => ingestEvents(tx, [e], { storage, faceVia: 'online', photoLedger: ok }));
    expect(storage.files.has(intake)).toBe(true); // still there until commit() is called
    await ok.commit();
    expect(storage.files.has(intake)).toBe(false);
    expect(storage.files.has(canonical)).toBe(true);
  });

  it('every production caller of ingestEvents on the face path owns a ledger (the relay and the online route)', async () => {
    // mutant: a caller drops the ledger and the old delete-before-commit returns for it
    const { readFileSync } = await import('node:fs');
    for (const f of ['packages/domain/src/scheduler/index.ts', 'packages/domain/src/attendance/face-online.ts']) {
      const src = readFileSync(f, 'utf8');
      expect(src).toMatch(/createPhotoLedger\(\)/);
      expect(src).toMatch(/photoLedger\.commit\(\)/);
      expect(src).toMatch(/photoLedger\.abandon\(\)/);
    }
  });
});

describe('T-659 S4 fix 4 - the weekly trial reads the server-nonce timing', () => {
  it('a punch with a v2 server nonce takes its timing from the nonce issue time, not from the tablet camera clock', async () => {
    // mutant: the trial regex still says ^v1. -> the server branch never fires and the median falls back to the (here 9 s) camera-step gap
    const fx = await fixture('fx4-trial');
    await fx.enrol(fx.empMaria, '246810', FACE_MARIA);
    const completed = Date.now();
    const e = faceEvent(fx, {
      challengeNonce: nonceFor(fx, { issuedAtMs: completed - 4000 }),
      challengeStartedAt: completed - 9000,
      challengeCompletedAt: completed,
    });
    const r = await online(fx, [e]);
    expect(r.ingested).toBe(1);
    const [f] = await facesOf(fx.orgId);
    expect(f!.nonce_source).toBe('server');
    const weeks = await asOrg(fx.orgId, (tx) => attendanceFaceRepo.trialWeeks(tx, { orgId: fx.orgId, storeId: fx.storeId, weeks: 4 }));
    const median = weeks.find((w) => w.medianSeconds !== null)?.medianSeconds;
    expect(median).toBeGreaterThan(3.5);
    expect(median).toBeLessThan(5);
  });
});

describe('T-659 S4 fix 5 - consent and a born-approved override are audited', () => {
  it('acknowledging the notice writes face.consent_given (actor = the person, after = notice id + version, nothing else)', async () => {
    // mutant: acknowledgeFaceNotice writes no audit row
    const fx = await fixture('fx5-consent');
    await fx.enrol(fx.empMaria, '246810', FACE_MARIA);
    const rows = await sql<{ actor_person_id: string; after: Record<string, unknown> }[]>`select actor_person_id, after from audit_log where org_id = ${fx.orgId} and action = 'face.consent_given'`;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.actor_person_id).toBe(fx.mariaId);
    expect(Object.keys(rows[0]!.after).sort()).toEqual(['noticeId', 'noticeVersion']);
  });

  it('an override born approved writes face.override_approved with the approving manager as actor, and no photo path or vector', async () => {
    // mutant: recordPunchFace approves silently
    const fx = await fixture('fx5-override');
    await fx.enrol(fx.empMaria, '246810', FACE_MARIA);
    const e = faceEvent(fx, { faceEmbedding: undefined, challengeKind: undefined, challengeNonce: undefined, overridePasscode: '112233', hasPhoto: true });
    const storage = inMemoryDriver();
    await storage.put({ path: punchPhotoIntakePath(fx.terminal.id, e.clientPunchId), bytes: JPEG, contentType: 'image/jpeg' });
    const r = await online(fx, [e], storage);
    expect(r.faceVerdicts[e.clientPunchId]).toBe('override');
    const rows = await sql<{ actor_person_id: string; after: unknown }[]>`select actor_person_id, after from audit_log where org_id = ${fx.orgId} and action = 'face.override_approved'`;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.actor_person_id).toBe(fx.managerId);
    expect(JSON.stringify(rows[0]!.after)).not.toMatch(/punch-photos|embedding|orgs\//);
  });
});
