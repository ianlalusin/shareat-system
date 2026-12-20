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
 * T-659 S2 - the clock tablet's face path on the server: "who is this", the face punch the ingestor records, the photo, the override. Spec: C:\shareat\659-spec.md.
 * Each test names the mutant that turns it red (listed in the slice report).
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - name must contain "_test".`);

import { APP_ROLE, transaction, type Tx } from '@shareat/db';
import { AuthenticationError, CLOCK_PASSCODE_PAUSED, CLOCK_PASSCODE_REFUSED, hashPin, issueFaceChallengeNonce, pinLookupHash, resolveClockTerminal, type Actor } from '@shareat/auth';
import {
  ENROLMENT_CAPTURES,
  EMBEDDING_DIM,
  acknowledgeFaceNotice,
  activateTerminal,
  beginFaceClock,
  createEmployment,
  enrolFace,
  inMemoryDriver,
  ingestEvents,
  provisionTerminal,
  publishFaceNotice,
  punchPhotoIntakePath,
  punchPhotoPath,
  seedAttendanceConfig,
  seedCanonicalPositions,
  setBusinessRule,
  shiftDayRange,
  toShiftDay,
  type FaceCapture,
  type TerminalIdentityDriver,
} from '@shareat/domain';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

void ENROLMENT_CAPTURES;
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
// T-659 S4: the ingestor DECODES the photo now, so the fixture is a real (small) JPEG.
const JPEG = new Uint8Array(jpegJs.encode({ data: Buffer.alloc(32 * 32 * 4, 150), width: 32, height: 32 }, 80).data);

const DAY = toShiftDay(new Date(Date.now() - 24 * 3_600_000));
const DAY_START = shiftDayRange(DAY).start.getTime();
const at = (hour: number, minute = 0) => DAY_START + (((((hour - 5) % 24) + 24) % 24) * 60 + minute) * 60_000;

async function fixture(hint: string) {
  const code = uid(`fc-${hint}`);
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
  // The manager and the plain staffer both hold an open job here, so the ONLY thing that separates them is the capability (otherwise the passcode door refuses the plain one first and the capability check is never reached).
  await asOrg(orgId, (tx) => createEmployment(tx, admin, { storeId: store!.id, personId: managerId, employmentStatus: 'regular', startedOn: '2026-01-05' }));
  await asOrg(orgId, (tx) => createEmployment(tx, admin, { storeId: store!.id, personId: plainId, employmentStatus: 'regular', startedOn: '2026-01-05' }));
  await setPin(maria!.id, '246810');
  await setPin(ana!.id, '135791');
  await setPin(managerId, '112233');
  await setPin(plainId, '998877');
  await asOrg(orgId, (tx) => publishFaceNotice(tx, admin, { body: 'Test notice, version one.' }));
  const manager = actor(orgId, managerId);
  const { terminal } = await asOrg(orgId, (tx) => provisionTerminal(tx, admin, idDriver, { storeId: store!.id, label: 'Counter' }));
  await asOrg(orgId, (tx) => activateTerminal(tx, { terminalId: terminal.id }));
  const enrol = async (employmentId: string, passcode: string, seed: number) => {
    await asOrg(orgId, (tx) => acknowledgeFaceNotice(tx, manager, { employmentId, passcode }));
    await asOrg(orgId, (tx) => enrolFace(tx, manager, { employmentId, captures: threeOf(seed) }));
  };
  return { orgId, storeId: store!.id, admin, manager, terminal, mariaId: maria!.id, anaId: ana!.id, empMaria: empMaria.id, empAna: empAna.id, enrol };
}
type Fx = Awaited<ReturnType<typeof fixture>>;

/** A face punch as the tablet files it. */
const faceEventBase = (fx: Fx, over: Record<string, unknown> = {}) => {
  const kind = 'blink';
  const passcode = typeof over.facePasscode === 'string' ? over.facePasscode : '246810';
  const personId = passcode === '135791' ? fx.anaId : fx.mariaId;
  return {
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
    challengeKind: kind,
    challengeNonce: issueFaceChallengeNonce({ orgId: fx.orgId, terminalId: fx.terminal.id, personId, passcode, kind, issuedAtMs: Date.now() - 3000 }),
    challengeStartedAt: at(14) - 3000,
    challengeCompletedAt: at(14),
    ...over,
  };
};
// T-761: the Employee ID each fixture PIN belongs to (the fixture hires Maria, Ana, the manager and the plain staffer in that order: staff numbers 1 to 4). Relay events here are sealed WITHOUT an ID on purpose: they exercise the legacy PIN-only path, which slice 4 removes.
const ID_OF_PIN: Record<string, string> = { '246810': '1', '135791': '2', '112233': '3', '998877': '4' };
const faceEvent = (fx: Fx, over: Record<string, unknown> = {}) => {
  const e = faceEventBase(fx, over);
  const pin = String((e as Record<string, unknown>).facePasscode);
  const manager = (e as Record<string, unknown>).overridePasscode;
  return { ...e, employeeId: String(over.employeeId ?? ID_OF_PIN[pin] ?? '1'), ...(typeof manager === 'string' ? { overrideEmployeeId: String(over.overrideEmployeeId ?? ID_OF_PIN[manager] ?? '3') } : {}) };
};
/** The ONLINE route's way in (S4): the secrets are in the request, the server clock saw the nonce come back. */
const ingest = (fx: Fx, events: unknown[], storage = inMemoryDriver()) => asOrg(fx.orgId, (tx) => ingestEvents(tx, events, { storage, faceVia: 'online' }));
/** The OFFLINE relay's way in (S4): the tablet sealed the secrets; the document in Firestore holds ciphertext only. */
let sealKeys: { privateKeyPkcs8: string; publicKeySpki: string } | null = null;
const sealKey = async () => (sealKeys ??= await generateSealKeyPair());
const SEALED_KEYS = ['facePasscode', 'overridePasscode', 'employeeId', 'overrideEmployeeId', 'faceEmbedding', 'faceQuality', 'challengeKind', 'challengeNonce', 'challengeStartedAt', 'challengeCompletedAt'];
async function seal(e: Record<string, unknown>): Promise<Record<string, unknown>> {
  const secrets: Record<string, unknown> = {};
  const doc: Record<string, unknown> = { ...e };
  for (const k of SEALED_KEYS) if (doc[k] !== undefined) {
    secrets[k] = doc[k];
    delete doc[k];
  }
  const k = await sealKey();
  // Every sealed blob carries the Employee ID and the punch's own id, in/out and time.
  Object.assign(secrets, { sealedClientPunchId: e.clientPunchId, sealedIntent: e.assertedIntent, sealedOccurredAt: e.occurredAt });
  doc.faceCipher = await sealSecrets(k.publicKeySpki, { clientPunchId: String(e.clientPunchId), deviceId: String(e.deviceId), occurredAt: Number(e.occurredAt) }, secrets);
  return doc;
}
const relay = async (fx: Fx, events: Record<string, unknown>[], storage = inMemoryDriver()) => {
  const k = await sealKey();
  const docs = await Promise.all(events.map(seal));
  return asOrg(fx.orgId, (tx) => ingestEvents(tx, docs, { storage, faceVia: 'relay', faceSealPrivateKey: k.privateKeyPkcs8 }));
};
const punchesOf = (orgId: string) => sql<{ id: string; client_punch_id: string; method: string; person_id: string }[]>`select id, client_punch_id, method, person_id from attendance_punches where org_id = ${orgId}`;
const facesOf = (orgId: string) =>
  sql<{ verdict: string; person_id: string; nonce_source: string | null; reviewed_by: string | null; review_outcome: string | null; photo_file_id: string | null; has_embedding: boolean; best_score: string | null }[]>`
    select verdict, person_id, nonce_source, reviewed_by, review_outcome, photo_file_id, embedding is not null as has_embedding, best_score from attendance_punch_faces where org_id = ${orgId}`;
const quarantineOf = (orgId: string) => sql<{ reason_code: string; raw_event: Record<string, unknown> }[]>`select reason_code, raw_event from inbox_quarantine where org_id = ${orgId}`;

describe('T-659 S2 - a face punch on the server', () => {
  it('a WRONG passcode records nothing: online it is refused to the person (nothing parked); offline it is quarantined without the passcode or the face data', async () => {
    // mutant: the face path records the punch before (or without) checking the passcode -> a punch row appears
    const fx = await fixture('wrongpin');
    await fx.enrol(fx.empMaria, '246810', FACE_MARIA);
    const online = faceEvent(fx, { facePasscode: '000001' });
    const r1 = await ingest(fx, [online]);
    // (the short wait after a wrong try is its own tested rule; the offline try below is a different punch made later)
    await sql`update pin_attempt_throttle set locked_until = null where store_id = ${fx.storeId} and staff_code like 'PINDAY-%'`;
    expect(r1.ingested).toBe(0);
    expect(r1.quarantined).toBe(0);
    expect(Object.keys(r1.refused)).toEqual([online.clientPunchId]);
    expect(await punchesOf(fx.orgId)).toHaveLength(0);
    expect(await quarantineOf(fx.orgId)).toHaveLength(0);
    const e = faceEvent(fx, { facePasscode: '000003' });
    const r = await relay(fx, [e]);
    expect(r.quarantined).toBe(1);
    expect(r.ingested).toBe(0);
    expect(await punchesOf(fx.orgId)).toHaveLength(0);
    expect(await facesOf(fx.orgId)).toHaveLength(0);
    const q = await quarantineOf(fx.orgId);
    expect(q).toHaveLength(1);
    expect(q[0]!.reason_code).toBe('unknown_credential');
    // mutant: the quarantine stores the raw event -> the six digits (and the embedding, and the sealed blob) sit in the table
    expect(JSON.stringify(q[0]!.raw_event)).not.toContain('000003');
    for (const k of ['faceEmbedding', 'facePasscode', 'faceCipher']) expect(q[0]!.raw_event).not.toHaveProperty(k);
  });

  it('the right passcode and the same face is MATCHED; the verdict word is reported back, never a score', async () => {
    const fx = await fixture('match');
    await fx.enrol(fx.empMaria, '246810', FACE_MARIA);
    const e = faceEvent(fx);
    const r = await ingest(fx, [e]);
    expect(r.ingested).toBe(1);
    expect(r.faceVerdicts[e.clientPunchId]).toBe('matched');
    expect(JSON.stringify(r)).not.toMatch(/best_?score|bestScore/i);
    const [row] = await facesOf(fx.orgId);
    expect(row!.verdict).toBe('matched');
    expect(row!.person_id).toBe(fx.mariaId);
    const [p] = await punchesOf(fx.orgId);
    expect(p!.method).toBe('face');
  });

  it('the right passcode but a face that does not match records a FLAGGED punch: never blocked', async () => {
    // mutant: a low score throws / quarantines instead of flagging -> no punch row
    const fx = await fixture('flag');
    await fx.enrol(fx.empMaria, '246810', FACE_MARIA);
    const e = faceEvent(fx, { faceEmbedding: vec(FACE_ANA, 5, 0.1) });
    const r = await ingest(fx, [e]);
    expect(r.ingested).toBe(1);
    expect(r.faceVerdicts[e.clientPunchId]).toBe('flagged');
    expect(await punchesOf(fx.orgId)).toHaveLength(1);
    expect((await facesOf(fx.orgId))[0]!.verdict).toBe('flagged');
  });

  it('someone with no enrolled face, or no face found, is recorded and flagged (never blocked)', async () => {
    const fx = await fixture('noface');
    // Ana is not enrolled: no templates -> flagged; Maria sends no embedding at all -> no_face
    await fx.enrol(fx.empMaria, '246810', FACE_MARIA);
    const a = faceEvent(fx, { facePasscode: '135791', faceEmbedding: vec(FACE_ANA, 5, 0.1), occurredAt: at(14, 5) });
    const b = faceEvent(fx, { faceEmbedding: undefined, occurredAt: at(15) });
    const r = await ingest(fx, [a, b]);
    expect(r.ingested).toBe(2);
    expect(r.faceVerdicts[a.clientPunchId]).toBe('flagged');
    expect(r.faceVerdicts[b.clientPunchId]).toBe('no_face');
  });

  it('1:1 only: ANOTHER person\'s template never matches (Ana types her passcode with Maria\'s face)', async () => {
    // mutant: verifyFacePunch searches every person's templates -> Maria's face would match for Ana
    const fx = await fixture('onetoone');
    await fx.enrol(fx.empMaria, '246810', FACE_MARIA);
    await fx.enrol(fx.empAna, '135791', FACE_ANA);
    const e = faceEvent(fx, { facePasscode: '135791', faceEmbedding: vec(FACE_MARIA, 7, 0.1) });
    const r = await ingest(fx, [e]);
    expect(r.faceVerdicts[e.clientPunchId]).toBe('flagged');
    expect((await facesOf(fx.orgId))[0]!.person_id).toBe(fx.anaId);
  });

  it('an OFFLINE punch made hours ago is recorded on its own shift day, and NEVER matched (S4: no server-seen challenge): it is held for a manager', async () => {
    // mutant: the relay path earns 'matched' -> a replayed or forged offline payload passes as a verified face
    const fx = await fixture('offline');
    await fx.enrol(fx.empMaria, '246810', FACE_MARIA);
    const good = faceEvent(fx, { occurredAt: at(9) });
    const bad = faceEvent(fx, { occurredAt: at(10), faceEmbedding: vec(FACE_ANA, 5, 0.1) });
    const r = await relay(fx, [good, bad]);
    expect(r.ingested).toBe(2);
    expect(r.faceVerdicts[good.clientPunchId as string]).toBe('flagged');
    expect(r.faceVerdicts[bad.clientPunchId as string]).toBe('flagged');
    const rows = await sql<{ shift_day: string }[]>`select shift_day::text from attendance_punches where org_id = ${fx.orgId}`;
    expect(rows.every((x) => x.shift_day === DAY)).toBe(true);
  });

  it('is idempotent on clientPunchId, photo included: a replay adds no punch, no row, no second photo, and does not charge the throttle', async () => {
    // mutant: the replay check comes after the passcode check / the photo is stored again
    const fx = await fixture('idem');
    await fx.enrol(fx.empMaria, '246810', FACE_MARIA);
    const storage = inMemoryDriver();
    const e = faceEvent(fx, { hasPhoto: true });
    await storage.put({ path: punchPhotoIntakePath(fx.terminal.id, e.clientPunchId), bytes: JPEG, contentType: 'image/jpeg' });
    const first = await ingest(fx, [e], storage);
    expect(first.ingested).toBe(1);
    const missesBefore = (await sql`select coalesce(sum(fail_count), 0)::int as n from pin_attempt_throttle where org_id = ${fx.orgId}`)[0]!.n;
    const again = await ingest(fx, [e], storage);
    expect(again.alreadyProcessed).toBe(1);
    expect(again.ingested).toBe(0);
    expect(await punchesOf(fx.orgId)).toHaveLength(1);
    expect(await facesOf(fx.orgId)).toHaveLength(1);
    expect((await sql`select count(*)::int as n from stored_files where org_id = ${fx.orgId} and purpose = 'punch_photo'`)[0]!.n).toBe(1);
    // a replay with a WRONG passcode in the body is still a replay: it must not be re-verified (a re-delivery never charges the throttle)
    const replayWrong = { ...e, facePasscode: '000002' };
    const third = await ingest(fx, [replayWrong], storage);
    expect(third.alreadyProcessed).toBe(1);
    expect((await sql`select coalesce(sum(fail_count), 0)::int as n from pin_attempt_throttle where org_id = ${fx.orgId}`)[0]!.n).toBe(missesBefore);
  });

  it('the photo is taken from the INTAKE path derived from the terminal, moved to the org path, and linked to the punch-face row', async () => {
    // mutant: the ingestor trusts a path the event names / leaves the photo in the terminal-writable place
    const fx = await fixture('photo');
    await fx.enrol(fx.empMaria, '246810', FACE_MARIA);
    const storage = inMemoryDriver();
    const e = faceEvent(fx, { hasPhoto: true, photoPath: 'orgs/other/secret.jpg' });
    await storage.put({ path: punchPhotoIntakePath(fx.terminal.id, e.clientPunchId), bytes: JPEG, contentType: 'image/jpeg' });
    await storage.put({ path: 'orgs/other/secret.jpg', bytes: new Uint8Array([0xff, 0xd8, 0xff, 9]), contentType: 'image/jpeg' });
    await ingest(fx, [e], storage);
    const [face] = await facesOf(fx.orgId);
    expect(face!.photo_file_id).not.toBeNull();
    const [file] = await sql<{ storage_path: string; purpose: string; linked_to: string | null; uploaded_by: string; byte_size: number }[]>`
      select storage_path, purpose, linked_to, uploaded_by, byte_size from stored_files where id = ${face!.photo_file_id}`;
    expect(file!.storage_path).toBe(punchPhotoPath(fx.orgId, fx.terminal.id, e.clientPunchId));
    expect(file!.purpose).toBe('punch_photo');
    expect(file!.uploaded_by).toBe(fx.mariaId);
    expect(file!.linked_to).not.toBeNull();
    expect(storage.files.has(punchPhotoPath(fx.orgId, fx.terminal.id, e.clientPunchId))).toBe(true);
    expect(storage.files.has(punchPhotoIntakePath(fx.terminal.id, e.clientPunchId))).toBe(false);
    expect(storage.files.has('orgs/other/secret.jpg')).toBe(true); // never touched
  });

  it('a missing or non-JPEG photo never blocks the punch', async () => {
    const fx = await fixture('badphoto');
    await fx.enrol(fx.empMaria, '246810', FACE_MARIA);
    const storage = inMemoryDriver();
    const missing = faceEvent(fx, { hasPhoto: true, occurredAt: at(9) });
    const notJpeg = faceEvent(fx, { hasPhoto: true, occurredAt: at(10) });
    await storage.put({ path: punchPhotoIntakePath(fx.terminal.id, notJpeg.clientPunchId), bytes: new Uint8Array([1, 2, 3, 4, 5]), contentType: 'image/jpeg' });
    const r = await ingest(fx, [missing, notJpeg], storage);
    expect(r.ingested).toBe(2);
    expect((await facesOf(fx.orgId)).every((f) => f.photo_file_id === null)).toBe(true);
    expect(storage.files.has(punchPhotoIntakePath(fx.terminal.id, notJpeg.clientPunchId))).toBe(false); // the bad object is removed
  });

  it('the nonce is "server" only when this server signed it for this terminal and this challenge kind', async () => {
    // mutant: nonceSource is 'server' whenever a nonce is present
    const fx = await fixture('nonce');
    await fx.enrol(fx.empMaria, '246810', FACE_MARIA);
    const forged = faceEvent(fx, { challengeNonce: 'v1.blink.1.abc.AAAA', occurredAt: at(9) });
    const wrongKind = faceEvent(fx, { challengeKind: 'smile', occurredAt: at(10) });
    const local = faceEvent(fx, { challengeNonce: 'local.blink.1.x', occurredAt: at(11) });
    const server = faceEvent(fx, { occurredAt: at(12) });
    await ingest(fx, [forged, wrongKind, local, server]);
    const rows = await sql<{ client_punch_id: string; nonce_source: string | null }[]>`
      select p.client_punch_id, f.nonce_source from attendance_punch_faces f join attendance_punches p on p.id = f.punch_id where f.org_id = ${fx.orgId}`;
    const by = Object.fromEntries(rows.map((r) => [r.client_punch_id, r.nonce_source]));
    expect(by[forged.clientPunchId]).toBe('terminal');
    expect(by[wrongKind.clientPunchId]).toBe('terminal');
    expect(by[local.clientPunchId]).toBe('terminal');
    expect(by[server.clientPunchId]).toBe('server');
  });

  it('a face with NO challenge on record is never "matched" (it was not liveness-checked)', async () => {
    const fx = await fixture('nochal');
    await fx.enrol(fx.empMaria, '246810', FACE_MARIA);
    const e = faceEvent(fx, { challengeKind: undefined, challengeNonce: undefined });
    const r = await ingest(fx, [e]);
    expect(r.faceVerdicts[e.clientPunchId]).toBe('flagged');
  });

  it('a malformed face event (passcode not six digits, embedding not a list) is quarantined as malformed', async () => {
    const fx = await fixture('malformed');
    const r = await ingest(fx, [faceEvent(fx, { facePasscode: '12' }), faceEvent(fx, { faceEmbedding: 'nope' })]);
    expect(r.byReason.malformed).toBe(2);
    expect(await punchesOf(fx.orgId)).toHaveLength(0);
  });

  it('a face punch is refused when the store has switched face clock-in off', async () => {
    const fx = await fixture('faceoff');
    await fx.enrol(fx.empMaria, '246810', FACE_MARIA);
    await sql.begin(async (t) => {
      await t`alter table store_attendance_config disable trigger store_attendance_config_immutable`;
      await t`update store_attendance_config set credential_face = false where store_id = ${fx.storeId}`;
      await t`alter table store_attendance_config enable always trigger store_attendance_config_immutable`;
    });
    const r = await ingest(fx, [faceEvent(fx)]);
    expect(r.byReason.method_disabled).toBe(1);
  });
});

describe('T-659 S2 - the manager override', () => {
  it('a manager typing their own passcode records an OVERRIDE, born approved by them', async () => {
    const fx = await fixture('override');
    const e = faceEvent(fx, { faceEmbedding: undefined, challengeKind: undefined, challengeNonce: undefined, overridePasscode: '112233' });
    const r = await ingest(fx, [e]);
    expect(r.faceVerdicts[e.clientPunchId]).toBe('override');
    const [row] = await facesOf(fx.orgId);
    expect(row!.verdict).toBe('override');
    expect(row!.reviewed_by).toBe(fx.manager.personId);
    expect(row!.review_outcome).toBe('approved');
    expect(row!.has_embedding).toBe(false);
  });

  it('an override needs the approver capability: a passcode of someone WITHOUT manage_attendance records nothing', async () => {
    // mutant: any valid passcode approves
    const fx = await fixture('override-cap');
    const e = faceEvent(fx, { faceEmbedding: undefined, overridePasscode: '998877' });
    const r = await ingest(fx, [e]);
    expect(Object.keys(r.refused)).toEqual([e.clientPunchId]);
    expect(await punchesOf(fx.orgId)).toHaveLength(0);
  });

  it('a wrong manager passcode, or a person approving their OWN clock-in, records nothing', async () => {
    const fx = await fixture('override-bad');
    const wrong = faceEvent(fx, { faceEmbedding: undefined, overridePasscode: '121212', occurredAt: at(9) });
    // The MANAGER (who does hold the capability) clocks themself in and types their own code as the approver: refused all the same.
    // mutant: the self-approval check is removed -> this punch is recorded, because the manager passes the capability check
    const self = faceEvent(fx, { facePasscode: '112233', faceEmbedding: undefined, overridePasscode: '112233', occurredAt: at(10) });
    const r = await ingest(fx, [wrong, self]);
    expect(Object.keys(r.refused)).toHaveLength(2);
    expect(await punchesOf(fx.orgId)).toHaveLength(0);
  });
});

describe('T-659 S2 - "who is this" (the online step) and the passcode throttle', () => {
  it('answers the first name, the employment id (NEVER the staff code) and a signed one-step challenge; never a photo or a score', async () => {
    const fx = await fixture('begin');
    await fx.enrol(fx.empMaria, '246810', FACE_MARIA);
    const res = await beginFaceClock({ terminalId: fx.terminal.id, storeId: fx.storeId, employeeId: '1', passcode: '246810' });
    expect(res.firstName).toBe('Maria');
    expect(res.enrolled).toBe(true);
    expect(res.employmentId).toBe(fx.empMaria);
    expect(['blink', 'turn_left', 'turn_right', 'smile']).toContain(res.challenge.kind);
    expect(res.challenge.seconds).toBe(8); // the registry default, read through the rules door
    expect(res.challenge.nonce.startsWith('v2.')).toBe(true);
    // mutant: staffCode is put back in the answer
    expect(Object.keys(res).sort()).toEqual(['challenge', 'employmentId', 'enrolled', 'firstName']);
    expect(JSON.stringify(res)).not.toMatch(/staff/i);
  });

  it('says enrolled = false for someone with no enrolled face', async () => {
    const fx = await fixture('begin-ne');
    const res = await beginFaceClock({ terminalId: fx.terminal.id, storeId: fx.storeId, employeeId: '2', passcode: '135791' });
    expect(res.enrolled).toBe(false);
  });

  it('reads the challenge time through the rules door (a changed rule changes the answer)', async () => {
    // mutant: a literal 8 in beginFaceClock
    const fx = await fixture('begin-rule');
    await asOrg(fx.orgId, (tx) => setBusinessRule(tx, fx.admin, { key: 'attendance.face_challenge_seconds', value: '12', effectiveFrom: toBusinessDate(), reason: 'test' }));
    const res = await beginFaceClock({ terminalId: fx.terminal.id, storeId: fx.storeId, employeeId: '1', passcode: '246810' });
    expect(res.challenge.seconds).toBe(12);
  });

  it('a wrong passcode is one flat sentence; five wrong in a row pause THIS tablet, and a right one is refused (as a THROTTLE) while paused', async () => {
    // mutant: the throttle is not charged by the face door
    const fx = await fixture('throttle');
    // Each wrong try is for a different (unknown) Employee ID, so only this TABLET's bucket reaches its pause (a single ID would be stopped first, which has its own tests).
    const wrong = (p: string, id = '1') => beginFaceClock({ terminalId: fx.terminal.id, storeId: fx.storeId, employeeId: id, passcode: p });
    await expect(wrong('000001', '11')).rejects.toThrow(CLOCK_PASSCODE_REFUSED);
    for (const [i, p] of ['000002', '000003', '000004'].entries()) await expect(wrong(p, String(12 + i))).rejects.toBeInstanceOf(AuthenticationError);
    await expect(wrong('000005', '15')).rejects.toBeInstanceOf(AuthenticationError); // the 5th miss starts the pause
    await expect(wrong('246810')).rejects.toThrow(CLOCK_PASSCODE_PAUSED);
    await expect(wrong('246810')).rejects.toMatchObject({ throttled: true });
    // T-761: a PIN alone finds nobody, so the STORE's sign-in bucket is no longer charged by the clock; this tablet's bucket and the claimed ID's own (CLOCKID) are.
    const storeBucket = await sql<{ fail_count: number }[]>`select fail_count from pin_attempt_throttle where store_id = ${fx.storeId} and staff_code is null`;
    expect(storeBucket).toHaveLength(0);
    const tabletBucket = await sql<{ staff_code: string }[]>`select staff_code from pin_attempt_throttle where store_id = ${fx.storeId} and staff_code is not null order by staff_code`;
    expect(tabletBucket.map((b) => b.staff_code)).toContain(`CLOCK-${fx.terminal.id}`.toUpperCase());
    expect(tabletBucket.map((b) => b.staff_code).filter((c) => !/^(CLOCK|CLOCKID|PINDAY)-/.test(c)), 'only the clock\'s own keys').toEqual([]);
  });

  it('another store id with this terminal gets no answer: the org comes from the terminal row, not from the request', async () => {
    // mutant: the store the token names is not checked against the terminal row
    const fx = await fixture('begin-store');
    const other = await fixture('begin-store2');
    await expect(beginFaceClock({ terminalId: fx.terminal.id, storeId: other.storeId, employeeId: '1', passcode: '246810' })).rejects.toThrow();
    await expect(beginFaceClock({ terminalId: other.terminal.id, storeId: fx.storeId, employeeId: '1', passcode: '246810' })).rejects.toThrow();
  });

  it('resolveClockTerminal answers the org of a LIVE terminal for ITS OWN store, and nothing for another store, an unknown id or a revoked terminal', async () => {
    // mutant: the lookup ignores the store the token names, or ignores revocation
    const fx = await fixture('resolve');
    const other = await fixture('resolve2');
    expect(await resolveClockTerminal(null, { deviceId: fx.terminal.id, storeId: fx.storeId })).toEqual({ orgId: fx.orgId });
    expect(await resolveClockTerminal(null, { deviceId: fx.terminal.id, storeId: other.storeId })).toBeNull();
    expect(await resolveClockTerminal(null, { deviceId: '00000000-0000-4000-8000-000000000000', storeId: fx.storeId })).toBeNull();
    await sql`update clock_terminals set revoked_at = now(), revoked_by = ${fx.admin.personId}, revoke_reason = 'test' where id = ${fx.terminal.id}`;
    expect(await resolveClockTerminal(null, { deviceId: fx.terminal.id, storeId: fx.storeId })).toBeNull();
  });

  it('a revoked terminal gets no answer', async () => {
    const fx = await fixture('revoked');
    await sql`update clock_terminals set revoked_at = now(), revoked_by = ${fx.admin.personId}, revoke_reason = 'test' where id = ${fx.terminal.id}`;
    await expect(beginFaceClock({ terminalId: fx.terminal.id, storeId: fx.storeId, employeeId: '1', passcode: '246810' })).rejects.toThrow();
  });
});
