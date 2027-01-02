'use server';

/**
 * T-805 - one of the two "print by itself" switches on the POS Printer page: the same columns Settings > Tablets saves, through `setTerminalPrinter`, which authorizes
 * `pair_pos_tablet` at the store FIRST and audits. Only the two switches are read from the request; the cash register is the one of this tablet's pairing.
 */
import { setTerminalPrinter } from '@shareat/domain';
import { posV2Repo } from '@shareat/db';
import { requireActor } from '@/lib/session';
import { actionErrorMessage } from '@/lib/constraint-messages';
import { tabletPairing } from '@/lib/pos-api';
import { withOrgPrincipal } from '../../expenses/lib';
import { loadOwnPrinting, type OwnPrinting } from './lib';

export type PrintByItselfResult = { ok: true; own: OwnPrinting } | { ok: false; error: string };

const NO_TILL = 'This tablet is not set up as a cash register.';

export async function setPrintByItselfAction(input: { autoPrintReceipt?: boolean; autoPrintTableCode?: boolean }): Promise<PrintByItselfResult> {
  const actor = await requireActor('/pos');
  try {
    const pairing = await tabletPairing();
    if (!pairing || pairing.orgId !== actor.orgId) return { ok: false, error: NO_TILL };
    const saved = await withOrgPrincipal(actor.orgId, async (tx) => {
      const till = await posV2Repo.getTerminalForPairing(tx, actor.orgId, pairing.storeId, pairing.pairingId);
      if (!till) return false;
      await setTerminalPrinter(tx, actor, {
        storeId: pairing.storeId,
        terminalId: till.id,
        ...(input?.autoPrintReceipt === undefined ? {} : { autoPrintReceipt: input.autoPrintReceipt }),
        ...(input?.autoPrintTableCode === undefined ? {} : { autoPrintTableCode: input.autoPrintTableCode }),
      });
      return true;
    });
    const own = saved ? await loadOwnPrinting(actor) : null;
    return own ? { ok: true, own } : { ok: false, error: NO_TILL };
  } catch (err) {
    return { ok: false, error: actionErrorMessage(err, 'setPrintByItselfAction') };
  }
}
