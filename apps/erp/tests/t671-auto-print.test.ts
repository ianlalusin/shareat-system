// @vitest-environment happy-dom
/**
 * T-671 S3 - print the receipt automatically at payment, per cash register, default OFF like v1 (Ian, 2 Dec 2026: "Per-store setting, default like v1 (off)").
 * Client side: the snapshot reader defaults to off, and the receipt screen offers "Print receipt" (not "Reprint") when nothing was printed at payment.
 * (The column, its default, the audit and the snapshot field are in packages/domain/tests/integration/t546-pos-terminals.test.ts and t525-pos-inbox.test.ts; paySale's skip is in t528-payment-logic.test.ts.)
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ReceiptScreen } from '@/app/pos/_payment/ReceiptScreen';
import { paymentPartOf } from '@/app/pos/_shell/payment-part';

const body = (store: Record<string, unknown>) => ({
  store: { storeId: 's', name: 'Lipa', terminalNo: 1, vatRegistered: true, receiptCopies: 1, ...store },
  rules: { vatPercentBasisPoints: 1200, scPwdPercentBasisPoints: 2000 },
  tenders: [],
  discountPresets: [],
});

describe('T-671 S3 the snapshot reader', () => {
  it('is OFF when the snapshot says nothing (an older cached one) or says anything but true [kills: defaulting to on]', () => {
    expect(paymentPartOf(body({}))!.store.autoPrintReceipt).toBe(false);
    expect(paymentPartOf(body({ autoPrintReceipt: 'yes' }))!.store.autoPrintReceipt).toBe(false);
    expect(paymentPartOf(body({ autoPrintReceipt: false }))!.store.autoPrintReceipt).toBe(false);
    expect(paymentPartOf(body({ autoPrintReceipt: true }))!.store.autoPrintReceipt).toBe(true);
  });
});

describe('T-805 the snapshot reader, the table QR switch', () => {
  it('is ON when an older cached snapshot says nothing; only false turns it off [kills: defaulting to off]', () => {
    expect(paymentPartOf(body({}))!.store.autoPrintTableCode).toBe(true);
    expect(paymentPartOf(body({ autoPrintTableCode: true }))!.store.autoPrintTableCode).toBe(true);
    expect(paymentPartOf(body({ autoPrintTableCode: false }))!.store.autoPrintTableCode).toBe(false);
  });
});

describe('T-671 S3 the receipt screen', () => {
  const screen = (printed?: boolean) => renderToStaticMarkup(createElement(ReceiptScreen, { lines: ['x'], receiptNo: 'T1-000001', notice: null, onReprint: () => undefined, onDone: () => undefined, ...(printed === undefined ? {} : { printed }) }));
  it('says Print receipt when nothing was printed at payment, Reprint when it was [kills: one label for both]', () => {
    const off = screen(false);
    expect(off).toContain('Print receipt');
    expect(off).not.toContain('Reprint');
    expect(screen(true)).toContain('Reprint');
    expect(screen()).toContain('Reprint');
  });
});
