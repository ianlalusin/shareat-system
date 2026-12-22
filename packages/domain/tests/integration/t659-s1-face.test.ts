import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { describe, expect, it } from 'vitest';
import { expectPgError } from '../../../../tests/helpers/expect-pg-error';
import postgres from 'postgres';
import { sql as dsql } from 'drizzle-orm';
import { toBusinessDate } from '@shareat/core/datetime';

/**
 * T-659 S1 - face clock-in, the server side: notice, consent (the staff member's OWN passcode), enrolment, the 1:1 match, revocation, auto templates,
 * the punch-face row, the punch_photo purpose and RLS. Spec: C:\shareat\659-spec.md. Every rule has a test that fails when the rule is broken
 * (the mutants run for this slice are listed in the slice report).
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - name must contain "_test".`);

import { APP_ROLE, transaction, type Tx } from '@shareat/db';
import { AuthenticationError, AuthorizationError, hashPin, pinLookupHash, type Actor } from '@shareat/auth';
import {
  ENROLMENT_CAPTURES,
  EMBEDDING_DIM,
  acknowledgeFaceNotice,
  createEmployment,
  enrolFace,
  faceStatus,
  publishFaceNotice,
  recordPunch,
  recordPunchFace,
  revokeFace,
  rollAutoTemplate,
  seedAttendanceConfig,
  seedCanonicalPositions,
  setBusinessRule,
  verifyFacePunch,
  authorizeFileRead,
  type FaceCapture,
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

/** A deterministic pseudo-random unit-ish vector. `noise` blends a second seed in: small noise = the same face, another seed = another face. */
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
const FACE_A = 11;
const threeOf = (seed: number, quality = 0.9) => [cap(vec(seed, 1, 0.1), quality), cap(vec(seed, 2, 0.1), quality), cap(vec(seed, 3, 0.1), quality)];

async function fixture(hint: string) {
  const code = uid(`face-${hint}`);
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
  const managerId = await mkPerson('Manager', 'manager');
  const cashierId = await mkPerson('Cashier', 'staff');
  // A manager with manage_attendance at store B ONLY (the cross-store refusals below).
  const managerBId = await mkPerson('Manager B', 'manager', storeB!.id);
  const [worker] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, 'Maria Santos') returning id`;
  const [worker2] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, 'Ana Cruz') returning id`;
  const setPin = async (personId: string, pin: string) => {
    await sql`insert into person_credentials (person_id, kind, store_id, secret_hash, lookup_hash)
              values (${personId}, 'pin', ${store!.id}, ${await hashPin(pin)}, ${pinLookupHash(orgId, pin)})`;
  };
  await asOrg(orgId, (tx) => seedCanonicalPositions(tx, orgId));
  await asOrg(orgId, (tx) => seedAttendanceConfig(tx, { orgId, storeId: store!.id, effectiveFrom: '2026-01-01' }));
  const admin = actor(orgId, adminId);
  const emp = await asOrg(orgId, (tx) => createEmployment(tx, admin, { storeId: store!.id, personId: worker!.id, employmentStatus: 'regular', startedOn: '2026-01-05' }));
  const emp2 = await asOrg(orgId, (tx) => createEmployment(tx, admin, { storeId: store!.id, personId: worker2!.id, employmentStatus: 'regular', startedOn: '2026-01-05' }));
  await setPin(worker!.id, '246810');
  await setPin(worker2!.id, '135791');
  await setPin(managerId, '112233');
  await asOrg(orgId, (tx) => publishFaceNotice(tx, admin, { body: 'Test notice, version one.' }));
  return { orgId, storeId: store!.id, storeBId: storeB!.id, managerB: actor(orgId, managerBId), admin, manager: actor(orgId, managerId), cashier: actor(orgId, cashierId), workerId: worker!.id, worker2Id: worker2!.id, emp: emp.id, emp2: emp2.id };
}
type Fx = Awaited<ReturnType<typeof fixture>>;

async function consent(fx: Fx, which: 'emp' | 'emp2' = 'emp') {
  await asOrg(fx.orgId, (tx) => acknowledgeFaceNotice(tx, fx.manager, { employmentId: fx[which], passcode: which === 'emp' ? '246810' : '135791' }));
}
async function enrol(fx: Fx, seed = FACE_A, which: 'emp' | 'emp2' = 'emp') {
  await consent(fx, which);
  return asOrg(fx.orgId, (tx) => enrolFace(tx, fx.manager, { employmentId: fx[which], captures: threeOf(seed) }));
}
const setRule = (fx: Fx, key: 'attendance.face_match_threshold' | 'attendance.face_auto_templates' | 'attendance.face_auto_template_margin' | 'attendance.face_photo_retention_days', value: string) =>
  asOrg(fx.orgId, (tx) => setBusinessRule(tx, fx.admin, { key, value, effectiveFrom: toBusinessDate(), reason: 'test' }));
const live = (orgId: string, personId: string) =>
  sql<{ source: string; has_embedding: boolean }[]>`select source, embedding is not null as has_embedding from attendance_face_templates where org_id = ${orgId} and person_id = ${personId} and revoked_at is null`;

describe('T-659 S1 - notice and consent', () => {
  it('a notice is versioned, immutable, and only an admin with manage_business_rules can publish one', async () => {
    const fx = await fixture('notice');
    await expect(asOrg(fx.orgId, (tx) => publishFaceNotice(tx, fx.manager, { body: 'sneaky' }))).rejects.toBeInstanceOf(AuthorizationError);
    await expect(asOrg(fx.orgId, (tx) => publishFaceNotice(tx, fx.cashier, { body: 'sneaky' }))).rejects.toBeInstanceOf(AuthorizationError);
    expect(await asOrg(fx.orgId, (tx) => publishFaceNotice(tx, fx.admin, { body: 'Version two.' }))).toEqual({ version: 2 });
    const audits = await sql`select action from audit_log where org_id = ${fx.orgId} and action = 'attendance.face_notice_published'`;
    expect(audits.length).toBe(2);
    await expectPgError(sql`update attendance_face_notices set body = 'edited' where org_id = ${fx.orgId}`.then(() => asOrg(fx.orgId, (tx) => tx.execute(dsql`update attendance_face_notices set body = 'x'`))), { message: /permission denied/ });
  });

  it('the staff member acknowledges with THEIR OWN passcode: a wrong passcode, the manager\'s own, or another staff member\'s writes no consent', async () => {
    const fx = await fixture('ack');
    for (const bad of ['000000', '112233', '135791']) {
      await expect(asOrg(fx.orgId, (tx) => acknowledgeFaceNotice(tx, fx.manager, { employmentId: fx.emp, passcode: bad }))).rejects.toBeInstanceOf(AuthenticationError);
    }
    expect((await sql`select 1 from attendance_face_consents where org_id = ${fx.orgId}`).length).toBe(0);
    const ok = await asOrg(fx.orgId, (tx) => acknowledgeFaceNotice(tx, fx.manager, { employmentId: fx.emp, passcode: '246810' }));
    expect(ok.noticeVersion).toBe(1);
    const [row] = await sql<{ person_id: string; recorded_by: string; ack_method: string }[]>`select person_id, recorded_by, ack_method from attendance_face_consents where org_id = ${fx.orgId}`;
    expect(row).toMatchObject({ person_id: fx.workerId, recorded_by: fx.manager.personId, ack_method: 'passcode' });
    // idempotent for the same version
    const again = await asOrg(fx.orgId, (tx) => acknowledgeFaceNotice(tx, fx.manager, { employmentId: fx.emp, passcode: '246810' }));
    expect(again.consentId).toBe(ok.consentId);
    expect((await sql`select 1 from attendance_face_consents where org_id = ${fx.orgId}`).length).toBe(1);
  });

  it('a cashier (no manage_attendance) cannot record an acknowledgement', async () => {
    const fx = await fixture('ack-cap');
    await expect(asOrg(fx.orgId, (tx) => acknowledgeFaceNotice(tx, fx.cashier, { employmentId: fx.emp, passcode: '246810' }))).rejects.toBeInstanceOf(AuthorizationError);
    expect((await sql`select 1 from attendance_face_consents where org_id = ${fx.orgId}`).length).toBe(0);
  });
});

describe('T-659 S1 - enrolment', () => {
  it('refuses without an acknowledgement of the CURRENT notice, and a new notice version needs a new acknowledgement', async () => {
    const fx = await fixture('enrol-consent');
    await expect(asOrg(fx.orgId, (tx) => enrolFace(tx, fx.manager, { employmentId: fx.emp, captures: threeOf(FACE_A) }))).rejects.toMatchObject({ userMessage: expect.stringMatching(/acknowledged/) });
    await enrol(fx);
    expect((await live(fx.orgId, fx.workerId)).length).toBe(3);
    await asOrg(fx.orgId, (tx) => publishFaceNotice(tx, fx.admin, { body: 'Version two.' }));
    await expect(asOrg(fx.orgId, (tx) => enrolFace(tx, fx.manager, { employmentId: fx.emp, captures: threeOf(FACE_A) }))).rejects.toMatchObject({ userMessage: expect.stringMatching(/acknowledged/) });
  });

  it('stores exactly three enrolment templates, audited, and the status shows no vector', async () => {
    const fx = await fixture('enrol');
    const s = await enrol(fx);
    expect(s).toMatchObject({ enrolmentTemplates: 3, autoTemplates: 0 });
    expect(ENROLMENT_CAPTURES).toBe(3);
    const rows = await live(fx.orgId, fx.workerId);
    expect(rows.every((r) => r.source === 'enrolment' && r.has_embedding)).toBe(true);
    const [a] = await sql<{ entity_id: string; store_id: string }[]>`select entity_id, store_id from audit_log where org_id = ${fx.orgId} and action = 'attendance.face_enrolled'`;
    expect(a).toMatchObject({ entity_id: fx.workerId, store_id: fx.storeId });
    const st = await asOrg(fx.orgId, (tx) => faceStatus(tx, fx.manager, fx.emp));
    expect(st).toEqual({ enrolled: true, enrolmentTemplates: 3, autoTemplates: 0, acknowledgedCurrentNotice: true });
    expect(JSON.stringify(st)).not.toMatch(/embedding/);
  });

  it('refuses a wrong number of captures, a malformed vector, and captures of different people (nothing is half-enrolled)', async () => {
    const fx = await fixture('enrol-bad');
    await consent(fx);
    const run = (caps: FaceCapture[]) => asOrg(fx.orgId, (tx) => enrolFace(tx, fx.manager, { employmentId: fx.emp, captures: caps }));
    await expect(run(threeOf(FACE_A).slice(0, 2))).rejects.toMatchObject({ userMessage: expect.stringMatching(/needs 3 to 5 captures/) });
    await expect(run([...threeOf(FACE_A).slice(0, 2), cap(new Array(EMBEDDING_DIM).fill(0))])).rejects.toMatchObject({ userMessage: expect.stringMatching(/could not be read/) });
    await expect(run([...threeOf(FACE_A).slice(0, 2), cap(vec(FACE_A).slice(0, 10))])).rejects.toMatchObject({ userMessage: expect.stringMatching(/could not be read/) });
    await expect(run([...threeOf(FACE_A).slice(0, 2), cap(vec(777))])).rejects.toMatchObject({ userMessage: expect.stringMatching(/same person/) });
    expect((await live(fx.orgId, fx.workerId)).length).toBe(0);
  });

  it('re-enrolling replaces: the old enrolment templates are revoked AND wiped, three stay live', async () => {
    const fx = await fixture('re-enrol');
    await enrol(fx, FACE_A);
    await asOrg(fx.orgId, (tx) => enrolFace(tx, fx.manager, { employmentId: fx.emp, captures: threeOf(FACE_A + 1) }));
    expect((await live(fx.orgId, fx.workerId)).length).toBe(3);
    const dead = await sql<{ embedding: unknown; revoke_reason: string }[]>`select embedding, revoke_reason from attendance_face_templates where org_id = ${fx.orgId} and revoked_at is not null`;
    expect(dead.length).toBe(3);
    expect(dead.every((d) => d.embedding === null && /re-enrolment/.test(d.revoke_reason))).toBe(true);
  });

  it('enrolment and revocation need manage_attendance at the store (a cashier is refused, and nothing is written)', async () => {
    const fx = await fixture('enrol-cap');
    await consent(fx);
    await expect(asOrg(fx.orgId, (tx) => enrolFace(tx, fx.cashier, { employmentId: fx.emp, captures: threeOf(FACE_A) }))).rejects.toBeInstanceOf(AuthorizationError);
    await enrol(fx);
    await expect(asOrg(fx.orgId, (tx) => revokeFace(tx, fx.cashier, { employmentId: fx.emp, reason: 'x' }))).rejects.toBeInstanceOf(AuthorizationError);
    await expect(asOrg(fx.orgId, (tx) => faceStatus(tx, fx.cashier, fx.emp))).rejects.toBeInstanceOf(AuthorizationError);
    expect((await live(fx.orgId, fx.workerId)).length).toBe(3);
  });

  it('revoking wipes every live vector, needs a reason, is audited, and the person then matches nothing', async () => {
    const fx = await fixture('revoke');
    await enrol(fx);
    await expect(asOrg(fx.orgId, (tx) => revokeFace(tx, fx.manager, { employmentId: fx.emp, reason: '  ' }))).rejects.toMatchObject({ userMessage: expect.stringMatching(/needs a reason/) });
    expect(await asOrg(fx.orgId, (tx) => revokeFace(tx, fx.manager, { employmentId: fx.emp, reason: 'Objects to face clock-in' }))).toEqual({ revoked: 3 });
    expect((await live(fx.orgId, fx.workerId)).length).toBe(0);
    const [cnt] = await sql<{ n: number }[]>`select count(*)::int as n from attendance_face_templates where org_id = ${fx.orgId} and embedding is not null`;
    expect(cnt!.n).toBe(0);
    expect((await sql`select 1 from audit_log where org_id = ${fx.orgId} and action = 'attendance.face_revoked'`).length).toBe(1);
    const v = await asOrg(fx.orgId, (tx) => verifyFacePunch(tx, { orgId: fx.orgId, personId: fx.workerId, embedding: vec(FACE_A, 1, 0.1) }));
    expect(v).toMatchObject({ verdict: 'flagged', reason: 'no_templates' });
  });
});

describe('T-659 S1 - revocation wipes the punch faces and the consent (audit fix)', () => {
  async function aPunchFor(fx: Fx) {
    const at = new Date(Date.now() - 60_000);
    const r = await asOrg(fx.orgId, (tx) => recordPunch(tx, { clientPunchId: uid('rp'), employmentId: fx.emp, occurredAt: at, method: 'face', assertedIntent: 'in', source: 'online' }));
    return { punchId: r.punch.id, punchDate: toBusinessDate(at) };
  }
  it('revoke nulls the embeddings and photo links of that person\'s punch faces (the punch stays), then enrolment is refused until a NEW acknowledgement with their own passcode', async () => {
    const fx = await fixture('revoke-punch');
    await enrol(fx);
    const { punchId, punchDate } = await aPunchFor(fx);
    const emb = vec(FACE_A, 9, 0.1);
    const verdict = await asOrg(fx.orgId, (tx) => verifyFacePunch(tx, { orgId: fx.orgId, personId: fx.workerId, embedding: emb }));
    const [file] = await sql<{ id: string }[]>`insert into stored_files (org_id, store_id, purpose, storage_path, content_type, byte_size, checksum, uploaded_by)
        values (${fx.orgId}, ${fx.storeId}, 'punch_photo', ${`orgs/${fx.orgId}/punch-photos/${uid('p')}.jpg`}, 'image/jpeg', 1000, 'abc', ${fx.admin.personId}) returning id`;
    await asOrg(fx.orgId, (tx) => recordPunchFace(tx, { orgId: fx.orgId, storeId: fx.storeId, personId: fx.workerId, punchId, punchDate, embedding: emb, verdict, facts: { photoFileId: file!.id } }));
    const before = await sql<{ e: boolean; p: boolean }[]>`select embedding is not null as e, photo_file_id is not null as p from attendance_punch_faces where punch_id = ${punchId}`;
    expect(before[0]).toEqual({ e: true, p: true });
    await asOrg(fx.orgId, (tx) => revokeFace(tx, fx.manager, { employmentId: fx.emp, reason: 'Objects to face clock-in' }));
    const after = await sql<{ e: boolean; p: boolean; v: string }[]>`select embedding is not null as e, photo_file_id is not null as p, verdict as v from attendance_punch_faces where punch_id = ${punchId}`;
    expect(after[0]).toEqual({ e: false, p: false, v: 'matched' });
    expect((await sql`select 1 from attendance_punches where id = ${punchId}`).length).toBe(1);
    // consent revoked: enrolment (and the auto roll) refused until a fresh acknowledgement
    expect((await sql`select 1 from attendance_face_consents where org_id = ${fx.orgId} and person_id = ${fx.workerId} and revoked_at is not null`).length).toBe(1);
    expect((await asOrg(fx.orgId, (tx) => faceStatus(tx, fx.manager, fx.emp))).acknowledgedCurrentNotice).toBe(false);
    await expect(asOrg(fx.orgId, (tx) => enrolFace(tx, fx.manager, { employmentId: fx.emp, captures: threeOf(FACE_A) }))).rejects.toMatchObject({ userMessage: expect.stringMatching(/acknowledged/) });
    await expect(asOrg(fx.orgId, (tx) => acknowledgeFaceNotice(tx, fx.manager, { employmentId: fx.emp, passcode: '000000' }))).rejects.toBeInstanceOf(AuthenticationError);
    await expect(asOrg(fx.orgId, (tx) => enrolFace(tx, fx.manager, { employmentId: fx.emp, captures: threeOf(FACE_A) }))).rejects.toMatchObject({ userMessage: expect.stringMatching(/acknowledged/) });
    await consent(fx); // the staff member's own passcode again
    expect((await asOrg(fx.orgId, (tx) => enrolFace(tx, fx.manager, { employmentId: fx.emp, captures: threeOf(FACE_A) }))).enrolmentTemplates).toBe(3);
  });
});

describe('T-659 S1 - the 1:1 match', () => {
  it('the same face matches; a different face is FLAGGED, never thrown on and never blocked', async () => {
    const fx = await fixture('match');
    await enrol(fx);
    const same = await asOrg(fx.orgId, (tx) => verifyFacePunch(tx, { orgId: fx.orgId, personId: fx.workerId, embedding: vec(FACE_A, 9, 0.15) }));
    expect(same.verdict).toBe('matched');
    expect(same.bestScore).toBeGreaterThan(0.9);
    const other = await asOrg(fx.orgId, (tx) => verifyFacePunch(tx, { orgId: fx.orgId, personId: fx.workerId, embedding: vec(4242) }));
    expect(other).toMatchObject({ verdict: 'flagged', reason: 'below_threshold' });
    expect(other.bestScore).toBeLessThan(0.3);
  });

  it('is 1:1: another person\'s template never matches, even when it is an identical vector', async () => {
    const fx = await fixture('one-to-one');
    await enrol(fx, FACE_A, 'emp'); // Maria is enrolled with face A
    // Ana has NO template. Her selfie is exactly Maria's face: against Ana it must not match.
    const v = await asOrg(fx.orgId, (tx) => verifyFacePunch(tx, { orgId: fx.orgId, personId: fx.worker2Id, embedding: vec(FACE_A, 1, 0.1) }));
    expect(v).toMatchObject({ verdict: 'flagged', reason: 'no_templates', matchedTemplateId: null, bestScore: null });
    // and with both enrolled, each is compared only with their own
    await enrol(fx, 5000, 'emp2');
    const aAsAna = await asOrg(fx.orgId, (tx) => verifyFacePunch(tx, { orgId: fx.orgId, personId: fx.worker2Id, embedding: vec(FACE_A, 1, 0.1) }));
    expect(aAsAna.verdict).toBe('flagged');
    const matchedTpl = await sql<{ person_id: string }[]>`select person_id from attendance_face_templates where id = ${(await asOrg(fx.orgId, (tx) => verifyFacePunch(tx, { orgId: fx.orgId, personId: fx.workerId, embedding: vec(FACE_A, 1, 0.1) }))).matchedTemplateId!}`;
    expect(matchedTpl[0]!.person_id).toBe(fx.workerId);
  });

  it('reads the threshold through the business-rules door (no literal): the same selfie flips with the rule', async () => {
    const fx = await fixture('threshold');
    await enrol(fx);
    const selfie = vec(FACE_A, 9, 1.0); // a noisier look-alike: a middling score
    const mid = await asOrg(fx.orgId, (tx) => verifyFacePunch(tx, { orgId: fx.orgId, personId: fx.workerId, embedding: selfie }));
    expect(mid.bestScore).not.toBeNull();
    const score = mid.bestScore as number;
    expect(score).toBeGreaterThan(0.31);
    expect(score).toBeLessThan(0.98);
    await setRule(fx, 'attendance.face_match_threshold', '99');
    expect((await asOrg(fx.orgId, (tx) => verifyFacePunch(tx, { orgId: fx.orgId, personId: fx.workerId, embedding: selfie }))).verdict).toBe('flagged');
    await setRule(fx, 'attendance.face_match_threshold', '50');
    expect((await asOrg(fx.orgId, (tx) => verifyFacePunch(tx, { orgId: fx.orgId, personId: fx.workerId, embedding: selfie }))).verdict).toBe('matched');
  });

  it('no embedding is no_face; a malformed one is flagged, not an error', async () => {
    const fx = await fixture('noface');
    await enrol(fx);
    expect(await asOrg(fx.orgId, (tx) => verifyFacePunch(tx, { orgId: fx.orgId, personId: fx.workerId, embedding: null }))).toMatchObject({ verdict: 'no_face', bestScore: null });
    for (const bad of [[1, 2, 3], new Array(EMBEDDING_DIM).fill(0), new Array(EMBEDDING_DIM).fill(Number.NaN)]) {
      expect(await asOrg(fx.orgId, (tx) => verifyFacePunch(tx, { orgId: fx.orgId, personId: fx.workerId, embedding: bad }))).toMatchObject({ verdict: 'flagged', reason: 'bad_embedding' });
    }
  });
});

describe('T-659 S1 - auto templates (rolling)', () => {
  it('a matched, good-quality punch adds one; only a match does; the oldest roll off at the rule\'s cap and are wiped', async () => {
    const fx = await fixture('auto');
    await enrol(fx);
    await setRule(fx, 'attendance.face_auto_templates', '2');
    const tryAuto = async (v: number[], quality: number) => {
      const verdict = await asOrg(fx.orgId, (tx) => verifyFacePunch(tx, { orgId: fx.orgId, personId: fx.workerId, embedding: v }));
      return asOrg(fx.orgId, (tx) => rollAutoTemplate(tx, { orgId: fx.orgId, personId: fx.workerId, embedding: v, quality, verdict }));
    };
    expect(await tryAuto(vec(31337), 0.99)).toBe(false); // flagged: never
    expect(await tryAuto(vec(FACE_A, 21, 0.1), 0.2)).toBe(false); // matched but worse than the worst enrolment capture
    // each selfie is exactly one enrolment capture (score 1.0): the BEST match is an enrolment template, so each may mint (an auto copy never displaces it on a tie)
    for (let i = 1; i <= 3; i++) expect(await tryAuto(vec(FACE_A, i, 0.1), 0.95)).toBe(true);
    const rows = await live(fx.orgId, fx.workerId);
    expect(rows.filter((r) => r.source === 'auto').length).toBe(2);
    expect(rows.filter((r) => r.source === 'enrolment').length).toBe(3);
    const rolled = await sql<{ embedding: unknown }[]>`select embedding from attendance_face_templates where org_id = ${fx.orgId} and source = 'auto' and revoked_at is not null`;
    expect(rolled.length).toBe(1);
    expect(rolled[0]!.embedding).toBeNull();
  });

  it('a match against an AUTO template mints nothing (no chains): only an enrolment match may mint', async () => {
    const fx = await fixture('auto-chain');
    await enrol(fx);
    const tryAuto = async (v: number[]) => {
      const verdict = await asOrg(fx.orgId, (tx) => verifyFacePunch(tx, { orgId: fx.orgId, personId: fx.workerId, embedding: v }));
      return { verdict, minted: await asOrg(fx.orgId, (tx) => rollAutoTemplate(tx, { orgId: fx.orgId, personId: fx.workerId, embedding: v, quality: 0.95, verdict })) };
    };
    // an auto template that sits FAR from the enrolment (but still above threshold + margin of it) is planted by hand
    const drift = vec(FACE_A, 50, 0.45);
    const [enrolmentTpl] = await sql<{ consent_id: string }[]>`select consent_id from attendance_face_templates where org_id = ${fx.orgId} and person_id = ${fx.workerId} limit 1`;
    await sql`insert into attendance_face_templates (org_id, person_id, consent_id, source, quality, embedding) values (${fx.orgId}, ${fx.workerId}, ${enrolmentTpl!.consent_id}, 'auto', 0.95, ${sql.array(drift)}::real[])`;
    // a selfie identical to the auto template: its best match is the auto one
    const r = await tryAuto(drift);
    expect(r.verdict.verdict).toBe('matched');
    const [matched] = await sql<{ source: string }[]>`select source from attendance_face_templates where id = ${(r.verdict as { matchedTemplateId: string }).matchedTemplateId}`;
    expect(matched!.source).toBe('auto');
    expect(r.minted).toBe(false);
    expect((await live(fx.orgId, fx.workerId)).filter((x) => x.source === 'auto').length).toBe(1);
  });

  it('needs a score margin above the threshold (a RULE, 10 points by default, 0 to drop it)', async () => {
    const fx = await fixture('auto-margin');
    await enrol(fx);
    const selfie = vec(FACE_A, 9, 1.0); // a middling look-alike
    const verdict = await asOrg(fx.orgId, (tx) => verifyFacePunch(tx, { orgId: fx.orgId, personId: fx.workerId, embedding: selfie }));
    const score = verdict.bestScore as number;
    // threshold just under the score: it matches, but by less than the 10-point margin
    await setRule(fx, 'attendance.face_match_threshold', String(Math.max(50, Math.floor(score * 100) - 2)));
    const v1 = await asOrg(fx.orgId, (tx) => verifyFacePunch(tx, { orgId: fx.orgId, personId: fx.workerId, embedding: selfie }));
    expect(v1.verdict).toBe('matched');
    expect(await asOrg(fx.orgId, (tx) => rollAutoTemplate(tx, { orgId: fx.orgId, personId: fx.workerId, embedding: selfie, quality: 0.99, verdict: v1 }))).toBe(false);
    await setRule(fx, 'attendance.face_auto_template_margin', '0');
    expect(await asOrg(fx.orgId, (tx) => rollAutoTemplate(tx, { orgId: fx.orgId, personId: fx.workerId, embedding: selfie, quality: 0.99, verdict: v1 }))).toBe(true);
  });

  it('a cap of 0 turns it off', async () => {
    const fx = await fixture('auto0');
    await enrol(fx);
    await setRule(fx, 'attendance.face_auto_templates', '0');
    const v = vec(FACE_A, 9, 0.1);
    const verdict = await asOrg(fx.orgId, (tx) => verifyFacePunch(tx, { orgId: fx.orgId, personId: fx.workerId, embedding: v }));
    expect(await asOrg(fx.orgId, (tx) => rollAutoTemplate(tx, { orgId: fx.orgId, personId: fx.workerId, embedding: v, quality: 0.99, verdict }))).toBe(false);
  });
});

describe('T-659 S1 - the punch-face row', () => {
  async function aPunch(fx: Fx) {
    const at = new Date(Date.now() - 60_000);
    const r = await asOrg(fx.orgId, (tx) => recordPunch(tx, { clientPunchId: uid('cp'), employmentId: fx.emp, occurredAt: at, method: 'face', assertedIntent: 'in', source: 'online' }));
    return { punchId: r.punch.id, punchDate: toBusinessDate(at) };
  }

  it('stores the verdict with purge_after = punch date + the retention RULE (90 by default, 30 once the rule says so), one row per punch', async () => {
    const fx = await fixture('punchface');
    await enrol(fx);
    const { punchId, punchDate } = await aPunch(fx);
    const emb = vec(FACE_A, 9, 0.1);
    const verdict = await asOrg(fx.orgId, (tx) => verifyFacePunch(tx, { orgId: fx.orgId, personId: fx.workerId, embedding: emb }));
    await asOrg(fx.orgId, (tx) => recordPunchFace(tx, { orgId: fx.orgId, storeId: fx.storeId, personId: fx.workerId, punchId, punchDate, embedding: emb, verdict, facts: { challengeKind: 'blink', challengeNonce: 'n1', nonceSource: 'server' } }));
    const [row] = await sql<{ verdict: string; days: number; kind: string; has_emb: boolean }[]>`select verdict, (purge_after - ${punchDate}::date)::int as days, challenge_kind as kind, embedding is not null as has_emb from attendance_punch_faces where punch_id = ${punchId}`;
    expect(row).toMatchObject({ verdict: 'matched', days: 90, kind: 'blink', has_emb: true });
    await expect(asOrg(fx.orgId, (tx) => recordPunchFace(tx, { orgId: fx.orgId, storeId: fx.storeId, personId: fx.workerId, punchId, punchDate, embedding: emb, verdict }))).rejects.toThrow();
    await setRule(fx, 'attendance.face_photo_retention_days', '30');
    const second = await aPunch(fx);
    await asOrg(fx.orgId, (tx) => recordPunchFace(tx, { orgId: fx.orgId, storeId: fx.storeId, personId: fx.workerId, punchId: second.punchId, punchDate: second.punchDate, embedding: null, verdict: { verdict: 'no_face', bestScore: null, matchedTemplateId: null, threshold: 0.6, reason: 'no_embedding' } }));
    const [r2] = await sql<{ days: number }[]>`select (purge_after - ${second.punchDate}::date)::int as days from attendance_punch_faces where punch_id = ${second.punchId}`;
    expect(r2!.days).toBe(30);
  });
});

describe('T-659 S1 - a manage_attendance holder at store B is refused at store A (audit fix)', () => {
  it('enrol, revoke, notice acknowledgement and status are all refused across stores, and nothing is written', async () => {
    const fx = await fixture('cross-store');
    await enrol(fx);
    const b = fx.managerB;
    await expect(asOrg(fx.orgId, (tx) => acknowledgeFaceNotice(tx, b, { employmentId: fx.emp, passcode: '246810' }))).rejects.toBeInstanceOf(AuthorizationError);
    await expect(asOrg(fx.orgId, (tx) => enrolFace(tx, b, { employmentId: fx.emp, captures: threeOf(FACE_A + 1) }))).rejects.toBeInstanceOf(AuthorizationError);
    await expect(asOrg(fx.orgId, (tx) => revokeFace(tx, b, { employmentId: fx.emp, reason: 'x' }))).rejects.toBeInstanceOf(AuthorizationError);
    await expect(asOrg(fx.orgId, (tx) => faceStatus(tx, b, fx.emp))).rejects.toBeInstanceOf(AuthorizationError);
    expect((await live(fx.orgId, fx.workerId)).length).toBe(3);
    expect((await sql`select 1 from attendance_face_consents where org_id = ${fx.orgId} and revoked_at is not null`).length).toBe(0);
  });

  it('an unauthorised caller cannot tell "unknown" from "ended" from "exists": all are the same refusal', async () => {
    const fx = await fixture('cross-store-oracle');
    await consent(fx);
    await sql`update employments set employment_status = 'resigned', ended_on = '2026-02-01' where id = ${fx.emp}`;
    const unknown = '00000000-0000-7000-8000-000000000001';
    for (const id of [fx.emp, unknown]) {
      await expect(asOrg(fx.orgId, (tx) => enrolFace(tx, fx.managerB, { employmentId: id, captures: threeOf(FACE_A) }))).rejects.toBeInstanceOf(AuthorizationError);
    }
    // the authorised manager still gets the specific sentence for an ended employment
    await expect(asOrg(fx.orgId, (tx) => enrolFace(tx, fx.manager, { employmentId: fx.emp, captures: threeOf(FACE_A) }))).rejects.toMatchObject({ userMessage: expect.stringMatching(/has ended/) });
  });
});

describe('T-659 S1 - database guards', () => {
  it('rejects a wrong-length embedding, a revoked row that keeps its vector, and a live row with none', async () => {
    const fx = await fixture('checks');
    await enrol(fx);
    const [t] = await sql<{ id: string; consent_id: string }[]>`select id, consent_id from attendance_face_templates where org_id = ${fx.orgId} limit 1`;
    await expect(sql`insert into attendance_face_templates (org_id, person_id, consent_id, source, quality, embedding, created_by) values (${fx.orgId}, ${fx.workerId}, ${t!.consent_id}, 'enrolment', 0.9, ${sql.array([1, 2, 3])}::real[], ${fx.admin.personId})`).rejects.toThrow(/embedding_dim_check/);
    await expect(sql`update attendance_face_templates set revoked_at = now(), revoke_reason = 'x' where id = ${t!.id}`).rejects.toThrow(/live_has_embedding_check/);
    await expect(sql`update attendance_face_templates set embedding = null where id = ${t!.id}`).rejects.toThrow(/live_has_embedding_check/);
  });

  it('the app role cannot delete a template or edit its vector columns elsewhere; RLS hides another org\'s templates', async () => {
    const fx = await fixture('rls');
    const other = await fixture('rls-other');
    await enrol(fx);
    await expectPgError(asOrg(fx.orgId, (tx) => tx.execute(dsql`delete from attendance_face_templates`)), { message: /permission denied/ });
    await expectPgError(asOrg(fx.orgId, (tx) => tx.execute(dsql`update attendance_face_templates set quality = 0.1`)), { message: /permission denied/ });
    const seen = await asOrg(other.orgId, (tx) => tx.execute(dsql`select id from attendance_face_templates`));
    expect((seen as unknown as unknown[]).length).toBe(0);
    const mine = await asOrg(fx.orgId, (tx) => tx.execute(dsql`select id from attendance_face_templates`));
    expect((mine as unknown as unknown[]).length).toBe(3);
  });

  it('store_attendance_config.clock_mode defaults to scanner and refuses anything else', async () => {
    const fx = await fixture('clockmode');
    const [row] = await sql<{ clock_mode: string }[]>`select clock_mode from store_attendance_config where store_id = ${fx.storeId} and superseded_at is null`;
    expect(row!.clock_mode).toBe('scanner');
    await expect(sql`update store_attendance_config set clock_mode = 'iris' where store_id = ${fx.storeId}`).rejects.toThrow(/clock_mode_check|immutable|cannot/i);
  });

  it('punch_photo is an accepted file purpose, but NOBODY opens one yet (fail closed, same answer as a missing file)', async () => {
    const fx = await fixture('photo');
    const id = (
      await sql<{ id: string }[]>`insert into stored_files (org_id, store_id, purpose, storage_path, content_type, byte_size, checksum, uploaded_by)
        values (${fx.orgId}, ${fx.storeId}, 'punch_photo', ${`orgs/${fx.orgId}/punch-photos/${uid('p')}.jpg`}, 'image/jpeg', 1000, 'abc', ${fx.admin.personId}) returning id`
    )[0]!.id;
    await expect(asOrg(fx.orgId, (tx) => authorizeFileRead(tx, fx.admin, { fileId: id }))).rejects.toThrow(/does not exist/);
  });
});
