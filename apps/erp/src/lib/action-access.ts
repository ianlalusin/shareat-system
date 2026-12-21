/**
 * Non-logging server helpers for hiding action buttons/forms the viewer cannot execute.
 *
 * - Always calls non-logging `can()` from `@shareat/auth` (never `authorize()`, so a page view never writes denial rows).
 * - Always accepts an explicit `storeId` for store-scoped capabilities (never checks org-wide unions on a single-store record).
 * - Unknown action keys fail closed (`false`).
 */
import { can, type Actor } from '@shareat/auth';
import type { Tx } from '@shareat/db';
import { withOrgPrincipal } from '../app/expenses/lib';
import { ACTION_CAPABILITY, type ActionKey, type ActionRequirement } from './action-capability';

/** Evaluates a single action requirement inside an existing transaction without logging denials. */
export async function canAct(
  tx: Tx,
  actor: Actor,
  key: ActionKey,
  storeId?: string,
): Promise<boolean> {
  const req = ACTION_CAPABILITY[key] as ActionRequirement | undefined;
  if (req === undefined) return false;
  if (req === null || req === 'admin-pin') return true;
  const scope = storeId ? { storeId } : {};
  if (typeof req === 'string') return can(tx, actor, req, scope);
  if ('allOf' in req) {
    for (const cap of req.allOf) {
      if (!(await can(tx, actor, cap, scope))) return false;
    }
    return true;
  }
  for (const cap of req) {
    if (await can(tx, actor, cap, scope)) return true;
  }
  return false;
}

/** Evaluates multiple action keys in a single `withOrgPrincipal` transaction. */
export async function actionsAllowed<K extends ActionKey>(
  actor: Actor,
  keys: readonly K[],
  storeId?: string,
): Promise<Record<K, boolean>> {
  return withOrgPrincipal(actor.orgId, async (tx) => {
    const entries = await Promise.all(keys.map(async (k) => [k, await canAct(tx, actor, k, storeId)] as const));
    return Object.fromEntries(entries) as Record<K, boolean>;
  });
}
