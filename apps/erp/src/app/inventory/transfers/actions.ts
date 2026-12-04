'use server';

/**
 * Server actions for the stock-transfers screen — T-167.
 *
 * Thin adapters: parse `FormData`, call the domain, revalidate. ⭐ **The actor comes from the
 * session, never the form** (T-138) — `tests/unit/no-client-supplied-actor.test.ts` fails the
 * build if that ever changes. Authorization itself is `transferNow`/`dispatch`/etc.'s own first
 * statement, not repeated here.
 */
import { revalidatePath } from 'next/cache';
import { INVENTORY_TRANSFER_RULES, INVENTORY_TRANSFER_VOID_RULES } from '@shareat/domain/field-rules';
import {
  assertFieldRules,
  dispatch,
  receiveTransfer,
  saveDraft,
  transferNow,
  voidTransfer,
} from '@shareat/domain';
import { requireActor } from '../../../lib/session';
import { withOrgPrincipal } from '../../expenses/lib';
import { can, verifyAdminApproval } from '@shareat/auth';
import { loadDestructiveTarget, recordApproval } from '@/lib/destructive';
import { redirectWithFlash } from '@/lib/flash';
import { errorMessage } from '@/lib/constraint-messages';
import { inventoryNav } from '../nav';

const nav = (fd: FormData) => inventoryNav(fd, ['all', 'draft', 'in_transit']);

function str(fd: FormData, key: string): string {
  const v = fd.get(key);
  return typeof v === 'string' ? v.trim() : '';
}

export async function createTransferAction(fd: FormData): Promise<void> {
  const actor = await requireActor('/inventory/transfers');
  const storeId = str(fd, 'storeId');
  const fromLocationId = str(fd, 'fromLocationId');
  const toLocationId = str(fd, 'toLocationId');
  const itemId = str(fd, 'itemId');
  const qty = str(fd, 'quantity');
  const mode = str(fd, 'mode');
  const note = str(fd, 'note');

  const input = {
    storeId,
    fromLocationId,
    toLocationId,
    // T-371 S3: the raw figure goes to the domain, which parses it after `authorize()` (R5).
    lines: [{ itemId, quantity: qty }],
    note: note || null,
    actor,
  };

  try {
    const result = await withOrgPrincipal(actor.orgId, async (tx) => {
      // T-440 S9 (iii): the field check runs only for a caller `transferNow`/`saveDraft`'s first authorize() would let in
      // ('transfer_stock' at this store); anyone else is refused by that gate before any field sentence.
      if (await can(tx, actor, 'transfer_stock', { storeId })) assertFieldRules(INVENTORY_TRANSFER_RULES, fd);
      return mode === 'two_step' ? saveDraft(tx, input) : transferNow(tx, input);
    });
    if (!result.ok) throw new Error(result.reason);
  } catch (err) {
    // DEF-280: a thrown server-action error reaches a production page as a digest; the sentence has to travel as a flash.
    return await redirectWithFlash('/inventory/transfers', nav(fd), { error: errorMessage(err) });
  }

  revalidatePath('/inventory/transfers');
}

export async function dispatchTransferAction(fd: FormData): Promise<void> {
  const actor = await requireActor('/inventory/transfers');
  const transferId = str(fd, 'transferId');
  try {
    const result = await withOrgPrincipal(actor.orgId, (tx) => dispatch(tx, actor, transferId));
    if (!result.ok) throw new Error(result.reason);
  } catch (err) {
    return await redirectWithFlash('/inventory/transfers', nav(fd), { error: errorMessage(err) });
  }
  revalidatePath('/inventory/transfers');
}

export async function receiveTransferAction(fd: FormData): Promise<void> {
  const actor = await requireActor('/inventory/transfers');
  const transferId = str(fd, 'transferId');
  try {
    const result = await withOrgPrincipal(actor.orgId, (tx) => receiveTransfer(tx, actor, transferId));
    if (!result.ok) throw new Error(result.reason);
  } catch (err) {
    return await redirectWithFlash('/inventory/transfers', nav(fd), { error: errorMessage(err) });
  }
  revalidatePath('/inventory/transfers');
}

export async function voidTransferAction(fd: FormData): Promise<void> {
  const actor = await requireActor('/inventory/transfers');
  const transferId = str(fd, 'transferId');
  const reason = str(fd, 'reason');
  try {
    // T-412 Tier P: an administrator's PIN, verified on the server against the RECORD's store.
    const target = await loadDestructiveTarget(actor, 'stock_transfer', transferId, ['void_transfer']);
    assertFieldRules(INVENTORY_TRANSFER_VOID_RULES, fd);
    const approval = await verifyAdminApproval(null, { actor, storeId: target.storeId, pin: str(fd, 'adminPin'), capability: 'void_transfer' });
    const result = await withOrgPrincipal(actor.orgId, async (tx) => {
      const voided = await voidTransfer(tx, actor, transferId, reason);
      if (voided.ok) await recordApproval(tx, actor, approval, { capability: 'void_transfer', entityType: 'stock_transfer', entityId: transferId, storeId: target.storeId });
      return voided;
    });
    if (!result.ok) throw new Error(result.reason);
  } catch (err) {
    return await redirectWithFlash('/inventory/transfers', nav(fd), { error: errorMessage(err) });
  }
  revalidatePath('/inventory/transfers');
  return await redirectWithFlash('/inventory/transfers', nav(fd), { ok: 'Transfer voided.' });
}
