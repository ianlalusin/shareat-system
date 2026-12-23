import { config } from 'dotenv';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { closeDb } from '@shareat/db';
import { recordExpenseForInvoice, recordInvoice, verifyInvoice } from '../../src/ap';
import { createDeliveryDocument, receiveDeliveryDocument } from '../../src/deliveries/documents';
import { asOrg } from './_fixtures/t475-ap';
import { t785Fixture, TODAY } from './_fixtures/t785';

/** T-785 S1 / DEF-1089: goods typed once are cost once, and 2120 goes back to zero. */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
const sql = postgres(url, { max: 3 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

const ATTEST = { supplier: true, invoice: true, items: true, price: true };

describe('one purchase, recorded both ways', () => {
  it('using all of it costs the bill once', async () => {
    const f = await t785Fixture(sql, 'double');
    const { id: invoiceId } = await asOrg(f.orgId, (tx) =>
      recordInvoice(tx, f.admin, {
        storeId: f.storeId, supplierId: f.supplierId, invoiceDate: TODAY, totalAmount: '1000.00', receiptFileId: f.receiptId,
        lines: [{ itemId: f.porkId, quantity: '10', purchaseUnit: 'kg', conversionFactor: '1', unitPrice: '100', lineTotal: '1000.00' }],
      }),
    );
    await asOrg(f.orgId, (tx) => verifyInvoice(tx, f.verifier, invoiceId, ATTEST));
    await asOrg(f.orgId, (tx) =>
      recordExpenseForInvoice(tx, f.admin, {
        storeId: f.storeId, supplierInvoiceId: invoiceId, supplierId: f.supplierId, categoryId: f.categoryId, particulars: 'Pork',
        payments: [{ method: 'cash', amount: '1000.00', moneyAccountId: f.cashId }],
        requireItemised: false,
      }),
    );
    const { deliveryId } = await asOrg(f.orgId, (tx) =>
      createDeliveryDocument(tx, f.admin, {
        storeId: f.storeId, kind: 'supplier', supplierId: f.supplierId, referenceNo: null, deliveredOn: TODAY, proofFileId: f.receiptId,
        lines: [{ itemId: f.porkId, orderedQuantity: '10', purchaseUnit: 'kg', conversionFactor: '1', unitCost: '100', locationId: null }],
      }),
    );
    const [line] = await sql<{ id: string }[]>`select id from delivery_lines where delivery_id = ${deliveryId}`;
    await asOrg(f.orgId, (tx) => receiveDeliveryDocument(tx, f.admin, { deliveryId, lines: [{ lineId: line!.id, receivedQuantity: '10' }] }));
    await f.use(f.porkId, '10');

    expect(await f.costTotal()).toBe('1000.00');
  });
});
