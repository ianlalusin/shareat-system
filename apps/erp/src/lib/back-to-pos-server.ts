import { resolvePosTablet, type Actor } from '@shareat/auth';
import type { Tx } from '@shareat/db';
import { backToPosVisible } from './back-to-pos';
import { heldStoresFor } from './held-stores';
import { readPosTabletToken } from './session';

/** Reads the tablet cookie and the person's POS store rights, inside the caller's org-principalled transaction. Never throws: no link is the safe failure. */
export async function showBackToPos(tx: Tx, actor: Actor, held: ReadonlySet<string>): Promise<boolean> {
  try {
    const token = await readPosTabletToken();
    const pairing = token ? await resolvePosTablet(tx, token) : null;
    // T-766 S1 (C1): no "Back to POS" on a tablet whose POS switch is off.
    const paired = pairing && pairing.posEnabled && pairing.orgId === actor.orgId ? pairing : null;
    const storesHeld = paired ? (await heldStoresFor(tx, actor, ['record_sale', 'serve_pos_ticket'])).map((s) => s.id) : [];
    return backToPosVisible({ pairedStoreId: paired?.storeId ?? null, storesHeld, holdsRecordSale: held.has('record_sale') });
  } catch {
    return false;
  }
}
