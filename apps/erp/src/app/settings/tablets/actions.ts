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
import { renameStoreTablet, assertFieldRules } from '@shareat/domain';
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
