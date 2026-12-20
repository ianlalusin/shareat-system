'use server';

/**
 * Server actions for the Tablets page (`/settings/tablets`; was `/settings/pos-tablet`). T-464, docs/tasks/464-pos-tablet-sign-in.md s2.
 *
 * T-667 S3: setting a tablet up moved to `/tablet-setup` (`tablet-setup/actions.ts`); this file keeps only Un-pair.
 *
 * ⛔ No rule is re-implemented here. `unpairPosTablet` calls `authorize(tx, actor, 'pair_pos_tablet', { storeId })`
 * as their own first statement and own every refusal sentence; these actions read the form, call them, and show the sentence.
 * The pairing id and the retyped name are the ONLY things read from the form; the capability is checked at the store the server resolves.
 */
import { authorize, unpairPosTablet } from '@shareat/auth';
import { posTabletPairingsRepo, refuse } from '@shareat/db';
import { createFirestoreTerminalDriver } from '@shareat/sync-firestore';
import { requireActor } from '../../../lib/session';
import { errorMessage } from '../../../lib/constraint-messages';
import { redirectWithFlash } from '../../../lib/flash';
import { retypeRefusalError } from '@/lib/destructive';
import { retypeMatches } from '@/lib/retype';
import { withOrgPrincipal } from '../../expenses/lib';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

/**
 * Un-pair a tablet (works from any device: it is how a lost tablet is cut off). Tier R confirm (bible row 329): the manager retypes
 * the tablet's label, compared with the label the SERVER loads for that pairing - never one from the form.
 */
export async function unpairPosTabletAction(fd: FormData): Promise<void> {
  const actor = await requireActor('/settings/tablets');
  const pairingId = str(fd, 'pairingId');
  try {
    // A forged non-uuid id is "not paired", never a database syntax error.
    const row = UUID.test(pairingId)
      ? await withOrgPrincipal(actor.orgId, (tx) => posTabletPairingsRepo.getById(tx, actor.orgId, pairingId))
      : undefined;
    if (!row) throw refuse(`unpairPosTabletAction: pairing ${pairingId} not in org`, 'That tablet is not paired any more.');
    // Authorize at the RECORD's store before the confirm is looked at: someone who may not un-pair learns nothing about the label.
    await withOrgPrincipal(actor.orgId, (tx) => authorize(tx, actor, 'pair_pos_tablet', { storeId: row.storeId }));
    if (!retypeMatches(str(fd, 'confirmName'), row.label)) throw retypeRefusalError(row.label);
    await withOrgPrincipal(actor.orgId, (tx) => unpairPosTablet(tx, actor, { pairingId, confirmLabel: str(fd, 'confirmName'), terminalDriver: createFirestoreTerminalDriver() }));
  } catch (err) {
    return await redirectWithFlash('/settings/tablets', {}, { error: errorMessage(err) });
  }
  return await redirectWithFlash('/settings/tablets', {}, { ok: 'Tablet removed. It is signed out and will show the email sign-in again.' });
}
