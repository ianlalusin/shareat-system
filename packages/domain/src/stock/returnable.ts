/** T-785 S4: what can still go back to a supplier, by delivery line. The Supplier returns page's sum, in base units. */
import { supplierReturnsRepo, type Tx } from '@shareat/db';
import { toBaseUnits } from '../deliveries/receive';
import { isPositiveQuantity, quantity, subtractQuantity, type Quantity } from './quantity';

export async function returnableLines(tx: Tx, storeId: string): Promise<(supplierReturnsRepo.ReceivedLine & { returnable: Quantity })[]> {
  return (await supplierReturnsRepo.receivedSupplierLines(tx, storeId))
    .map((l) => ({ ...l, returnable: subtractQuantity(toBaseUnits(quantity(l.received_quantity ?? '0'), l.conversion_factor), quantity(l.already_returned)) }))
    .filter((l) => isPositiveQuantity(l.returnable));
}
