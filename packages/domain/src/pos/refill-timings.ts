/**
 * T-669 S2 - a store's refill TIMINGS (Ian, 30 Nov 2026: refill pacing is a real setting and all three values are STORE SCOPED).
 *
 * Three numbers per store, kept on `pos_stores` (migration 0304) with the company defaults when nothing was ever saved:
 *   cooldownSeconds   60  a table waits this long after its last SERVED refill before asking again (0 = no pacing); v1 anchors it on the serve, not the order.
 *   kitchenMinutes    10  a refill still in the kitchen this long lets the table ask again (v1 valve 1).
 *   firstServingMinutes 20 the first serving still pending this long lets the table ask again (v1 valve 2).
 *
 * This module only STORES them. The POS warns on them and never blocks (Ian, 1 Dec 2026: "Warn staff, let them send"); that is T-670, which reads `getRefillTimings`.
 * Writes: `authorize('manage_store_settings')` at the store FIRST, then the numbers are judged, one `pos.refill_timings_set` audit row (before and after) and a state_version bump.
 */
import { auditLogRepo, posStoreModeRepo, type Tx } from '@shareat/db';
import { authorize, type Actor } from '@shareat/auth';
import { refuse } from '../shared/refusal';
import { uuidInput, wholeNumber } from './shared';

const CAPABILITY = 'manage_store_settings' as const;

export interface RefillTimings {
  readonly cooldownSeconds: number;
  readonly kitchenMinutes: number;
  readonly firstServingMinutes: number;
}
/** The company defaults: v1's 60 s, 10 min and 20 min. The only place these numbers are written down. */
export const REFILL_TIMING_DEFAULTS: RefillTimings = { cooldownSeconds: 60, kitchenMinutes: 10, firstServingMinutes: 20 };
export const REFILL_COOLDOWN_MAX_SECONDS = 600;
export const REFILL_MINUTES_MAX = 120;

/**
 * The refill timings in force at a store. `at` is accepted so callers (T-670) already pass the moment they judge; the values are the store's current setting
 * (a change applies from when it is saved, and the audit log keeps the history). A store with no switch row, or one never set, answers the defaults.
 */
export async function getRefillTimings(tx: Tx, orgId: string, storeId: string, at: Date): Promise<RefillTimings> {
  void at;
  const row = await posStoreModeRepo.getRefillTimings(tx, orgId, storeId);
  if (!row) return REFILL_TIMING_DEFAULTS;
  return { cooldownSeconds: row.cooldownSeconds, kitchenMinutes: row.kitchenMinutes, firstServingMinutes: row.firstServingMinutes };
}

/** True once a manager saved or copied the timings at this store (the store-menu checklist reads it). */
export async function refillTimingsAreSet(tx: Tx, orgId: string, storeId: string): Promise<boolean> {
  return (await posStoreModeRepo.getRefillTimings(tx, orgId, storeId))?.set ?? false;
}

function judge(input: { cooldownSeconds: unknown; kitchenMinutes: unknown; firstServingMinutes: unknown }): RefillTimings {
  return {
    cooldownSeconds: wholeNumber(input.cooldownSeconds, { what: 'The wait between refills (seconds)', min: 0, max: REFILL_COOLDOWN_MAX_SECONDS }),
    kitchenMinutes: wholeNumber(input.kitchenMinutes, { what: 'The minutes a refill may stay in the kitchen', min: 1, max: REFILL_MINUTES_MAX }),
    firstServingMinutes: wholeNumber(input.firstServingMinutes, { what: 'The minutes the first serving may stay pending', min: 1, max: REFILL_MINUTES_MAX }),
  };
}

async function write(tx: Tx, actor: Actor, storeId: string, next: RefillTimings, via: string): Promise<RefillTimings> {
  const { row } = await posStoreModeRepo.ensureOffRow(tx, { orgId: actor.orgId, storeId, changedBy: actor.personId });
  const before = { cooldownSeconds: row.refillCooldownSeconds, kitchenMinutes: row.refillKitchenMinutes, firstServingMinutes: row.refillFirstServingMinutes, set: row.refillTimingsSet };
  await posStoreModeRepo.setRefillTimings(tx, actor.orgId, storeId, { ...next, changedBy: actor.personId });
  await auditLogRepo.append(tx, actor.orgId, {
    actorPersonId: actor.personId,
    action: 'pos.refill_timings_set',
    storeId,
    entityId: row.id,
    before,
    after: { ...next, set: true, via },
    source: 'web',
  });
  return next;
}

/** Save a store's three refill timings. The caller runs it in one transaction. */
export async function setRefillTimings(
  tx: Tx,
  actor: Actor,
  input: { storeId: string; cooldownSeconds: unknown; kitchenMinutes: unknown; firstServingMinutes: unknown },
): Promise<RefillTimings> {
  const storeId = uuidInput(input.storeId, 'That store');
  await authorize(tx, actor, CAPABILITY, { storeId });
  return write(tx, actor, storeId, judge(input), 'saved');
}

/** Copy the source store's timings (its defaults if it never set any) onto the target. Needs the right at BOTH stores; the target's own values are replaced. */
export async function copyRefillTimings(tx: Tx, actor: Actor, input: { sourceStoreId: string; targetStoreId: string }): Promise<RefillTimings> {
  const sourceStoreId = uuidInput(input.sourceStoreId, 'The store to copy from');
  const targetStoreId = uuidInput(input.targetStoreId, 'That store');
  await authorize(tx, actor, CAPABILITY, { storeId: targetStoreId });
  await authorize(tx, actor, CAPABILITY, { storeId: sourceStoreId });
  if (sourceStoreId === targetStoreId) throw refuse('copyRefillTimings: same store', 'Pick a different store to copy from.');
  const next = await getRefillTimings(tx, actor.orgId, sourceStoreId, new Date());
  return write(tx, actor, targetStoreId, next, `copied from ${sourceStoreId}`);
}
