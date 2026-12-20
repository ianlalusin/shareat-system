/**
 * T-704 S1 - the ONE copy of the rules `authorize()` / `can()` apply after the organisation check, as a REASON code.
 *
 * `decide()` (authorize.ts) feeds it facts one read at a time and turns the reason into today's refusal; `storesWhereAllowed()`
 * feeds it the same facts from memory, once for a whole list of stores. There is no second set of rules: change a rule here and
 * both readers change. The ORDER of the checks below is the order `decide()` has always had, so the same refusal wins as before.
 *
 * Facts are LAZY getters, not values: `decide()` must not read a grant when the matrix already allows, nor a scope row when the
 * role is refused, exactly as before. The refusal wording, the savepoint lookups and the denial log stay in authorize.ts.
 * Nothing here touches the database, the clock or a write.
 */
import { CAPABILITY_MATRIX, grantsConfer, type Capability, type CapabilityScope, type Role } from './capabilities';

export type DenyReason =
  | 'no_role'
  | 'not_active'
  | 'blocked'
  | 'role_may_not'
  | 'no_store'
  | 'store_not_in_org'
  | 'not_in_scope'
  | 'close_period_scope';

export interface DecisionFacts {
  /** The active role row with the person's account status; undefined when there is none. */
  role(): Promise<{ role: Role; accountStatus: string } | undefined>;
  /** An active per-person block (exact store equality for a store-scoped capability). Asked only when the rules need it. */
  blocked(): Promise<boolean>;
  /** An active grant of this capability that matches this store (person-level, or at this store). Asked only when the matrix refuses and a grant can confer it. */
  grantHeld(): Promise<boolean>;
  storeInOrg(): Promise<boolean>;
  inScope(): Promise<boolean>;
  /** A manager's scope covers every active store (close_period only). */
  coversWholeOrg(): Promise<boolean>;
}

/** null = allowed. `storeId` is exactly what the caller put in the context (undefined when absent). */
export async function decideReason(
  capability: Capability,
  scope: CapabilityScope,
  storeId: string | undefined,
  facts: DecisionFacts,
): Promise<DenyReason | null> {
  const active = await facts.role();
  if (!active) return 'no_role';
  // T-612: strict `!== 'active'`, so an unknown or missing status is a refusal, never an allow.
  if (active.accountStatus !== 'active') return 'not_active';
  const role = active.role;

  // T-688: a block wins over the matrix and every grant; super_admin is never blocked; a store-scoped capability with no store skips the lookup.
  if (role !== 'super_admin' && scope !== 'platform' && (scope === 'org' || storeId !== undefined)) {
    if (await facts.blocked()) return 'blocked';
  }

  // T-475 S3: a role-only capability is never conferred by a grant, so the grant lookup is skipped.
  const allowed = CAPABILITY_MATRIX[capability][role] || (grantsConfer(capability) && (await facts.grantHeld()));
  if (!allowed) return 'role_may_not';

  if (scope === 'store') {
    if (!storeId) return 'no_store';
    if (!(await facts.storeInOrg())) return 'store_not_in_org';
    if (!(await facts.inScope())) return 'not_in_scope';
  }

  if (capability === 'close_period' && role === 'manager') {
    if (!(await facts.coversWholeOrg())) return 'close_period_scope';
  }
  return null;
}
