/**
 * T-785 — Void delivery: its stock movements, cost layers and entry are undone in one transaction, then its bill can be voided.
 * Manager and up (`void_supplier_invoice`, the other half of undoing a purchase). Refused once any of it was used, sold or returned.
 */
import { authorize, type Actor } from '@shareat/auth';
import { apRepo, billedGoodsRepo, journalRepo, stockLayersRepo, type Tx } from '@shareat/db';
import { decimal, type Decimal } from '@shareat/core/money';
import { reverseEntry } from '../ledger/reverse-entry';
import { lineCost } from '../stock/layers';
import { closedStockPeriodSentence, closedStockPeriodSentenceToday } from '../stock/period-guard';
import { compareQuantity, fromThousandths, quantity, toThousandths } from '../stock/quantity';
import { recordMovement, withSoldOutBatch } from '../stock/record-movement';
import { gone, internalFault, refuse } from '../shared/refusal';

export async function voidDelivery(tx: Tx, actor: Actor, input: { deliveryId: string; reason: string }): Promise<void> {
  const found = await billedGoodsRepo.getBillDelivery(tx, actor.orgId, input.deliveryId);
  if (!found) throw gone(`voidDelivery: delivery ${input.deliveryId} does not exist`, 'delivery');
  await authorize(tx, actor, 'void_supplier_invoice', { storeId: found.store_id });

  const reason = input.reason.trim();
  if (!reason) throw refuse('voidDelivery: a reason is required', 'Say why this delivery is being voided.');

  // The bill row first, as every posting on a bill does, so a verification in flight is waited for.
  if (found.supplier_invoice_id) await apRepo.lockInvoiceForRecording(tx, actor.orgId, found.supplier_invoice_id);
  const delivery = await billedGoodsRepo.getBillDelivery(tx, actor.orgId, input.deliveryId, true);
  if (!delivery) throw internalFault(`voidDelivery: delivery ${input.deliveryId} vanished`);
  if (delivery.status === 'void') throw refuse('voidDelivery: already void', 'This delivery is already voided.');
  if (delivery.kind !== 'supplier' && delivery.kind !== 'purchase') {
    throw refuse(`voidDelivery: kind ${delivery.kind}`, 'A delivery from our own side is corrected where it was sent from.');
  }
  if (delivery.status === 'draft') {
    await billedGoodsRepo.markDeliveryVoid(tx, actor.orgId, delivery.id, actor.personId, reason);
    return;
  }

  const billId = delivery.supplier_invoice_id;
  if (billId && (await billedGoodsRepo.billPostings(tx, actor.orgId, billId)).some((p) => p.revalued)) {
    throw refuse(
      `voidDelivery: invoice ${billId} re-costed this delivery's stock`,
      "The bill's price changed what these goods cost. Void the expense on the bill first, then the delivery.",
    );
  }
  const now = new Date();
  const closed =
    (await closedStockPeriodSentence(tx, actor.orgId, delivery.delivered_on, 'voided')) ??
    (await closedStockPeriodSentenceToday(tx, actor.orgId, now, 'voided'));
  if (closed) throw refuse(`voidDelivery: ${closed}`, closed);

  const layers = await billedGoodsRepo.deliveryLayersForUpdate(tx, actor.orgId, delivery.id);
  if ((await billedGoodsRepo.standingConsumptions(tx, actor.orgId, delivery.id)) > 0) {
    throw refuse(`voidDelivery: delivery ${delivery.id} has consumed stock`, "Some of these goods were already used or sold, so this delivery can't be voided.");
  }
  if ((await billedGoodsRepo.liveReturnCount(tx, actor.orgId, delivery.id)) > 0) {
    throw refuse(`voidDelivery: delivery ${delivery.id} has a live return`, "Some of these goods were returned. Void the return first.");
  }
  const movements = await billedGoodsRepo.receiptMovements(tx, actor.orgId, delivery.id);
  for (const m of movements) {
    if (compareQuantity(quantity(m.on_hand), quantity(m.quantity)) < 0) {
      throw refuse(
        `voidDelivery: item ${m.item_id} has ${m.on_hand} in room ${m.location_id}, needs ${m.quantity}`,
        `${m.item_name} is no longer all in the room it was received into. Move it back first.`,
      );
    }
  }

  await withSoldOutBatch(tx, async () => {
    for (const m of movements) {
      const reversal = await recordMovement(tx, {
        orgId: actor.orgId,
        storeId: delivery.store_id,
        locationId: m.location_id,
        itemId: m.item_id,
        movedAt: now,
        quantity: fromThousandths(-toThousandths(quantity(m.quantity))),
        kind: 'receipt',
        sourceType: 'delivery',
        sourceId: delivery.id,
        reversalOfId: m.id,
        createdBy: actor.personId,
      });
      for (const layer of layers.filter((l) => l.item_id === m.item_id && toThousandths(quantity(l.remaining)) > 0n)) {
        const taken = quantity(layer.remaining);
        const unitCost: Decimal<'14,4'> = decimal(layer.unit_cost, '14,4');
        await stockLayersRepo.applyConsumption(tx, { orgId: actor.orgId, layerId: layer.id, movementId: reversal.id, quantity: taken, unitCost, cost: lineCost(taken, unitCost) });
        layer.remaining = '0';
      }
    }
  });

  const entry = await journalRepo.findEntryByIdempotencyKey(tx, actor.orgId, `stock_receipt:${delivery.id}:value`);
  if (entry) await reverseEntry(tx, { entryId: entry.id, reason: `Delivery voided: ${reason}`, reversedBy: actor.personId });
  await billedGoodsRepo.markDeliveryVoid(tx, actor.orgId, delivery.id, actor.personId, reason);
}
