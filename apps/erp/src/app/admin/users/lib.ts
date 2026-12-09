/**
 * Server-only reads for the user/role management screens. T-219 / DEF-167.
 *
 * ⭐ Mirrors `apps/erp/src/app/staff/lib.ts`: plain reads go straight to the repo layer with no
 * capability gate — the gate belongs to the WRITE, not to looking at a roster — and every mutation
 * runs through `packages/auth`'s own `authorize()` call via the actions file. That asymmetry is
 * deliberate and matches every other admin screen here (`/staff`, `/attendance/terminals`).
 */
import {
  accessRepo,
  employmentRepo,
  personCapabilityBlocksRepo,
  personsRepo,
  positionDefaultsRepo,
  sessionsRepo,
  type GrantRow,
  type PersonWithAccessRow,
} from '@shareat/db';
import { CAPABILITIES, CAPABILITY_MATRIX, CAPABILITY_SCOPE, grantsConfer, type Capability, type Role } from '@shareat/auth';
import { listStores, withOrgPrincipal, type StoreOption } from '../../expenses/lib';

export { listStores, withOrgPrincipal };
export type { StoreOption, PersonWithAccessRow };

/** T-289 §C15, via the namespace re-export — `packages/db` is outside this task's file list. */
export type PositionDefaultSource = positionDefaultsRepo.PositionDefaultSource;

/**
 * T-291 §C2 — a `GrantRow` with the position-default facts folded on, when it has one. `null`
 * for every non-`'position'` source, and also `null` on a `'position'` row if `describeSources`
 * came back empty for its `sourceRef` (§C2's "should be impossible" case — the FK is `ON DELETE
 * RESTRICT` — handled by rendering readable, never by crashing or inventing a name).
 */
export interface GrantWithSource extends GrantRow {
  positionSource: PositionDefaultSource | null;
}

/** Everyone in the org with their role, store-scope count and active-grant count. */
export async function listUsers(orgId: string): Promise<PersonWithAccessRow[]> {
  return withOrgPrincipal(orgId, (tx) => personsRepo.listWithAccessForOrg(tx, orgId));
}

export interface UserDetail {
  person: PersonWithAccessRow;
  /** T-619: a promotion retired this person's PIN and no new one is set yet. */
  pinResetPending: boolean;
  /** Every store in the org, each flagged with whether this person holds scope for it. */
  stores: (StoreOption & { inScope: boolean })[];
  /** Active and revoked both — invariant 11 requires a revoked grant to stay queryable with
   *  its revocation date, and the screen is where that promise is kept. T-291: each row also
   *  carries its position-default facts, when it has any, so the page never joins per row. */
  grants: GrantWithSource[];
  /**
   * T-237 — the ways this person can sign in, LIVE ones only.
   *
   * ⚠️ Revoked credentials are deliberately NOT listed, unlike the grants above. A revoked grant is
   * a statement about authority somebody once held and is worth reading back; a revoked credential
   * is a dead lookup hash or a dead uid, and listing it would put a person's former Firebase uid on
   * a screen forever for no decision anyone makes from it.
   */
  credentials: SignInCredential[];
  /** The person's open staff records (id and store), so the screen can link to them. */
  openJobs: { id: string; storeId: string }[];
  /** T-688: the permissions an administrator turned off for this person (active blocks only; a lifted one stays on the table, not on this screen). */
  blocks: PersonBlockView[];
}

/** T-688: one active block, as the screen needs it. */
export interface PersonBlockView {
  id: string;
  capability: string;
  storeId: string | null;
  reason: string;
  blockedByName: string;
  blockedAt: Date;
}

/** One way in, as the screen needs it. ⛔ No `secretHash` and no `lookupHash` — the row carries
 *  them and nothing on a page has any use for either. */
export interface SignInCredential {
  id: string;
  kind: 'pin' | 'firebase' | 'biometric';
  storeId: string | null;
  /** The Firebase uid, for a `firebase` row. It is a name, not a secret — `verifyIdToken` is what
   *  makes it mean anything — so showing it is what lets an administrator tell two accounts apart. */
  externalId: string | null;
  createdAt: Date;
}

export async function userDetail(orgId: string, personId: string): Promise<UserDetail | null> {
  const stores = await listStores(orgId);
  return withOrgPrincipal(orgId, async (tx) => {
    const rows = await personsRepo.listWithAccessForOrg(tx, orgId);
    const person = rows.find((r) => r.id === personId);
    if (!person) return null;

    const [scopedIds, grants, credentials, openJobs, pinResetPending, blocks] = await Promise.all([
      accessRepo.storeIdsForPerson(tx, personId),
      accessRepo.grantsForPerson(tx, personId),
      sessionsRepo.listLiveForPerson(tx, personId),
      employmentRepo.listOpenForPerson(tx, personId),
      sessionsRepo.pinResetPendingForPerson(tx, personId),
      personCapabilityBlocksRepo.activeBlocksForPerson(tx, personId),
    ]);
    const held = new Set(scopedIds);

    // T-291 §C2 — ONE batched read for every position-sourced grant's names, never per row (the
    // shape `listEmploymentPositionsFor` already uses). `describeSources` returns `[]` for an
    // empty input, so a person with no position grants costs nothing extra.
    const sources = await positionDefaultsRepo.describeSources(
      tx,
      grants.map((g) => g.sourceRef).filter((r): r is string => r !== null),
    );
    const sourceById = new Map(sources.map((s) => [s.id, s]));
    const grantsWithSource: GrantWithSource[] = grants.map((g) => ({
      ...g,
      positionSource: g.sourceRef ? (sourceById.get(g.sourceRef) ?? null) : null,
    }));

    return {
      person,
      pinResetPending,
      stores: stores.map((s) => ({ ...s, inScope: held.has(s.id) })),
      grants: grantsWithSource.sort((a, b) => a.grantName.localeCompare(b.grantName)),
      openJobs: openJobs.map((j) => ({ id: j.id, storeId: j.storeId })),
      blocks: blocks.map((b) => ({ id: b.id, capability: b.capability, storeId: b.storeId, reason: b.reason, blockedByName: b.blockedByName, blockedAt: b.blockedAt })),
      credentials: credentials.map((c) => ({
        id: c.id,
        kind: c.kind,
        storeId: c.storeId,
        externalId: c.externalId,
        createdAt: c.createdAt,
      })),
    };
  });
}

/**
 * The capabilities worth OFFERING as an explicit grant for a role, i.e. the ones the matrix
 * denies that role. Granting a capability the role already has is a no-op row that makes the
 * grant list harder to read, so the picker leaves them out.
 *
 * ⭐ Derived from `CAPABILITIES`/`CAPABILITY_MATRIX`, never hand-listed — T-219 invariant 5.
 * A capability added to the matrix appears here on the next build with no edit to this file,
 * which is the same discipline `authorize.test.ts` applies to its own coverage.
 */
export function grantableCapabilitiesFor(role: Role | null): readonly Capability[] {
  // T-475 S3 (Q3=A): a role-only capability (`ROLE_ONLY_CAPABILITIES`) is never offered as a grant, for any role.
  if (!role) return CAPABILITIES.filter(grantsConfer);
  return CAPABILITIES.filter((c) => grantsConfer(c) && !CAPABILITY_MATRIX[c][role]);
}

/**
 * T-256 / DEF-247 — `grantSource` in one word an administrator reads without opening the bible.
 * `null` renders as "not recorded" and ONLY that — never defaulted to any of the four known
 * values. DEF-237's residue (a row written before migration `0140` existed) is permanent; a
 * fabricated attribution would be worse than an absent one.
 *
 * ⛔ No `default:` arm — the exhaustive switch is what turns a widened `GrantSource` into a
 * compile error instead of a silently-wrong label, and that is the guard working (T-291 §C1).
 */
export function grantSourceLabel(source: GrantRow['grantSource']): string {
  switch (source) {
    case 'elevation':
      return 'auto-elevated — clears when this org gains an active administrator';
    case 'position':
      // T-291 §C1. The active-grants list itself never calls this arm for a `'position'` row —
      // it renders `positionProvenanceLine` instead, with the actual position and store name.
      // This arm stays exact and generic for every other reader of `grantSourceLabel` (the
      // switch's own exhaustiveness, and any future caller that only has the source, not a
      // fetched `PositionDefaultSource`).
      return 'via a position default — clears when the position or the default does';
    case 'owner':
      return 'owner-equivalent grant';
    case 'grant':
      return 'hand-granted';
    case null:
      return 'source not recorded';
  }
}

/**
 * T-291 §C2 — "via Cashier at Lipa", from the position DEFAULT's own names, never the person's
 * current employment. The default is the thing that justifies the row; an employment that has
 * since moved on is exactly the case `reconcilePositionGrants` handles, and reading from it here
 * would make this line disagree with the row it is explaining.
 *
 * Fails readable, never fails confident: a `null` source — which should be impossible, the FK on
 * `person_grants.source_ref` is `ON DELETE RESTRICT` — renders the bare sentence with no names
 * rather than crashing or inventing one.
 */
export function positionProvenanceLine(source: PositionDefaultSource | null): string {
  return source ? `via ${source.positionName} at ${source.storeName}` : 'via a position default';
}

/**
 * T-291 §C2 — the pure predicate behind "a `'position'` row offers no revoke control here".
 * Revoking one on this page would be undone by the next `reconcilePositionGrants` — a control
 * that appears to work and silently does not, which is worse than no control at all. Kept here,
 * not inline in the page, for the same reason `grantSourceLabel` and `requireRevokeReason` are:
 * testable without rendering.
 */
export function canRevokeHere(grant: Pick<GrantRow, 'grantSource'>): boolean {
  return grant.grantSource !== 'position';
}

/**
 * T-291 §C4 — after T-289 an ordinary staff member can carry several `'position'` rows they never
 * asked for, and calling those "extra grants" beside a role name is misleading. Splits the active
 * grants into what a position inherited for them and what was granted by some other means
 * (a hand-grant, an elevation, an owner-equivalent, or an unrecorded pre-migration row — anything
 * that is not `'position'`). Derived from `grantSource` alone, no new read.
 */
export function grantSummaryLine(grants: Pick<GrantRow, 'grantSource'>[]): string {
  let inherited = 0;
  let granted = 0;
  for (const g of grants) {
    if (g.grantSource === 'position') inherited += 1;
    else granted += 1;
  }
  return `${inherited} inherited from positions · ${granted} granted`;
}

/**
 * T-349 / DEF-456 §3.4. One line per capability and store. A `'position'` row is COVERED by an
 * ACTIVE `'grant'`/`'owner'` row for the same capability at its own store, or by one with a NULL
 * store (covers every store). A covered `'position'` row is not listed on its own — its covering
 * row's line carries the covered row's position provenance too (`alsoVia`), so the page can add
 * "also via Cashier at SmokeStore" beside it and hide its hold button. Pure: a re-shaping of the
 * rows the page already has, no query.
 *
 * ⚠️ **T-349 S2c item 2 — the cover is chosen, not found first.** An org-wide (NULL-store) cover
 * ALWAYS wins over a same-store cover, regardless of array order: the same preference as the
 * repo's own covering select (`packages/db/src/repo/access.ts`'s `ORDER BY store_id NULLS FIRST`,
 * §4b item 6), so the page and the "already held everywhere" banner agree. A plain `.find()` over
 * `others` picked whichever row `grantsForPerson` happened to return first, so the "also via …"
 * annotation could land on a different line after an UPDATE re-ordered the underlying scan.
 */
export interface FoldedGrant {
  grant: GrantWithSource;
  /** Every active `'position'` row this line's cover folds in — T-349 §4b item 2 (S2b): an
   *  org-wide (NULL-store) cover can fold MORE than one job (one per store), and every one of them
   *  must appear, not just the first. Empty on every uncovered row (every `'position'` line still
   *  shown is, by definition, uncovered — a covered one never gets its own `FoldedGrant`). */
  alsoVia: PositionDefaultSource[];
}

export function foldActiveGrants(grants: readonly GrantWithSource[]): FoldedGrant[] {
  const positions = grants.filter((g) => g.grantSource === 'position');
  const others = grants.filter((g) => g.grantSource !== 'position');

  const alsoViaByOtherId = new Map<string, PositionDefaultSource[]>();
  const coveredPositionIds = new Set<string>();
  for (const position of positions) {
    // First, an org-wide cover (NULL store) — it wins even when a same-store cover also exists.
    // Only when there is none, a same-store cover applies.
    // T-349 S2d (D4) — the same-store lookup accepts `'grant' | 'owner'`, parity with the org-wide
    // lookup above. `person_grants_store_shape_check` forbids an `'owner'` row from carrying a
    // store today, so this arm is defensive rather than reachable — but the fold should not assume
    // a DB constraint it does not enforce itself, and the two lookups agreeing is what makes this
    // one function's rule, not two.
    const cover =
      others.find(
        (g) => g.grantName === position.grantName && (g.grantSource === 'grant' || g.grantSource === 'owner') && g.storeId === null,
      ) ??
      others.find(
        (g) =>
          g.grantName === position.grantName &&
          (g.grantSource === 'grant' || g.grantSource === 'owner') &&
          g.storeId === position.storeId,
      );
    if (cover) {
      coveredPositionIds.add(position.id);
      if (position.positionSource) {
        const list = alsoViaByOtherId.get(cover.id) ?? [];
        list.push(position.positionSource);
        alsoViaByOtherId.set(cover.id, list);
      }
    }
  }

  const otherLines = others.map((g) => ({ grant: g, alsoVia: alsoViaByOtherId.get(g.id) ?? [] }));
  const uncoveredPositionLines = positions
    .filter((p) => !coveredPositionIds.has(p.id))
    .map((p) => ({ grant: p, alsoVia: [] }));

  return [...otherLines, ...uncoveredPositionLines];
}

/**
 * T-256 / DEF-247 — mirrors `unlinkCredential`'s own check (`packages/auth/src/credentials-admin.ts`)
 * so the two revoke forms on this page read as one system. Grant writes are gated in THIS file's
 * layer, not `packages/auth` — see this module's own actions.ts header for why.
 */
export function requireRevokeReason(raw: string): string {
  const reason = raw.trim();
  if (!reason) {
    throw new Error('Revoking a grant needs a reason — a revoked grant nobody can explain is not an audit trail.');
  }
  return reason;
}

/**
 * ⭐ T-688 R7 - what ONE permission is, for ONE person, at ONE store. The person's access screen lists the same permissions as the global Access defaults grid (`capability-list.ts`) and
 * shows each row's state with this. Pure: takes the rows the page already has; no query. The order of the checks is the order of the sentence an administrator reads:
 * blocked wins over everything (it is what `authorize()` does), then the role, then a hand-given grant, then a position, then off.
 *
 * `storeId` is the store being looked at; null when the person has none (an org-scoped permission ignores it). A store-scoped grant counts only at its own store; a person-level one everywhere.
 */
export type PermissionState =
  | { kind: 'blocked'; block: PersonBlockView }
  | { kind: 'role' }
  | { kind: 'hand'; also: PositionDefaultSource[] }
  | { kind: 'position'; via: PositionDefaultSource[] }
  | { kind: 'off'; grantable: boolean };

export function permissionStateFor(args: {
  capability: Capability;
  role: Role | null;
  storeId: string | null;
  /** Active grant rows only (revokedAt null). */
  grants: readonly GrantWithSource[];
  blocks: readonly PersonBlockView[];
}): PermissionState {
  const { capability, role, storeId, grants, blocks } = args;
  const scope = CAPABILITY_SCOPE[capability];
  const block = blocks.find((b) => b.capability === capability && (scope === 'store' ? b.storeId !== null && b.storeId === storeId : b.storeId === null));
  if (block) return { kind: 'blocked', block };
  if (role && CAPABILITY_MATRIX[capability][role]) return { kind: 'role' };
  if (grantsConfer(capability)) {
    const here = grants.filter(
      (g) => g.grantName === capability && g.revokedAt === null && (scope !== 'store' || g.storeId === null || g.storeId === storeId),
    );
    const position = here.filter((g) => g.grantSource === 'position' && g.positionSource !== null).map((g) => g.positionSource as PositionDefaultSource);
    if (here.some((g) => g.grantSource !== 'position')) return { kind: 'hand', also: position };
    if (here.length > 0) return { kind: 'position', via: position };
  }
  return { kind: 'off', grantable: grantsConfer(capability) };
}

/** T-688 R7 - the sentence that goes beside each row. Plain words; the position and store come from the default that justifies the row. */
export function permissionStateLine(state: PermissionState, formatDate: (d: Date) => string): string {
  switch (state.kind) {
    case 'blocked':
      return `Blocked for this person - by ${state.block.blockedByName}, ${formatDate(state.block.blockedAt)}, ${state.block.reason}`;
    case 'role':
      return 'On from role';
    case 'hand':
      return state.also.length > 0 ? `On, given to this person (also ${state.also.map((p) => `via ${p.positionName} at ${p.storeName}`).join(', ')})` : 'On, given to this person';
    case 'position':
      return state.via.length > 0 ? `On ${state.via.map((p) => `via ${p.positionName} at ${p.storeName}`).join(', ')}` : 'On via a position';
    case 'off':
      return state.grantable ? 'Off' : 'Off - comes only with the Admin role';
  }
}
