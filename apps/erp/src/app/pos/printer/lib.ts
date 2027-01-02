/** T-805 - what the Printer page shows of this tablet's own cash register: the two "print by itself" settings. The register comes from the pairing, never from the request. */
import { heldCapabilities, type Actor } from '@shareat/auth';
import { posV2Repo } from '@shareat/db';
import { tabletPairing } from '@/lib/pos-api';
import { withOrgPrincipal } from '../../expenses/lib';

export interface OwnPrinting {
  autoPrintReceipt: boolean;
  autoPrintTableCode: boolean;
  /** Holds `pair_pos_tablet` at the store; `setTerminalPrinter` checks it again on a save. */
  canChange: boolean;
}

/** Null when this browser is no paired till of this organisation, or its tablet acts as no cash register. */
export async function loadOwnPrinting(actor: Actor): Promise<OwnPrinting | null> {
  const pairing = await tabletPairing();
  if (!pairing || pairing.orgId !== actor.orgId) return null;
  return withOrgPrincipal(actor.orgId, async (tx) => {
    const till = await posV2Repo.getTerminalForPairing(tx, actor.orgId, pairing.storeId, pairing.pairingId);
    if (!till) return null;
    const held = await heldCapabilities(tx, actor, pairing.storeId);
    return { autoPrintReceipt: till.autoPrintReceipt, autoPrintTableCode: till.autoPrintTableCode, canChange: held.has('pair_pos_tablet') };
  });
}
