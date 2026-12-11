/**
 * T-695 - what ONE person holds, per permission, as the person table shows it: the role, the jobs (position defaults), the permissions given or taken away for this person alone.
 * Read-only and built from reads that already exist (role, position defaults of the open employments, hand grants, blocks). The decision `authorize()` makes is the same rule:
 * blocked wins, then the role matrix OR a grant (a job default is the grant `reconcilePositionGrants` writes, read here from the default itself).
 * Pure `computePermissionRows` + one loader; the app adds labels and groups. A test pins `personHere` against `heldCapabilities`.
 */
import { CAPABILITY_MATRIX, CAPABILITY_SCOPE, grantsConfer, type Capability, type Role } from '@shareat/auth';
import { accessRepo, personCapabilityBlocksRepo, personsRepo, positionDefaultsRepo, type Tx } from '@shareat/db';

/** The reason prefix that marks an exception written by an "All stores" switch, so a store added later can inherit it. */
export const ALL_STORES_PREFIX = personCapabilityBlocksRepo.ALL_STORES_PREFIX;

export interface PermissionException {
  readonly kind: 'grant' | 'block';
  readonly id: string;
  /** null = every store (a person-level grant, or an organisation-wide block). */
  readonly storeId: string | null;
  readonly reason: string;
  readonly by: string;
  readonly at: Date;
}

export interface PermissionRowData {
  readonly capability: Capability;
  readonly scope: 'store' | 'org' | 'platform';
  readonly roleGives: boolean;
  readonly jobHere: boolean;
  readonly jobAllStores: boolean | 'mixed';
  readonly personHere: boolean;
  readonly personAllStores: boolean | 'mixed';
  /** The role's name when it is the role that gives it, else null. */
  readonly roleName: string | null;
  /** Jobs (at the store looked at; any store for an org-level permission) whose defaults give it. */
  readonly jobNames: readonly string[];
  readonly blockedHere: boolean;
  readonly blockedAllStores: boolean | 'mixed';
  readonly blockedStoreNames: readonly string[];
  readonly offStoreNames: readonly string[];
  readonly onStoreNames: readonly string[];
  readonly exceptions: readonly PermissionException[];
}

export interface PersonPermissionState {
  readonly personId: string;
  readonly role: Role | null;
  /** The stores this person is assigned to (store scope), in name order. */
  readonly stores: ReadonlyArray<{ id: string; name: string }>;
  readonly jobs: ReadonlyArray<{ storeId: string; positionName: string; capabilities: readonly string[] }>;
  /** Active grants only, with the hand-given ones marked by `grantSource`. */
  readonly grants: ReadonlyArray<{ id: string; grantName: string; storeId: string | null; grantSource: string | null; grantedBy: string | null; grantedAt: Date }>;
  readonly blocks: ReadonlyArray<{ id: string; capability: string; storeId: string | null; reason: string; blockedByName: string; blockedAt: Date }>;
  readonly names: ReadonlyMap<string, string>;
}

const isHand = (source: string | null) => source !== 'position';

export async function loadPersonPermissionState(tx: Tx, orgId: string, personId: string): Promise<PersonPermissionState> {
  const [role, scoped, jobs, allGrants, blocks, allStores] = await Promise.all([
    accessRepo.activeRoleForPerson(tx, personId, orgId),
    accessRepo.storeIdsForPerson(tx, personId),
    positionDefaultsRepo.jobsForPerson(tx, personId),
    accessRepo.grantsForPerson(tx, personId),
    personCapabilityBlocksRepo.activeBlocksForPerson(tx, personId),
    accessRepo.listStoreNames(tx, orgId),
  ]);
  const held = new Set(scoped);
  const stores = allStores.filter((s) => held.has(s.id));
  const grants = allGrants.filter((g) => g.revokedAt === null);
  const names = new Map<string, string>();
  for (const id of new Set(grants.map((g) => g.grantedBy).filter((x): x is string => x !== null))) {
    const p = await personsRepo.getPersonById(tx, orgId, id);
    if (p) names.set(id, p.displayName);
  }
  return {
    personId,
    role: (role?.role as Role | undefined) ?? null,
    stores,
    jobs: jobs.map((j) => ({ storeId: j.storeId, positionName: j.positionName, capabilities: j.capabilities })),
    grants: grants.map((g) => ({ id: g.id, grantName: g.grantName, storeId: g.storeId, grantSource: g.grantSource, grantedBy: g.grantedBy, grantedAt: g.grantedAt })),
    blocks: blocks.map((b) => ({ id: b.id, capability: b.capability, storeId: b.storeId, reason: b.reason, blockedByName: b.blockedByName, blockedAt: b.blockedAt })),
    names,
  };
}

function tri(values: readonly boolean[]): boolean | 'mixed' {
  if (values.length === 0) return false;
  if (values.every(Boolean)) return true;
  return values.some(Boolean) ? 'mixed' : false;
}

/** Does the JOB (role matrix or a position default) give `capability` at `storeId`? An org-level permission is given when the role or any job anywhere gives it. */
export function jobGives(state: PersonPermissionState, capability: Capability, storeId: string | null): boolean {
  if (state.role && CAPABILITY_MATRIX[capability][state.role]) return true;
  const scope = CAPABILITY_SCOPE[capability];
  return state.jobs.some((j) => j.capabilities.includes(capability) && (scope !== 'store' || j.storeId === storeId));
}

/** What the person holds at `storeId` (null = organisation level), optionally pretending some exceptions (by id) are gone. Blocked wins; super_admin is never blocked. */
export function personHolds(state: PersonPermissionState, capability: Capability, storeId: string | null, without: ReadonlySet<string> = new Set()): boolean {
  const scope = CAPABILITY_SCOPE[capability];
  const blocked =
    state.role !== 'super_admin' &&
    state.blocks.some((b) => !without.has(b.id) && b.capability === capability && (scope === 'store' ? b.storeId !== null && b.storeId === storeId : b.storeId === null));
  if (blocked) return false;
  if (jobGives(state, capability, storeId)) return true;
  if (!grantsConfer(capability)) return false;
  return state.grants.some((g) => !without.has(g.id) && isHand(g.grantSource) && g.grantName === capability && (scope !== 'store' || g.storeId === null || g.storeId === storeId));
}

export function computePermissionRows(state: PersonPermissionState, capabilities: readonly Capability[], storeId: string | null): PermissionRowData[] {
  const storeIds = state.stores.map((s) => s.id);
  return capabilities.map((capability) => {
    const scope = CAPABILITY_SCOPE[capability];
    const roleGives = state.role !== null && CAPABILITY_MATRIX[capability][state.role];
    const at = scope === 'store' ? storeId : null;
    const perStore = scope === 'store' ? storeIds : [null];
    const blockedAt = (s: string | null) => state.blocks.some((b) => b.capability === capability && (scope === 'store' ? b.storeId !== null && b.storeId === s : b.storeId === null));
    const jobNames = state.jobs
      .filter((j) => j.capabilities.includes(capability) && (scope !== 'store' || j.storeId === storeId))
      .map((j) => j.positionName);
    const exceptions: PermissionException[] = [
      ...state.grants
        .filter((g) => isHand(g.grantSource) && g.grantSource === 'grant' && g.grantName === capability)
        .map((g) => ({ kind: 'grant' as const, id: g.id, storeId: g.storeId, reason: '', by: g.grantedBy ? (state.names.get(g.grantedBy) ?? '') : '', at: g.grantedAt })),
      ...state.blocks.filter((b) => b.capability === capability).map((b) => ({ kind: 'block' as const, id: b.id, storeId: b.storeId, reason: b.reason, by: b.blockedByName, at: b.blockedAt })),
    ];
    return {
      capability,
      scope,
      roleGives,
      jobHere: jobGives(state, capability, at),
      jobAllStores: tri(perStore.map((s) => jobGives(state, capability, s))),
      personHere: personHolds(state, capability, at),
      personAllStores: tri(perStore.map((s) => personHolds(state, capability, s))),
      roleName: roleGives ? state.role : null,
      jobNames: [...new Set(jobNames)],
      blockedHere: blockedAt(at),
      blockedAllStores: tri(perStore.map(blockedAt)),
      blockedStoreNames: scope === 'store' ? state.stores.filter((s) => blockedAt(s.id)).map((s) => s.name) : [],
      offStoreNames: scope === 'store' ? state.stores.filter((s) => !personHolds(state, capability, s.id)).map((s) => s.name) : [],
      onStoreNames: scope === 'store' ? state.stores.filter((s) => personHolds(state, capability, s.id)).map((s) => s.name) : [],
      exceptions,
    };
  });
}
