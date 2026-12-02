'use server';

/**
 * Server actions for `/menu/refill-rules`. T-669 S2. No rule is re-implemented here: `setRefillTimings` and `copyRefillTimings` authorize
 * `manage_store_settings` at the store FIRST and own every number bounds, refusal sentence and audit row. Each action redirects AFTER its `try`.
 * Both are safe to repeat (the same numbers again are simply saved again), so they carry no request key.
 */
import { refuse } from '@shareat/db';
import { revalidatePath } from 'next/cache';
import { authorize } from '@shareat/auth';
import { assertFieldRules, copyRefillTimings, setRefillTimings } from '@shareat/domain';
import { POS_REFILL_RULES } from '@shareat/domain/field-rules';
import { requireActor } from '../../../lib/session';
import { errorMessage } from '../../../lib/constraint-messages';
import { redirectWithFlash } from '../../../lib/flash';
import { keepTyping } from '../../../lib/keep-typing';
import { withOrgPrincipal } from '../lib';
import { REFILL_RULES_EDIT } from './typed-forms';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const page = (storeId: string): string => (UUID.test(storeId) ? `/menu/refill-rules?store=${storeId}` : '/menu/refill-rules');

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}
/** A box text as the number the domain judges: a blank or non-numeric box becomes NaN, which the domain refuses in words. */
const num = (v: unknown): number => (typeof v === 'string' && v.trim() !== '' ? Number(v) : typeof v === 'number' ? v : Number.NaN);

export async function saveRefillRulesAction(fd: FormData): Promise<void> {
  const storeId = str(fd, 'storeId');
  const actor = await requireActor(page(storeId));
  let ok: string;
  try {
    if (!UUID.test(storeId)) throw refuse(`saveRefillRulesAction: store ${storeId} is not an id`, 'Pick a store.');
    // Authorize first (the rules are judged after the gate, T-440 S9); the domain call decides again.
    await withOrgPrincipal(actor.orgId, (tx) => authorize(tx, actor, 'manage_store_settings', { storeId }));
    const checked = assertFieldRules(POS_REFILL_RULES, fd);
    await withOrgPrincipal(actor.orgId, (tx) =>
      setRefillTimings(tx, actor, { storeId, cooldownSeconds: num(checked.cooldownSeconds), kitchenMinutes: num(checked.kitchenMinutes), firstServingMinutes: num(checked.firstServingMinutes) }),
    );
    ok = 'Refill rules saved for this store.';
  } catch (err) {
    // T-389: a refused save reopens the Edit with what was typed
    return await redirectWithFlash(page(storeId), {}, { error: errorMessage(err), typed: keepTyping(fd, REFILL_RULES_EDIT, storeId, { actorId: actor.personId, stale: false }) });
  }
  revalidatePath('/menu/refill-rules');
  return await redirectWithFlash(page(storeId), {}, { ok });
}

export async function copyRefillRulesAction(fd: FormData): Promise<void> {
  const storeId = str(fd, 'storeId');
  const actor = await requireActor(page(storeId));
  let ok: string;
  try {
    const t = await withOrgPrincipal(actor.orgId, (tx) => copyRefillTimings(tx, actor, { sourceStoreId: str(fd, 'sourceStoreId'), targetStoreId: storeId }));
    ok = `Copied: ${t.cooldownSeconds} seconds between refills, ${t.kitchenMinutes} minutes in the kitchen, ${t.firstServingMinutes} minutes for the first serving.`;
  } catch (err) {
    return await redirectWithFlash(page(storeId), {}, { error: errorMessage(err) });
  }
  revalidatePath('/menu/refill-rules');
  return await redirectWithFlash(page(storeId), {}, { ok });
}
