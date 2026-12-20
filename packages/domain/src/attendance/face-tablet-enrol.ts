/**
 * Enrolling a face ON THE CLOCK TABLET (T-659 S4, the gap the build found: "manager enrols a staff face on the clock tablet: notice shown + consent recorded, 3-5 captures with
 * liveness, quality check, re-enrol / revoke"). Without it the Lipa trial cannot start: S1 built the domain functions, but a clock tablet has no signed-in person to call them.
 *
 * ## Who is trusted with what
 * - The TABLET proves itself with its terminal ID token (the route verifies it). It is not a person and holds no session.
 * - The MANAGER proves themselves by typing their OWN six-digit passcode, verified on every call through the one clock-passcode door (`verifyClockPasscode`: the store bucket then the
 *   tablet's bucket, throttled, refused in one sentence), and must hold `manage_attendance` at THIS store. The calls are stateless: there is no "enrolment session" to steal, so a tablet
 *   left on the enrolment screen enrols nobody without the manager's passcode being typed again.
 * - The STAFF MEMBER acknowledges the notice by typing THEIR OWN passcode (never the manager's click: v1's auto-stamp was review finding L1). That is `acknowledgeFaceNotice`, S1's
 *   function, called with the manager as the actor; it stamps the consent against the notice VERSION the screen showed (a notice republished meanwhile refuses with "read it again").
 * - The embeddings are sent over TLS to the route and go straight into `enrolFace`: never to Firestore, never to IndexedDB. Enrolment therefore needs the network.
 *
 * Every function returns metadata only (names are not here: the tablet's roster mirror has them). No vector ever comes back.
 */
import { AuthorizationError, ClockIdCeilingError, authorize, resolveClockTerminal, verifyClockPasscode, type Actor } from '@shareat/auth';
import { raisePinCeilingItem } from './face-clock';
import { attendanceFaceRepo, clockTerminalsRepo, personsRepo, withOrgPrincipal, type Tx } from '@shareat/db';
import { refuse } from '../shared/refusal';
import { acknowledgeFaceNotice, currentFaceNotice, enrolFace, revokeFace, type FaceCapture, type FaceEnrolmentSummary } from './face';

export interface TabletEnrolIdentity {
  /** From the verified terminal token. */
  terminalId: string;
  storeId: string;
  /** The manager's own Employee ID (T-761) and six digits. */
  managerEmployeeId: string;
  managerPasscode: string;
}

const NOT_SET_UP = 'This tablet is not set up for clocking. Ask your manager.';
const NOT_A_MANAGER = 'That passcode does not belong to someone who may enrol faces at this store.';

/** The manager, proven. Throws `AuthenticationError` (wrong or throttled: carries `.throttled`), or a refusal when the tablet is not live or the person may not manage this store. */
async function managerAt(tx: Tx, orgId: string, id: TabletEnrolIdentity): Promise<Actor> {
  const terminal = await clockTerminalsRepo.getTerminal(tx, id.terminalId);
  if (!terminal || terminal.revokedAt || terminal.storeId !== id.storeId) throw refuse('tablet enrol: terminal not live', NOT_SET_UP);
  // The throttled door runs its own transactions (it must commit its charge before the lookup), so it is given `null`, as `beginFaceClock` does.
  const { personId } = await verifyClockPasscode(null, { orgId, storeId: id.storeId, terminalId: id.terminalId, employeeId: id.managerEmployeeId, passcode: id.managerPasscode }).catch(async (err) => {
    if (err instanceof ClockIdCeilingError) await raisePinCeilingItem({ orgId, storeId: id.storeId, employeeId: id.managerEmployeeId });
    throw err;
  });
  const actor: Actor = { orgId, personId };
  try {
    await authorize(tx, actor, 'manage_attendance', { storeId: id.storeId });
  } catch (err) {
    if (err instanceof AuthorizationError) throw refuse('tablet enrol: not a manager', NOT_A_MANAGER);
    throw err;
  }
  return actor;
}

async function inOrg<T>(id: TabletEnrolIdentity, work: (tx: Tx, actor: Actor) => Promise<T>): Promise<T> {
  const found = await resolveClockTerminal(null, { deviceId: id.terminalId, storeId: id.storeId });
  if (!found) throw refuse('tablet enrol: terminal not live', NOT_SET_UP);
  return withOrgPrincipal(found.orgId, async (tx) => work(tx, await managerAt(tx, found.orgId, id)));
}

export interface TabletEnrolStart {
  managerFirstName: string;
  /** The notice text the staff member must read, and its version (the consent records THIS version). Null when no notice exists yet. */
  notice: { version: number; body: string } | null;
  /** Per open employment at this store: has a live enrolment, has a live consent. */
  people: { employmentId: string; enrolled: boolean; consented: boolean }[];
}

/** Step 1: the manager types their passcode; the tablet gets the notice and who is already enrolled. */
export async function tabletEnrolStart(id: TabletEnrolIdentity): Promise<TabletEnrolStart> {
  return inOrg(id, async (tx, actor) => {
    const notice = await currentFaceNotice(tx, actor.orgId);
    const parts = await personsRepo.getNameParts(tx, actor.orgId, actor.personId);
    return {
      managerFirstName: parts?.firstName ?? 'Manager',
      notice: notice ? { version: notice.version, body: notice.body } : null,
      people: await attendanceFaceRepo.enrolmentStatusForStore(tx, { orgId: actor.orgId, storeId: id.storeId }),
    };
  });
}

/** Step 2: the staff member read notice `noticeVersion` and types THEIR OWN passcode. Refused when the notice moved on since the screen drew it. */
export async function tabletEnrolConsent(id: TabletEnrolIdentity, input: { employmentId: string; staffPasscode: string; noticeVersion: number }): Promise<{ noticeVersion: number }> {
  return inOrg(id, async (tx, actor) => {
    const notice = await currentFaceNotice(tx, actor.orgId);
    if (!notice) throw refuse('tablet enrol: no notice', 'There is no privacy notice yet. Ask an administrator to publish one.');
    if (notice.version !== input.noticeVersion) throw refuse('tablet enrol: notice moved on', 'The privacy notice was changed while this screen was open. Read the new one and start again.');
    // `verifySignerPin` refuses a wrong or someone-else's passcode in one sentence (an AuthenticationError); it propagates as that sentence.
    const { noticeVersion } = await acknowledgeFaceNotice(tx, actor, { employmentId: input.employmentId, passcode: input.staffPasscode });
    return { noticeVersion };
  });
}

/** Step 3: the captures (3 to 5, each with its quality), after consent to the CURRENT notice. Re-enrolling replaces the earlier enrolment. */
export async function tabletEnrolCapture(id: TabletEnrolIdentity, input: { employmentId: string; captures: readonly FaceCapture[] }): Promise<FaceEnrolmentSummary> {
  return inOrg(id, (tx, actor) => enrolFace(tx, actor, { employmentId: input.employmentId, captures: input.captures }));
}

/** Revoke a person's face (an objector, a leaver, a bad enrolment): wipes the templates and the clock-in vectors, revokes the consent. A reason is required. */
export async function tabletEnrolRevoke(id: TabletEnrolIdentity, input: { employmentId: string; reason: string }): Promise<{ revoked: number }> {
  return inOrg(id, (tx, actor) => revokeFace(tx, actor, { employmentId: input.employmentId, reason: input.reason }));
}
