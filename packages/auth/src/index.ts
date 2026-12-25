/**
 * @shareat/auth — the single authorize() module (CLAUDE.md, PROJECT_BIBLE.md §7 rule 1).
 * docs/tasks/121-roles-and-access.md.
 */
export {
  ROLES,
  CAPABILITIES,
  CAPABILITY_SCOPE,
  CAPABILITY_MATRIX,
  CONDITIONAL_CAPABILITIES,
  ELEVATED_GRANTS_FOR_ADMINLESS_MANAGER,
  SUPER_ADMIN_ONLY_CAPABILITIES,
  ROLE_ONLY_CAPABILITIES,
  grantsConfer,
  CAPABILITY_AREAS,
  CAPABILITY_AREA_LABEL,
  CAPABILITY_AREA,
  // T-343 S2 — presentation labels only. `refusal-text.ts`'s functions are deliberately NOT
  // re-exported here (spec's own BUILDER file list) — imported by relative path, same convention
  // `errors-leaf.test.ts` already uses for a file this package keeps out of the barrel.
  ROLE_LABEL,
  CAPABILITY_LABEL,
  capabilityTitle,
} from './capabilities';
export type { Role, Capability, CapabilityScope, CapabilityArea } from './capabilities';

// canAt answers "can THIS person do X at this store" for an arbitrary personId: operator scripts only
// (T-391 S6 readiness). NEVER call it from a request path; tests/unit/t391-s6-can-at-callers.test.ts enforces it.
export { authorize, can, canAt, heldCapabilities, isBlockedFor, storesWhereAllowed } from './authorize';
/** T-402 S2: drains the security-event outbox (tests, graceful shutdown). */
export { flushSecurityEvents, enqueueEventStoreMismatch, enqueueEventReplayConflict } from './security-events';
/** ⭐ From the leaf, not from the modules that throw them — `packages/auth/src/errors.ts` says why.
 *  An app that needs only the classes should import `@shareat/auth/errors` and skip this barrel. */
export { AuthenticationError, AuthorizationError } from './errors';
export type { Actor, AuthorizeContext } from './authorize';

export { assertMayGiveCapability, assignRole, assignRoleAsActor, setStoreScopeAsActor, elevateManager, grantCapabilityAsActor, holdsSuperAdminAuthority, isAdministrative, isStoreManagerOrAbove, refuseIfPersonOutranksActor } from './roles';
export type { AssignRoleInput, AssignRoleAsActorInput, AssignRoleResult, SetStoreScopeAsActorInput } from './roles';
/** T-688 - block one permission for one person, and give it back. */
export { assertMayChangeBlocksOn, blockCapabilityAsActor, bumpTabletsFor, unblockCapabilityAsActor, BLOCK_REASON_MIN_LENGTH } from './capability-blocks';
export type { BlockCapabilityInput, UnblockCapabilityInput } from './capability-blocks';

export {
  signInWithPin,
  signInWithFirebase,
  resolveTerminalIdentity,
  /** T-464 - the paired POS tablet (bible row 382). */
  resolvePosTablet,
  claimTabletLink,
  resolveTabletLinkStatus,
  type TabletLinkClaim,
  type TabletLinkStatus,
  /** T-667 S2 - live / dead-with-reason / null, for the sign-in screen. */
  resolvePosTabletState,
  supersededNoticeForTablet,
  signInWithStaffCodeAndPin,
  TillIdCeilingError,
  TILL_ID_STOPPED,
  signInOnPairedTablet,
  signInOnStockroomPhone,
  resolveStockroomPhone,
  resolveStockroomSession,
  touchStockroomSession,
  endStockroomSessions,
  STOCKROOM_DEVICE_PREFIX,
  STOCKROOM_IDLE_MINUTES,
  STOCKROOM_OFF,
  STOCKROOM_NOT_ALLOWED,
  type StockroomPhone,
  type StockroomSession,
  TABLET_NOT_PAIRED,
  STAFF_CODE_PAUSED,
  BAD_ID_OR_PIN,
  resolveActor,
  signOut,
  endShift,
  endAllForDevice,
  setPin,
  PIN_SESSION_TTL_MS,
  POS_OFFLINE_SIGNIN_WINDOW_MS,
  POS_DEVICE_CLOCK_SKEW_MS,
  POS_SIGNIN_CLOCK_SLACK_MS,
  BROWSER_SESSION_TTL_MS,
  /** T-239 / DEF-229 — exported so a test asserts the sentence the code writes, not a copy. */
  PIN_SUPERSEDED_REASON,
  /** T-302 — exported for the same reason: a test asserts this value actually reaches the KDF,
   *  because three of `verifyPin`'s four `false` returns happen before it does. */
  DUMMY_SCRYPT_HASH,
} from './sessions';
export type { SignInResult, ResolvedSession, TerminalIdentity, PosTabletIdentity, PosTabletState, PosTabletDeadReason } from './sessions';
export { parseTabletEmployeeId, tabletEmployeeIdToStaffCode, staffCodeToTabletEmployeeId } from './tablet-employee-id';
export { pairPosTablet, unpairPosTablet, POS_TABLET_COOKIE } from './pos-tablet';
export {
  TABLET_LINK_CODE_SECONDS,
  TABLET_LINK_APPROVE_SECONDS,
  TABLET_LINK_WRONG_CODE_LIMIT,
  TABLET_LINK_ALREADY_USED,
  TABLET_LINK_INVALID,
  TABLET_POS_OFF,
  deviceNoteFromUserAgent,
  newMatchCode,
  normaliseMatchCode,
  parseTabletLinkCode,
  tabletLinkQrString,
} from './tablet-link';
/** T-412 - the server-side admin-PIN check behind every Tier P destructive action. */
export { verifyAdminApproval, ADMIN_PIN_REFUSED } from './admin-approval';
export type { AdminApprovalInput } from './admin-approval';
/** T-424 - the POS v2 manager-PIN approval (refund, tender correction, unpaid-session void) and the terminal link it resolves through. */
export { verifyPosManagerApproval, recordPosApprovalMiss, POS_APPROVAL_REFUSED, POS_APPROVAL_PIN_CAPPED } from './pos-approval';
export type { PosApprovalInput } from './pos-approval';
export { verifySignerPin, SIGNER_PIN_REFUSED, SIGNER_PIN_CAPPED } from './signer-pin';
export type { SignerPinInput } from './signer-pin';
export { resolvePosTerminalLink, isPosDeviceId, POS_DEVICE_ID_INVALID } from './pos-terminal-link';
export { hashPin, verifyPin, pinLookupHash, posTabletTokenHash, isValidPinFormat, newSessionToken, sessionTokenHash } from './credentials';
/** T-237 / DEF-224 — administering someone else's sign-in credentials. Gated on `manage_users`,
 *  unlike everything in `sessions.ts`, which is why it is a separate module. */
export { linkFirebaseCredential, unlinkCredential, reopenPinSignIn, reopenEmployeeIdPins, resetApprovalPinCap, inviteEmailLogin, newPasswordLink } from './credentials-admin';
export type {
  LinkFirebaseCredentialInput,
  UnlinkCredentialInput,
  UnlinkCredentialResult,
  LoginInviteDriver,
  InviteEmailLoginInput,
  InviteEmailLoginResult,
  NewPasswordLinkInput,
  NewPasswordLinkResult,
} from './credentials-admin';
/** T-232 §2.4 — the first-run setup identity's signature. Credential crypto stays in this package;
 *  `apps/erp/src/lib/session.ts` owns the cookie, never the key. */
export { signSetupIdentity, setupIdentitySignatureMatches } from './credentials';
export { signFlash, flashSignatureMatches } from './credentials';
export { signPosLineApproval, posLineApprovalMatches } from './credentials';
export type { PosLineApprovalClaim } from './credentials';
// T-659 S2: the clock tablet's face-mode passcode door and the server-issued challenge token.
export { resolveClockTerminal } from './sessions';
export { IdWaitError } from './pin-id-door';
export { verifyClockPasscode, clockBucketKey, ClockIdCeilingError, CLOCK_ID_PAUSED, CLOCK_PASSCODE_REFUSED, CLOCK_PASSCODE_PAUSED, CLOCK_TERMINAL_DAILY_MISS_CAP, CLOCK_TERMINAL_STOP_MINUTES } from './clock-passcode';
export type { ClockPasscodeInput } from './clock-passcode';
export { issueFaceChallengeNonce, readFaceChallengeNonce, type FaceNonceSubject } from './credentials';
