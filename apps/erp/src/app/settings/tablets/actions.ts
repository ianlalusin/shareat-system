'use server';

/**
 * Server actions for `/settings/tablets`. T-667 S5.
 *
 * Rename: the pairing id and the new name are the ONLY things read from the form. The tablet is loaded and `pair_pos_tablet` is authorized at THAT
 * tablet's store (never a store the form names) BEFORE the field rule is looked at, so someone who may not rename learns nothing; then
 * `renameStoreTablet` checks the same 1-60 character rule again, authorizes again, and writes the audit row. This file shows its sentence.
 * Remove a tablet is `unpairPosTabletAction` (settings/pos-tablet/actions.ts), which also lands back here.
 */
import { authorize } from '@shareat/auth';
import { posTabletPairingsRepo, refuse } from '@shareat/db';
import { renameStoreTablet, assertFieldRules, setMaxCashierSessions } from '@shareat/domain';
import { TABLET_SETUP_RULES } from '@shareat/domain/field-rules';
import { requireActor } from '../../../lib/session';
import { errorMessage } from '../../../lib/constraint-messages';
import { redirectWithFlash } from '../../../lib/flash';
import { withOrgPrincipal } from '../../expenses/lib';

const PAGE = '/settings/tablets';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

/** T-676 R7: save the store's "cashier tablets signed in at once". `setMaxCashierSessions` authorizes manage_store_settings at the store, judges the number and writes the audit row. */
export async function setCashierLimitAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  const storeId = str(fd, 'storeId');
  let ok: string;
  try {
    if (!UUID.test(storeId)) throw refuse(`setCashierLimitAction: store ${storeId} is not an id`, 'Pick a store.');
    const { limit } = await withOrgPrincipal(actor.orgId, (tx) => setMaxCashierSessions(tx, actor, { storeId, limit: /^[0-9]{1,2}$/.test(str(fd, 'limit')) ? parseInt(str(fd, 'limit'), 10) : null }));
    ok = `Up to ${limit} cashier ${limit === 1 ? 'tablet' : 'tablets'} can be signed in at once.`;
  } catch (err) {
    return await redirectWithFlash(PAGE, {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash(PAGE, {}, { ok });
}

export async function renameTabletAction(fd: FormData): Promise<void> {
  const actor = await requireActor(PAGE);
  const pairingId = str(fd, 'pairingId');
  let ok: string;
  try {
    // A forged non-uuid id is "not set up", never a database syntax error.
    const row = UUID.test(pairingId) ? await withOrgPrincipal(actor.orgId, (tx) => posTabletPairingsRepo.getById(tx, actor.orgId, pairingId)) : undefined;
    if (!row) throw refuse(`renameTabletAction: pairing ${pairingId} not in org`, 'That tablet is not set up any more.');
    await withOrgPrincipal(actor.orgId, (tx) => authorize(tx, actor, 'pair_pos_tablet', { storeId: row.storeId }));
    assertFieldRules(TABLET_SETUP_RULES, fd);
    const { label } = await withOrgPrincipal(actor.orgId, (tx) => renameStoreTablet(tx, actor, { pairingId, label: str(fd, 'label') }));
    ok = `Tablet renamed to "${label}".`;
  } catch (err) {
    return await redirectWithFlash(PAGE, {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash(PAGE, {}, { ok });
}
