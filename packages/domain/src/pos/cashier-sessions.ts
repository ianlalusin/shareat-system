/**
 * T-676 R4/R7 - "Cashier tablets signed in at once", a per-store setting (Ian, 4 Dec 2026: "add a switch to tablet settings how many concurrent sessions is allowed,
 * default to 1 when not set"). Kept on `pos_stores.max_cashier_sessions` (migration 0310), 1 to 10, default 1 - the pattern of T-669 refill timings.
 *
 * This module only STORES the number. The rule that USES it is the sign-in (`runStaffCodeSignIn`): when a new cashier PIN sign-in would put more tablets signed in than
 * the limit, the OLDEST signed-in tablet is signed out ('superseded'). Lowering the limit takes effect at the next sign-in; nobody is signed out when it is saved.
 * Write: `authorize('manage_store_settings')` at the store FIRST, then the number is judged, one `pos.cashier_session_limit_set` audit row (before and after), state_version bump.
 */
import { auditLogRepo, posStoreModeRepo, posV2Repo, type Tx } from '@shareat/db';
import { authorize, type Actor } from '@shareat/auth';
import { uuidInput, wholeNumber } from './shared';

const CAPABILITY = 'manage_store_settings' as const;

export const CASHIER_SESSIONS_DEFAULT = 1;
export const CASHIER_SESSIONS_MAX = 10;

/** The limit in force at a store: its saved number, or 1 when the store has no switch row. */
export async function getMaxCashierSessions(tx: Tx, orgId: string, storeId: string): Promise<number> {
  return (await posV2Repo.getMaxCashierSessions(tx, orgId, storeId)) ?? CASHIER_SESSIONS_DEFAULT;
}

export async function setMaxCashierSessions(tx: Tx, actor: Actor, input: { storeId: string; limit: unknown }): Promise<{ limit: number; wrote: boolean }> {
  const storeId = uuidInput(input.storeId, 'That store');
  await authorize(tx, actor, CAPABILITY, { storeId });
  const limit = wholeNumber(input.limit, { what: 'Cashier tablets signed in at once', min: 1, max: CASHIER_SESSIONS_MAX });
  const { row } = await posStoreModeRepo.ensureOffRow(tx, { orgId: actor.orgId, storeId, changedBy: actor.personId });
  if (row.maxCashierSessions === limit) return { limit, wrote: false };
  await posStoreModeRepo.setMaxCashierSessions(tx, actor.orgId, storeId, { limit, changedBy: actor.personId });
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'pos.cashier_session_limit_set',
    storeId,
    entityId: row.id,
    before: { maxCashierSessions: row.maxCashierSessions },
    after: { maxCashierSessions: limit },
    source: 'web',
  });
  return { limit, wrote: true };
}
