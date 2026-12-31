// @vitest-environment happy-dom
/**
 * W-01 S1 - the ERP "POS fixes" sections, rendered for real in happy-dom (the t623 pattern): Days not sent to v1, Wrong payment method, and the route's capability.
 * The wallet-check section is the T-623 component with the office action as its `check` prop (covered by t623-wallet-checks-dom). Each case names the mutant it kills.
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
// The real actions are server actions (they import the server session); the components take the submit as a prop in tests.
vi.mock('../src/app/pos-fixes/actions', () => ({ resendV1FixAction: vi.fn(), recordTenderCorrectionFixAction: vi.fn(), checkWalletPaymentFixAction: vi.fn() }));
vi.mock('../src/app/pos/receipts/actions', () => ({ checkWalletPaymentAction: vi.fn() }));

import { DaysNotSent, type ResendDay } from '../src/app/pos-fixes/DaysNotSent';
import { WrongPaymentMethod } from '../src/app/pos-fixes/WrongPaymentMethod';
import type { PostCorrection } from '../src/app/pos/receipts/CorrectPayment';
import { capabilitiesForRoute } from '../src/lib/route-capability';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  refresh.mockClear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
const draw = async (el: ReturnType<typeof createElement>) => act(async () => root.render(el));
const buttons = () => Array.from(document.querySelectorAll('button')) as HTMLButtonElement[];
const button = (name: string) => buttons().find((b) => (b.textContent ?? '').trim() === name);
const click = async (el: Element | undefined) => {
  expect(el, 'element to click exists').toBeDefined();
  await act(async () => (el as HTMLElement).click());
};

const DAYS = [
  { businessDate: '2026-12-10', zNo: 4, grossTotal: '12500.00', status: 'failed' as const },
  { businessDate: '2026-12-11', zNo: 5, grossTotal: '800.00', status: 'pending' as const },
];

describe('W-01 S1 - Days not sent to v1', () => {
  it('lists each day with its state and a Resend button; "Not sent" for a day never tried [kills: no row / no state]', async () => {
    await draw(createElement(DaysNotSent, { storeId: 'store-1', days: DAYS }));
    expect(host.textContent).toContain('Days not sent to v1 (2)');
    expect(host.textContent).toContain('2026-12-10');
    expect(host.textContent).toContain('Failed');
    expect(host.textContent).toContain('Not sent');
    expect(buttons().filter((b) => (b.textContent ?? '').trim() === 'Resend')).toHaveLength(2);
  });

  it('nothing to resend says so [kills: a blank section]', async () => {
    await draw(createElement(DaysNotSent, { storeId: 'store-1', days: [] }));
    expect(host.textContent).toContain('Every closed day reached v1.');
    expect(button('Resend')).toBeUndefined();
  });

  it('Resend calls the action with the store and that day, then refreshes; a refusal is shown and nothing refreshes [kills: wrong day sent / refusal swallowed]', async () => {
    const resend = vi.fn<ResendDay>(async () => ({ ok: true }));
    await draw(createElement(DaysNotSent, { storeId: 'store-1', days: DAYS, resend }));
    await click(buttons().filter((b) => (b.textContent ?? '').trim() === 'Resend')[1]);
    expect(resend).toHaveBeenCalledWith({ storeId: 'store-1', businessDate: '2026-12-11' });
    expect(refresh).toHaveBeenCalledTimes(1);

    refresh.mockClear();
    const refuse = vi.fn<ResendDay>(async () => ({ ok: false, error: 'v1 has no name for GCash.' }));
    await draw(createElement(DaysNotSent, { storeId: 'store-1', days: DAYS, resend: refuse }));
    await click(button('Resend'));
    expect(host.textContent).toContain('v1 has no name for GCash.');
    expect(refresh).not.toHaveBeenCalled();
  });
});

const RECEIPT = { receiptId: 'rc-1', receiptNo: 'SL-01-000007', when: 'Dec 18, 2026, 2:14 pm', total: '1000.00', paidBy: 'Cash', payments: [{ paymentId: 'pay-1', tenderId: 't-cash', tenderName: 'Cash', left: '1000.00' }] };
const TENDERS = [{ id: 't-cash', name: 'Cash', kind: 'cash' as const }, { id: 't-gcash', name: 'GCash', kind: 'wallet' as const }];

describe('W-01 S1 - Wrong payment method', () => {
  it('no search yet shows only the form; a number with no open receipt says so; a found receipt has a fix button [kills: wrong empty state]', async () => {
    await draw(createElement(WrongPaymentMethod, { storeId: 'store-1', find: '', receipts: null, tenders: TENDERS }));
    expect(host.textContent).toContain('Wrong payment method');
    expect(document.querySelector('table')).toBeNull();

    await draw(createElement(WrongPaymentMethod, { storeId: 'store-1', find: '01-000099', receipts: [], tenders: TENDERS }));
    expect(host.textContent).toContain('No receipt numbered 01-000099');

    await draw(createElement(WrongPaymentMethod, { storeId: 'store-1', find: '01-000007', receipts: [RECEIPT], tenders: TENDERS }));
    expect(host.textContent).toContain('SL-01-000007');
    expect(button('Wrong payment method')).toBeDefined();
  });

  it('the dialog opens without asking for a PIN [kills: a PIN field shown to the office]', async () => {
    const post = vi.fn<PostCorrection>(async () => ({ ok: true }));
    await draw(createElement(WrongPaymentMethod, { storeId: 'store-1', find: '01-000007', receipts: [RECEIPT], tenders: TENDERS, post }));
    await click(button('Wrong payment method'));
    expect(document.body.textContent).not.toContain('PIN');
    expect(post).not.toHaveBeenCalled();
  });
});

describe('W-01 S1 - the route', () => {
  it('/pos-fixes needs approve_pos_correction, like /pos-reservations [kills: an open page]', () => {
    expect(capabilitiesForRoute('/pos-fixes')).toEqual(['approve_pos_correction']);
    expect(capabilitiesForRoute('/pos-reservations')).toEqual(['approve_pos_correction']);
  });

  it('the page asks the domain doors and the actions answer refusals as results [kills: a thrown refusal]', () => {
    const actions = readFileSync(join(__dirname, '../src/app/pos-fixes/actions.ts'), 'utf8');
    for (const fn of ['checkWalletPayment(', 'resendV1Bridge(', 'recordTenderCorrection(', 'decidePostSaleApproval(', 'replayQuarantinedEvent(', 'discardQuarantinedEvent(']) expect(actions).toContain(fn);
    expect(actions.match(/requireActor\('\/pos-fixes'\)/g)).toHaveLength(6);
    expect(actions.match(/actionErrorMessage\(err, '/g)).toHaveLength(6);
    expect(actions).toContain('pairingId: null');
    expect(actions).not.toMatch(/approval:|\bpin\b:/);
  });
});
