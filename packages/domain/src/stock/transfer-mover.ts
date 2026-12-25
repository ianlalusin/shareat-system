/**
 * The one mover between two rooms of a store: header, lines and both legs in one step. `transferNow` and `putAway` call it after their own
 * checks; it authorizes nothing and is deliberately not exported from the package.
 */
import { stockTransfersRepo, type Tx } from '@shareat/db';
import { fromThousandths, quantity, toThousandths, type Quantity } from './quantity';
import { recordMovement } from './record-movement';

/** T-371 G3: negated in scaled bigint and minted by the one mint, never a string flip cast to the brand. */
export function negate(q: Quantity): Quantity {
  return fromThousandths(-toThousandths(q));
}

export interface MoveInput {
  readonly orgId: string;
  readonly storeId: string;
  readonly fromLocationId: string;
  readonly toLocationId: string;
  readonly lines: readonly { readonly itemId: string; readonly quantity: Quantity }[];
  readonly note?: string | null;
  readonly actor: { readonly personId: string };
  readonly now: Date;
}

export async function moveNow(tx: Tx, input: MoveInput): Promise<{ transferId: string }> {
  const { orgId, now } = input;
  const personId = input.actor.personId;
  // ⭐ Header, movements and lines all agree on `now` from the start — `received` with its
  // dispatched/received timestamps set in this ONE insert, never a later update. The shape
  // checks (`stock_transfers_dispatched_when_in_transit_check` etc.) require the timestamp the
  // MOMENT status says `received`; there is no valid intermediate row a two-step create-then-
  // update could pass through.
  const { id: transferId } = await stockTransfersRepo.createTransfer(tx, {
    orgId,
    storeId: input.storeId,
    fromLocationId: input.fromLocationId,
    toLocationId: input.toLocationId,
    mode: 'immediate',
    status: 'received',
    dispatchedAt: now,
    dispatchedBy: personId,
    receivedAt: now,
    receivedBy: personId,
    note: input.note ?? null,
    createdBy: personId,
    lines: input.lines.map((l, i) => ({ lineNo: String(i + 1), itemId: l.itemId, quantity: l.quantity })),
  });

  for (const line of await stockTransfersRepo.getTransferLines(tx, transferId)) {
    const outMovement = await recordMovement(tx, {
      orgId,
      storeId: input.storeId,
      locationId: input.fromLocationId,
      itemId: line.itemId,
      movedAt: now,
      quantity: negate(quantity(line.quantity)),
      kind: 'transfer_out',
      sourceType: 'stock_transfer',
      sourceId: transferId,
      createdBy: personId,
    });
    await stockTransfersRepo.setLineOutMovement(tx, line.id, outMovement.id);

    const inMovement = await recordMovement(tx, {
      orgId,
      storeId: input.storeId,
      locationId: input.toLocationId,
      itemId: line.itemId,
      movedAt: now,
      quantity: quantity(line.quantity),
      kind: 'transfer_in',
      sourceType: 'stock_transfer',
      sourceId: transferId,
      createdBy: personId,
    });
    await stockTransfersRepo.setLineInMovement(tx, line.id, inMovement.id);
  }

  return { transferId };
}
