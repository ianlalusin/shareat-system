import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { describe, expect, it } from 'vitest';
import postgres from 'postgres';
import jpegJs from 'jpeg-js';
import { sql as dsql } from 'drizzle-orm';
import { addDays, parseBusinessDate, toBusinessDate } from '@shareat/core/datetime';

/**
 * T-659 S3 - review, the audited photo view, retention, the clock-mode switch and the trial report. Spec: C:\shareat\659-spec.md.
 * Each test names the mutant that turns it red (listed in the slice report).
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - name must contain "_test".`);

import { APP_ROLE, attendancePunchesRepo, transaction, type Tx } from '@shareat/db';
import { AuthorizationError, hashPin, issueFaceChallengeNonce, pinLookupHash, type Actor } from '@shareat/auth';
import {
  EMBEDDING_DIM,
  FileNotFoundError,
  PUNCH_PHOTO_LINK_SECONDS,
  acknowledgeFaceNotice,
  activateTerminal,
  approveFacePunch,
  authorizeFileRead,
  createEmployment,
  enrolFace,
  faceTrialReport,
  inMemoryDriver,
  ingestEvents,
  listClockModes,
  listFaceReviewQueue,
  provisionTerminal,
  publishFaceNotice,
  punchPhotoIntakePath,
  purgeFacePhotos,
  rejectFacePunch,
  revokeFace,
  seedAttendanceConfig,
  seedCanonicalPositions,
  setClockMode,
  shiftDayRange,
  toShiftDay,
  type FaceCapture,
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
const FACE_OTHER = 77;
// A real (tiny) JPEG: the S4 intake decodes every photo server-side and drops anything that is not one.
const JPEG = new Uint8Array(jpegJs.encode({ data: Buffer.alloc(32 * 32 * 4, 150), width: 32, height: 32 }, 80).data);

const DAY = toShiftDay(new Date(Date.now() - 24 * 3_600_000));
const DAY_START = shiftDayRange(DAY).start.getTime();
const at = (hour: number, minute = 0) => DAY_START + (((((hour - 5) % 24) + 24) % 24) * 60 + minute) * 60_000;

async function fixture(hint: string) {
  const code = uid(`fr-${hint}`);
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  const [store] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid(hint)}, ${`Store ${hint}`}) returning id`;
  const [storeB] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid(hint + 'b')}, ${`Store B ${hint}`}) returning id`;
  const mkPerson = async (name: string, role: 'admin' | 'staff' | 'manager', storeId: string = store!.id) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${storeId})`;
    return p!.id;
  };
  const adminId = await mkPerson('Admin', 'admin');
  await sql`insert into person_store_scope (person_id, store_id) values (${adminId}, ${storeB!.id})`;
  const managerId = await mkPerson('Manager', 'manager');
  const manager2Id = await mkPerson('Second Manager', 'manager');
  const managerBId = await mkPerson('Manager B', 'manager', storeB!.id);
  const plainId = await mkPerson('Plain Staffer', 'staff');
  const [maria] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, 'Maria Santos') returning id`;
  const setPin = async (personId: string, pin: string) => {
    await sql`insert into person_credentials (person_id, kind, store_id, secret_hash, lookup_hash)
              values (${personId}, 'pin', ${store!.id}, ${await hashPin(pin)}, ${pinLookupHash(orgId, pin)})`;
  };
  await asOrg(orgId, (tx) => seedCanonicalPositions(tx, orgId));
  await asOrg(orgId, (tx) => seedAttendanceConfig(tx, { orgId, storeId: store!.id, effectiveFrom: '2026-01-01' }));
  await asOrg(orgId, (tx) => seedAttendanceConfig(tx, { orgId, storeId: storeB!.id, effectiveFrom: '2026-01-01' }));
  const admin = actor(orgId, adminId);
  const emp = (personId: string) => asOrg(orgId, (tx) => createEmployment(tx, admin, { storeId: store!.id, personId, employmentStatus: 'regular', startedOn: '2026-01-05' }));
  const empMaria = await emp(maria!.id);
  const empManager = await emp(managerId);
  await emp(manager2Id);
  await emp(plainId);
  await setPin(maria!.id, '246810');
  await setPin(managerId, '112233');
  await setPin(manager2Id, '445566');
  await asOrg(orgId, (tx) => publishFaceNotice(tx, admin, { body: 'Test notice, version one.' }));
  const manager = actor(orgId, managerId);
  const { terminal } = await asOrg(orgId, (tx) => provisionTerminal(tx, admin, idDriver, { storeId: store!.id, label: 'Counter' }));
  await asOrg(orgId, (tx) => activateTerminal(tx, { terminalId: terminal.id }));
  await asOrg(orgId, (tx) => acknowledgeFaceNotice(tx, manager, { employmentId: empMaria.id, passcode: '246810' }));
  await asOrg(orgId, (tx) => enrolFace(tx, manager, { employmentId: empMaria.id, captures: threeOf(FACE_MARIA) }));
  return {
    orgId, storeId: store!.id, storeBId: storeB!.id, admin, manager, manager2: actor(orgId, manager2Id), managerB: actor(orgId, managerBId), plain: actor(orgId, plainId),
    terminal, mariaId: maria!.id, empMaria: empMaria.id, managerId, empManager: empManager.id, store, storeB,
  };
}
type Fx = Awaited<ReturnType<typeof fixture>>;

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
  challengeNonce: issueFaceChallengeNonce({ orgId: fx.orgId, terminalId: fx.terminal.id, personId: fx.mariaId, passcode: '246810', kind: 'blink', issuedAtMs: Date.now() - 3000 }),
  challengeStartedAt: at(14) - 2500,
  challengeCompletedAt: at(14),
  ...over,
});
const flaggedOf = (fx: Fx, over: Record<string, unknown> = {}) => faceEvent(fx, { faceEmbedding: vec(FACE_OTHER, 5, 0.1), ...over });
// T-761: the Employee ID each fixture PIN belongs to (this fixture hires Maria, the manager, a second manager and a plain staffer: staff numbers 1 to 4). Relay events here are sealed WITHOUT an ID on purpose: they exercise the legacy PIN-only path, which slice 4 removes.
const ID_OF_PIN: Record<string, string> = { '246810': '1', '112233': '2', '445566': '3' }; // this fixture hires Maria, the manager, a second manager, then a plain staffer
const faceEvent = (fx: Fx, over: Record<string, unknown> = {}) => {
  const e = faceEventBase(fx, over);
  const pin = String((e as Record<string, unknown>).facePasscode);
  const manager = (e as Record<string, unknown>).overridePasscode;
  return { ...e, employeeId: String(over.employeeId ?? ID_OF_PIN[pin] ?? '1'), ...(typeof manager === 'string' ? { overrideEmployeeId: String(over.overrideEmployeeId ?? ID_OF_PIN[manager] ?? '3') } : {}) };
};
const ingest = (fx: Fx, events: unknown[], storage = inMemoryDriver()) => asOrg(fx.orgId, (tx) => ingestEvents(tx, events, { storage, faceVia: 'online' }));
const faceRowFor = async (clientPunchId: string) => {
  const [r] = await sql<{ id: string; punch_id: string; review_outcome: string | null; photo_file_id: string | null; purge_after: string }[]>`
    select f.id, f.punch_id, f.review_outcome, f.photo_file_id, f.purge_after::text from attendance_punch_faces f join attendance_punches p on p.id = f.punch_id where p.client_punch_id = ${clientPunchId}`;
  return r!;
};
const auditRows = (orgId: string, action: string) => sql<{ entity_id: string; after: Record<string, unknown>; actor_person_id: string | null }[]>`select entity_id, after, actor_person_id from audit_log where org_id = ${orgId} and action = ${action}`;

describe('T-659 S3 - the review list', () => {
  it('lists flagged, no-face and override punches with ONE word each; never a score or a vector', async () => {
    const fx = await fixture('list');
    const flagged = flaggedOf(fx, { occurredAt: at(9) });
    const noFace = faceEvent(fx, { faceEmbedding: undefined, occurredAt: at(10) });
    const override = faceEvent(fx, { faceEmbedding: undefined, overridePasscode: '112233', facePasscode: '246810', occurredAt: at(11) });
    const matched = faceEvent(fx, { occurredAt: at(12) });
    await ingest(fx, [flagged, noFace, override, matched]);
    const items = await asOrg(fx.orgId, (tx) => listFaceReviewQueue(tx, fx.manager2, { storeId: fx.storeId }));
    expect(items.map((i) => i.verdict).sort()).toEqual(['flagged', 'no_face', 'override']); // the matched one is not listed
    expect(JSON.stringify(items)).not.toMatch(/embedding|bestScore|best_score|score/i);
    expect(items.every((i) => i.personName === 'Maria Santos')).toBe(true);
    // waiting ones first: the override was born approved, so it comes last
    expect(items[items.length - 1]!.verdict).toBe('override');
  });

  it('needs manage_attendance AT THAT STORE: a plain staffer and another store\'s manager are refused', async () => {
    // mutant: the authorize call is removed from listFaceReviewQueue
    const fx = await fixture('list-auth');
    await expect(asOrg(fx.orgId, (tx) => listFaceReviewQueue(tx, fx.plain, { storeId: fx.storeId }))).rejects.toBeInstanceOf(AuthorizationError);
    await expect(asOrg(fx.orgId, (tx) => listFaceReviewQueue(tx, fx.managerB, { storeId: fx.storeId }))).rejects.toBeInstanceOf(AuthorizationError);
  });
});

describe('T-659 S3 - approve and reject', () => {
  it('approve records who and when, is audited, and a second press is not an error', async () => {
    const fx = await fixture('approve');
    const e = flaggedOf(fx);
    await ingest(fx, [e]);
    const row = await faceRowFor(e.clientPunchId);
    await asOrg(fx.orgId, (tx) => approveFacePunch(tx, fx.manager2, { punchFaceId: row.id }));
    await asOrg(fx.orgId, (tx) => approveFacePunch(tx, fx.manager2, { punchFaceId: row.id }));
    const [after] = await sql<{ review_outcome: string; reviewed_by: string }[]>`select review_outcome, reviewed_by from attendance_punch_faces where id = ${row.id}`;
    expect(after).toEqual({ review_outcome: 'approved', reviewed_by: fx.manager2.personId });
    const audits = await auditRows(fx.orgId, 'attendance.face_punch_approved');
    expect(audits).toHaveLength(1);
    expect(audits[0]!.actor_person_id).toBe(fx.manager2.personId);
  });

  it('nobody decides their OWN clock-in, and a stranger gets the same sentence as a missing id', async () => {
    // mutant: the own-punch check is removed
    const fx = await fixture('own');
    const e = flaggedOf(fx, { facePasscode: '112233', faceEmbedding: vec(FACE_OTHER, 5, 0.1) });
    await ingest(fx, [e]);
    const row = await faceRowFor(e.clientPunchId);
    await expect(asOrg(fx.orgId, (tx) => approveFacePunch(tx, fx.manager, { punchFaceId: row.id }))).rejects.toMatchObject({ userMessage: expect.stringMatching(/your own clock-in/) });
    await expect(asOrg(fx.orgId, (tx) => approveFacePunch(tx, fx.plain, { punchFaceId: row.id }))).rejects.toBeInstanceOf(AuthorizationError);
    await expect(asOrg(fx.orgId, (tx) => approveFacePunch(tx, fx.manager2, { punchFaceId: '00000000-0000-4000-8000-000000000000' }))).rejects.toMatchObject({ userMessage: expect.stringMatching(/does not exist, or it is not at a store/) });
  });

  it('reject needs a reason, is audited, and the punch no longer counts: the day is recomputed without it', async () => {
    // mutant: listForDay stops leaving out a rejected punch -> the rejected punch still counts
    const fx = await fixture('reject');
    const clockIn = flaggedOf(fx, { occurredAt: at(14), assertedIntent: 'in' });
    const clockOut = faceEvent(fx, { occurredAt: at(22), assertedIntent: 'out', challengeNonce: issueFaceChallengeNonce({ orgId: fx.orgId, terminalId: fx.terminal.id, personId: fx.mariaId, passcode: '246810', kind: 'blink', issuedAtMs: Date.now() - 3000 }), challengeCompletedAt: at(22) });
    await ingest(fx, [clockIn, clockOut]);
    const dayBefore = (await sql<{ computed_minutes: number; status: string }[]>`select computed_minutes, status from attendance_days where employment_id = ${fx.empMaria} and shift_day = ${DAY}`)[0]!;
    expect(dayBefore.computed_minutes).toBeGreaterThan(0);
    const row = await faceRowFor(clockIn.clientPunchId);

    await expect(asOrg(fx.orgId, (tx) => rejectFacePunch(tx, fx.manager2, { punchFaceId: row.id, reason: '  ' }))).rejects.toMatchObject({ userMessage: expect.stringMatching(/Say why/) });
    await asOrg(fx.orgId, (tx) => rejectFacePunch(tx, fx.manager2, { punchFaceId: row.id, reason: 'This is not the person' }));

    const live = await asOrg(fx.orgId, (tx) => attendancePunchesRepo.listForDay(tx, { employmentId: fx.empMaria, shiftDay: DAY }));
    expect(live).toHaveLength(1);
    expect(live[0]!.clientPunchId).toBe(clockOut.clientPunchId);
    const dayAfter = (await sql<{ computed_minutes: number; status: string }[]>`select computed_minutes, status from attendance_days where employment_id = ${fx.empMaria} and shift_day = ${DAY}`)[0]!;
    expect(dayAfter.computed_minutes).toBeLessThan(dayBefore.computed_minutes);
    const audits = await auditRows(fx.orgId, 'attendance.face_punch_rejected');
    expect(audits).toHaveLength(1);
    expect(audits[0]!.after).toMatchObject({ outcome: 'rejected', reason: 'This is not the person' });
    // the punch itself is never deleted or edited: it is still on record
    expect((await sql`select 1 from attendance_punches where client_punch_id = ${clockIn.clientPunchId}`)).toHaveLength(1);
  });

  it('approving a rejected punch counts it again', async () => {
    const fx = await fixture('reapprove');
    const e = flaggedOf(fx, { occurredAt: at(14) });
    await ingest(fx, [e]);
    const row = await faceRowFor(e.clientPunchId);
    await asOrg(fx.orgId, (tx) => rejectFacePunch(tx, fx.manager2, { punchFaceId: row.id, reason: 'The photo shows no face' }));
    expect(await asOrg(fx.orgId, (tx) => attendancePunchesRepo.listForDay(tx, { employmentId: fx.empMaria, shiftDay: DAY }))).toHaveLength(0);
    await asOrg(fx.orgId, (tx) => approveFacePunch(tx, fx.manager2, { punchFaceId: row.id }));
    expect(await asOrg(fx.orgId, (tx) => attendancePunchesRepo.listForDay(tx, { employmentId: fx.empMaria, shiftDay: DAY }))).toHaveLength(1);
  });
});

describe('T-659 S3 - the audited photo view', () => {
  async function withPhoto(hint: string) {
    const fx = await fixture(hint);
    const storage = inMemoryDriver();
    const e = flaggedOf(fx, { hasPhoto: true });
    await storage.put({ path: punchPhotoIntakePath(fx.terminal.id, e.clientPunchId), bytes: JPEG, contentType: 'image/jpeg' });
    await ingest(fx, [e], storage);
    const row = await faceRowFor(e.clientPunchId);
    return { fx, fileId: row.photo_file_id!, row };
  }

  it('a manager of that store opens it through a 60-second link, and EVERY view is audited without a path in it', async () => {
    // mutant: the view is not audited / the link lasts the 300-second default
    const { fx, fileId, row } = await withPhoto('view');
    const grant = await asOrg(fx.orgId, (tx) => authorizeFileRead(tx, fx.manager2, { fileId, expiresInSeconds: 600 }));
    expect(grant.expiresInSeconds).toBe(PUNCH_PHOTO_LINK_SECONDS);
    expect(grant.contentType).toBe('image/jpeg');
    await asOrg(fx.orgId, (tx) => authorizeFileRead(tx, fx.manager2, { fileId }));
    const views = await auditRows(fx.orgId, 'attendance.punch_photo_viewed');
    expect(views).toHaveLength(2);
    expect(views.every((v) => v.entity_id === row.id && v.actor_person_id === fx.manager2.personId)).toBe(true);
    expect(JSON.stringify(views)).not.toMatch(/punch-photos|orgs\/|\.jpg|memory:/);
    expect(JSON.stringify(views)).not.toContain(fileId);
  });

  it('a plain staffer, another store\'s manager and the person in the photo get the SAME not-found as a missing id, and the attempt is audited', async () => {
    // mutant: the refusal is not audited / the person in the photo may open it / `can` is not checked at the punch's store
    const { fx, fileId } = await withPhoto('view-refused');
    const refuse = (who: Actor) => asOrg(fx.orgId, (tx) => authorizeFileRead(tx, who, { fileId }));
    await expect(refuse(fx.plain)).rejects.toBeInstanceOf(FileNotFoundError);
    await expect(refuse(fx.managerB)).rejects.toBeInstanceOf(FileNotFoundError);
    await expect(refuse(actor(fx.orgId, fx.mariaId))).rejects.toBeInstanceOf(FileNotFoundError);
    await expect(asOrg(fx.orgId, (tx) => authorizeFileRead(tx, fx.manager2, { fileId: '00000000-0000-4000-8000-000000000000' }))).rejects.toBeInstanceOf(FileNotFoundError);
    expect(await auditRows(fx.orgId, 'attendance.punch_photo_view_refused')).toHaveLength(3);
    expect(await auditRows(fx.orgId, 'attendance.punch_photo_viewed')).toHaveLength(0);
  });
});

describe('T-659 S3 - the photo of a manager own clock-in', () => {
  it('the person in the photo may not open it even when they HOLD the capability; another manager may', async () => {
    // mutant: the own-photo refusal is removed (Maria in the other test has no capability, so only a manager's own photo proves this line)
    const fx = await fixture('view-own');
    const storage = inMemoryDriver();
    // S4 M7: no consent, no photo kept - the manager must have agreed to the notice for the picture of their own clock-in to be stored at all
    await asOrg(fx.orgId, (tx) => acknowledgeFaceNotice(tx, fx.admin, { employmentId: fx.empManager, passcode: '112233' }));
    const e = flaggedOf(fx, { facePasscode: '112233', hasPhoto: true });
    await storage.put({ path: punchPhotoIntakePath(fx.terminal.id, e.clientPunchId), bytes: JPEG, contentType: 'image/jpeg' });
    await ingest(fx, [e], storage);
    const fileId = (await faceRowFor(e.clientPunchId)).photo_file_id!;
    await expect(asOrg(fx.orgId, (tx) => authorizeFileRead(tx, fx.manager, { fileId }))).rejects.toBeInstanceOf(FileNotFoundError);
    const grant = await asOrg(fx.orgId, (tx) => authorizeFileRead(tx, fx.manager2, { fileId }));
    expect(grant.expiresInSeconds).toBe(PUNCH_PHOTO_LINK_SECONDS);
  });
});

describe('T-659 S3 - retention', () => {
  it('deletes the photo object, its stored-file row and the face row (embedding included) on day 91, and keeps day 90 and day 89', async () => {
    // mutant: the cut is <= instead of < / the object is not removed / the face row is kept
    const fx = await fixture('purge');
    const storage = inMemoryDriver();
    const events = [0, 1, 2].map((i) => flaggedOf(fx, { hasPhoto: true, occurredAt: at(9 + i) }));
    for (const e of events) await storage.put({ path: punchPhotoIntakePath(fx.terminal.id, e.clientPunchId), bytes: JPEG, contentType: 'image/jpeg' });
    await ingest(fx, events, storage);
    const today = toBusinessDate();
    const rows = await Promise.all(events.map((e) => faceRowFor(e.clientPunchId)));
    const dueDays = [addDays(parseBusinessDate(today), -1), today, addDays(parseBusinessDate(today), 1)]; // day 91, day 90, day 89 of a 90-day rule
    for (let i = 0; i < 3; i++) await sql`update attendance_punch_faces set purge_after = ${dueDays[i]!}::date where id = ${rows[i]!.id}`;
    const paths = await Promise.all(rows.map(async (r) => (await sql<{ storage_path: string }[]>`select storage_path from stored_files where id = ${r.photo_file_id}`)[0]!.storage_path));
    expect([...storage.files.keys()].filter((k) => k.startsWith('orgs/'))).toHaveLength(3);

    const res = await purgeFacePhotos(fx.orgId, { today, storage });
    expect(res).toMatchObject({ rows: 1, strays: 0, objects: 1 });
    expect(res.failed).toEqual([]);
    expect(storage.files.has(paths[0]!)).toBe(false);
    expect(storage.files.has(paths[1]!)).toBe(true);
    expect(storage.files.has(paths[2]!)).toBe(true);
    const left = await sql<{ id: string }[]>`select id from attendance_punch_faces where org_id = ${fx.orgId}`;
    expect(left.map((l) => l.id).sort()).toEqual([rows[1]!.id, rows[2]!.id].sort());
    expect((await sql`select 1 from stored_files where id = ${rows[0]!.photo_file_id}`)).toHaveLength(0);
    // the punch itself stays: only the biometric goes
    expect((await sql`select 1 from attendance_punches where client_punch_id = ${events[0]!.clientPunchId}`)).toHaveLength(1);
    const audits = await auditRows(fx.orgId, 'attendance.face_photos_purged');
    expect(audits).toHaveLength(1);
    expect(audits[0]!.after).toMatchObject({ rows: 1, strays: 0 });
    expect(audits[0]!.actor_person_id).toBeNull();
    // day 90 goes the next day
    const next = await purgeFacePhotos(fx.orgId, { today: addDays(parseBusinessDate(today), 1), storage });
    expect(next.rows).toBe(1);
  });

  it('also removes a punch photo nothing references any more (a revocation wipes the link, which would strand the bytes)', async () => {
    const fx = await fixture('stray');
    const storage = inMemoryDriver();
    const e = flaggedOf(fx, { hasPhoto: true });
    await storage.put({ path: punchPhotoIntakePath(fx.terminal.id, e.clientPunchId), bytes: JPEG, contentType: 'image/jpeg' });
    await ingest(fx, [e], storage);
    const row = await faceRowFor(e.clientPunchId);
    await asOrg(fx.orgId, (tx) => revokeFace(tx, fx.manager, { employmentId: fx.empMaria, reason: 'Left the company' }));
    expect((await faceRowFor(e.clientPunchId)).photo_file_id).toBeNull();
    // a photo mid-ingest is never taken: nothing happens until the file is a day old
    expect((await purgeFacePhotos(fx.orgId, { storage })).strays).toBe(0);
    await sql`update stored_files set uploaded_at = now() - interval '2 days' where org_id = ${fx.orgId} and purpose = 'punch_photo'`;
    const res = await purgeFacePhotos(fx.orgId, { storage });
    expect(res.strays).toBe(1);
    expect([...storage.files.keys()].filter((k) => k.startsWith('orgs/'))).toHaveLength(0);
    void row;
  });

  it('a failed object removal is reported, never silent, and the row STAYS for the next run (S4 M5: the object goes first)', async () => {
    const fx = await fixture('purge-fail');
    const storage = inMemoryDriver();
    const e = flaggedOf(fx, { hasPhoto: true });
    await storage.put({ path: punchPhotoIntakePath(fx.terminal.id, e.clientPunchId), bytes: JPEG, contentType: 'image/jpeg' });
    await ingest(fx, [e], storage);
    const row = await faceRowFor(e.clientPunchId);
    await sql`update attendance_punch_faces set purge_after = ${addDays(parseBusinessDate(toBusinessDate()), -1)}::date where id = ${row.id}`;
    const broken = { ...storage, remove: async () => { throw new Error('bucket unreachable'); } };
    const res = await purgeFacePhotos(fx.orgId, { storage: broken });
    expect(res.rows).toBe(0);
    expect(res.failed).toHaveLength(1);
    expect(res.failed[0]!.error).toMatch(/bucket unreachable/);
    expect((await faceRowFor(e.clientPunchId)).id).toBe(row.id);
  });
});

describe('T-659 S3 - the clock-mode switch', () => {
  it('switches a store to the camera as a new policy version from the next shift day, audited; the other store is untouched', async () => {
    // mutant: the audit row is not written / the switch edits the live row in place
    const fx = await fixture('mode');
    const before = await sql<{ clock_mode: string }[]>`select clock_mode from store_attendance_config where store_id = ${fx.storeId} and superseded_at is null`;
    expect(before[0]!.clock_mode).toBe('scanner');
    const r = await asOrg(fx.orgId, (tx) => setClockMode(tx, fx.admin, { storeId: fx.storeId, mode: 'face' }));
    expect(r.mode).toBe('face');
    const live = await sql<{ clock_mode: string; effective_from: string }[]>`select clock_mode, effective_from::text from store_attendance_config where store_id = ${fx.storeId} and superseded_at is null`;
    expect(live).toHaveLength(1);
    expect(live[0]!.clock_mode).toBe('face');
    expect(live[0]!.effective_from).toBe(r.effectiveFrom);
    expect((await sql`select 1 from store_attendance_config where store_id = ${fx.storeId}`).length).toBe(2); // history kept
    const other = await sql<{ clock_mode: string }[]>`select clock_mode from store_attendance_config where store_id = ${fx.storeBId} and superseded_at is null`;
    expect(other[0]!.clock_mode).toBe('scanner');
    const audits = await auditRows(fx.orgId, 'attendance.clock_mode_changed');
    expect(audits).toHaveLength(1);
    expect(audits[0]!.after).toMatchObject({ mode: 'face' });
    // the switch back, and "already in that mode" is a sentence
    await expect(asOrg(fx.orgId, (tx) => setClockMode(tx, fx.admin, { storeId: fx.storeId, mode: 'face' }))).rejects.toMatchObject({ userMessage: expect.stringMatching(/already uses the camera/) });
  });

  it('needs manage_store_settings at that store; the list leaves out stores the viewer may not change', async () => {
    const fx = await fixture('mode-auth');
    await expect(asOrg(fx.orgId, (tx) => setClockMode(tx, fx.plain, { storeId: fx.storeId, mode: 'face' }))).rejects.toBeInstanceOf(AuthorizationError);
    await expect(asOrg(fx.orgId, (tx) => setClockMode(tx, fx.managerB, { storeId: fx.storeId, mode: 'face' }))).rejects.toBeInstanceOf(AuthorizationError);
    const stores = [{ id: fx.storeId, name: 'A' }, { id: fx.storeBId, name: 'B' }];
    const mine = await asOrg(fx.orgId, (tx) => listClockModes(tx, fx.managerB, stores));
    expect(mine.map((m) => m.storeId)).toEqual([fx.storeBId]);
    const all = await asOrg(fx.orgId, (tx) => listClockModes(tx, fx.admin, stores));
    expect(all).toHaveLength(2);
  });

  it('a person without the capability gets the authorization refusal even when the store is ALREADY in that mode (no sentence that says how the store is set)', async () => {
    // mutant: the switch's own authorize call is removed (supersedeConfig authorizes too, so only this ordering shows it)
    const fx = await fixture('mode-order');
    await expect(asOrg(fx.orgId, (tx) => setClockMode(tx, fx.plain, { storeId: fx.storeId, mode: 'scanner' }))).rejects.toBeInstanceOf(AuthorizationError);
  });

  it('an unknown mode is refused before anything is written', async () => {
    const fx = await fixture('mode-bad');
    await expect(asOrg(fx.orgId, (tx) => setClockMode(tx, fx.admin, { storeId: fx.storeId, mode: 'iris' as never }))).rejects.toMatchObject({ userMessage: expect.stringMatching(/scanner or the camera/) });
  });
});

describe('T-659 S3 - the trial report', () => {
  it('counts per store per week: punches, matched, needing a check, overrides, median seconds; counts only', async () => {
    // mutant: an override is counted as matched / the median reads the wrong clock
    const fx = await fixture('trial');
    // S4 fix pass: the server nonce is a v2 nonce, so the trial reads the gap from its issue time (3 s before the capture) and NOT the camera-step gap (9 s here).
    const done = Date.now();
    const timing = { challengeStartedAt: done - 9000, challengeCompletedAt: done };
    const events = [
      faceEvent(fx, { occurredAt: at(9), ...timing }),
      faceEvent(fx, { occurredAt: at(10), ...timing }),
      flaggedOf(fx, { occurredAt: at(11), ...timing }),
      faceEvent(fx, { faceEmbedding: undefined, overridePasscode: '112233', occurredAt: at(12) }),
    ];
    await ingest(fx, events);
    const stores = [{ id: fx.storeId, name: 'Lipa' }, { id: fx.storeBId, name: 'Malvar' }];
    const rows = await asOrg(fx.orgId, (tx) => faceTrialReport(tx, fx.admin, { stores }));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ storeName: 'Lipa', punches: 4, matched: 2, flagged: 1, overrides: 1 });
    expect(rows[0]!.medianSeconds).toBeGreaterThan(2.5);
    expect(rows[0]!.medianSeconds).toBeLessThan(4);
    expect(JSON.stringify(rows)).not.toMatch(/Maria|score|embedding|personId/i);
  });

  it('leaves out a store the viewer may not read, and says nothing for a store with no camera punch', async () => {
    const fx = await fixture('trial-scope');
    await ingest(fx, [faceEvent(fx)]);
    const stores = [{ id: fx.storeId, name: 'Lipa' }];
    expect(await asOrg(fx.orgId, (tx) => faceTrialReport(tx, fx.managerB, { stores }))).toEqual([]);
    expect(await asOrg(fx.orgId, (tx) => faceTrialReport(tx, fx.plain, { stores }))).toEqual([]);
    const empty = await asOrg(fx.orgId, (tx) => faceTrialReport(tx, fx.admin, { stores: [{ id: fx.storeBId, name: 'Malvar' }] }));
    expect(empty).toEqual([]);
  });
});
