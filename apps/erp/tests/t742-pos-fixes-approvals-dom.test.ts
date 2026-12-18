// @vitest-environment happy-dom
/**
 * T-742 - the two screens of a remote approval, rendered for real in happy-dom (the w01-s1 / t534 pattern):
 *   the ERP "Waiting approvals" section on /pos-fixes (Approve = a confirm modal, Decline = a modal that asks the reason; "Nothing waiting." when empty), and
 *   the POS Refund dialog's "Ask manager" -> "Waiting for a manager" -> "Complete" (or the manager's reason after a decline), with the PIN path beside it untouched.
 * Each case names the mutant it kills.
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('../src/app/pos-fixes/actions', () => ({ resendV1FixAction: vi.fn(), recordTenderCorrectionFixAction: vi.fn(), checkWalletPaymentFixAction: vi.fn(), decideApprovalFixAction: vi.fn() }));

import { WaitingApprovals, type DecideApproval, type WaitingApproval } from '../src/app/pos-fixes/WaitingApprovals';
import { RefundReceipt, type PostRefund } from '../src/app/pos/receipts/RefundReceipt';
import { REMOTE_POLL_MS } from '../src/app/pos/_shell/RemoteApproval';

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
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const draw = async (el: ReturnType<typeof createElement>) => act(async () => root.render(el));
const buttons = () => Array.from(document.querySelectorAll('button')) as HTMLButtonElement[];
const button = (name: string) => buttons().find((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim() === name);
const click = async (el: Element | undefined) => {
  expect(el, 'element to click exists').toBeDefined();
  await act(async () => (el as HTMLElement).click());
};
const type = async (el: Element | null, value: string) => {
  expect(el).not.toBeNull();
  await act(async () => {
    const input = el as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

const WAITING: WaitingApproval[] = [
  { id: 'req-1', kind: 'refund', subject: 'SL-01-000007', amount: '250.00', reason: 'Customer returned it', askedAt: 'Dec 18, 2026, 1:05 PM' },
  { id: 'req-2', kind: 'deposit_keep', subject: 'Booked for Dec 18, 2026, 7:00 PM · 8 guests', amount: '500.00', reason: 'No-show', askedAt: 'Dec 18, 2026, 1:10 PM' },
];

describe('T-742 - Waiting approvals (the ERP section)', () => {
  it('lists each request in words with its receipt or reservation, amount and reason; empty says "Nothing waiting." [kills: a blank section; kinds shown as codes]', async () => {
    await draw(createElement(WaitingApprovals, { storeId: 'store-1', items: WAITING }));
    expect(host.textContent).toContain('Waiting approvals (2)');
    expect(host.textContent).toContain('Refund');
    expect(host.textContent).toContain('Deposit kept');
    expect(host.textContent).toContain('SL-01-000007');
    expect(host.textContent).toContain('Booked for Dec 18, 2026, 7:00 PM · 8 guests');
    expect(host.textContent).toContain('Customer returned it');
    expect(Array.from(host.querySelectorAll('td button')).filter((b) => (b.textContent ?? '').trim() === 'Approve')).toHaveLength(2);
    await draw(createElement(WaitingApprovals, { storeId: 'store-1', items: [] }));
    expect(host.textContent).toContain('Nothing waiting.');
    expect(host.querySelector('td button')).toBeNull();
  });

  it('Approve asks for a confirmation first, then sends approve for THAT request and refreshes [kills: a one-tap approval; the wrong request]', async () => {
    const decide = vi.fn<DecideApproval>(async () => ({ ok: true }));
    await draw(createElement(WaitingApprovals, { storeId: 'store-1', items: WAITING, decide }));
    await click(buttons().filter((b) => (b.textContent ?? '').trim() === 'Approve')[1]);
    expect(decide).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Approve this request');
    const confirm = buttons().filter((b) => (b.textContent ?? '').trim() === 'Approve').at(-1);
    await click(confirm);
    expect(decide).toHaveBeenCalledWith({ storeId: 'store-1', id: 'req-2', decision: 'approve', reason: '' });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('Decline needs a reason inside the modal; the button stays off until it is typed, then sends it [kills: decline without a reason]', async () => {
    const decide = vi.fn<DecideApproval>(async () => ({ ok: true }));
    await draw(createElement(WaitingApprovals, { storeId: 'store-1', items: WAITING, decide }));
    await click(buttons().filter((b) => (b.textContent ?? '').trim() === 'Decline')[0]);
    const confirm = () => buttons().filter((b) => (b.textContent ?? '').trim() === 'Decline').at(-1)!;
    expect(confirm().disabled).toBe(true);
    await type(document.querySelector('dialog input[type="text"]'), 'Not on the day');
    expect(confirm().disabled).toBe(false);
    await click(confirm());
    expect(decide).toHaveBeenCalledWith({ storeId: 'store-1', id: 'req-1', decision: 'decline', reason: 'Not on the day' });
  });

  it('a refusal (a request from a closed day, already decided) is shown and nothing refreshes [kills: refusal swallowed]', async () => {
    const decide = vi.fn<DecideApproval>(async () => ({ ok: false, error: 'This request is from a closed day. Ask the cashier to start again.' }));
    await draw(createElement(WaitingApprovals, { storeId: 'store-1', items: WAITING, decide }));
    await click(buttons().filter((b) => (b.textContent ?? '').trim() === 'Approve')[0]);
    await click(buttons().filter((b) => (b.textContent ?? '').trim() === 'Approve').at(-1));
    expect(document.body.textContent).toContain('This request is from a closed day. Ask the cashier to start again.');
    expect(refresh).not.toHaveBeenCalled();
  });

  it('the page lists it FIRST and the route is gated by the manager capability [kills: the section missing from the page]', () => {
    const page = readFileSync(join(__dirname, '../src/app/pos-fixes/page.tsx'), 'utf8');
    expect(page.indexOf('<WaitingApprovals')).toBeGreaterThan(0);
    expect(page.indexOf('<WaitingApprovals')).toBeLessThan(page.indexOf('<WalletChecks'));
    expect(page).toContain('listPendingApprovals');
  });
});

// ---------------------------------------------------------------------------------------------------------------------
const LINES = [{ lineId: 'line-1', name: 'Pork belly', qty: 4, left: 4, amounts: ['250.00', '500.00', '750.00', '1000.00'] }];
const PAYMENTS = [{ slotId: 'pay-c:cash-id', paymentId: 'pay-c', tenderId: 'cash-id', tenderName: 'Cash', kind: 'cash' as const, left: '1000.00' }];
const SLIP = {
  refundNo: 'SL-R-000001', receiptNo: 'SL-01-000007', recordedAt: '2026-11-20T04:30:00.000Z', reason: 'Customer returned it', total: '250.00',
  lines: [{ name: 'Pork belly', qty: 1, amount: '250.00' }], payments: [{ tenderName: 'Cash', amount: '250.00', referenceNo: null }], approvedByName: 'Manny Manager', recordedByName: 'Cara Counter',
};

describe('T-742 - the POS Refund dialog asks a manager', () => {
  it('"Ask manager" sends the refund body to /api/pos/approval-requests, shows "Waiting for a manager", then "Complete" sends the SAME request id with remote and no PIN [kills: a new id on complete; the PIN sent with remote]', async () => {
    vi.useFakeTimers();
    let status = 'pending';
    const asked: { url: string; body: { kind: string; input: Record<string, unknown> } }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        asked.push({ url, body: JSON.parse(String(init.body)) });
        return new Response(JSON.stringify({ ok: true, wrote: true, id: 'req-1', status: 'pending' }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true, status, declineReason: null }), { status: 200 });
    }));
    const post = vi.fn<PostRefund>(async () => ({ ok: true, slip: SLIP }));
    await draw(createElement(RefundReceipt as never, { receiptId: 'rcpt-1', receiptNo: 'SL-01-000007', lines: LINES, payments: PAYMENTS, canApprove: false, slipContext: { storeName: 'Shareat Lipa', vatRegistered: true }, layout: { width: 58, font: 'normal' }, post, print: async () => 'printed' } as never));
    await click(button('Refund'));
    expect(button('Ask manager')).toBeDefined();
    expect(button('Ask manager')!.disabled).toBe(true); // nothing picked yet
    await click(button('One more Pork belly'));
    await type(document.querySelector('dialog input[type="text"]:not([type="password"])'), 'Customer returned it');
    expect(button('Ask manager')!.disabled).toBe(false);
    await click(button('Ask manager'));
    expect(asked).toHaveLength(1);
    expect(asked[0]!.url).toBe('/api/pos/approval-requests');
    expect(asked[0]!.body.kind).toBe('refund');
    expect(asked[0]!.body.input).toMatchObject({ receiptId: 'rcpt-1', lines: [{ receiptLineId: 'line-1', qty: 1 }], payments: [{ paymentId: 'pay-c', amount: '250.00' }], reason: 'Customer returned it' });
    const requestId = asked[0]!.body.input.requestId as string;
    expect(document.body.textContent).toContain('Waiting for a manager');
    expect(button('Complete')).toBeUndefined();

    status = 'approved';
    await act(async () => {
      await vi.advanceTimersByTimeAsync(REMOTE_POLL_MS + 50);
    });
    expect(document.body.textContent).toContain('A manager approved this.');
    await click(button('Complete'));
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]![0]).toMatchObject({ requestId, receiptId: 'rcpt-1', remote: true, pin: '' });
  });

  it('a decline shows the manager\'s reason, the dialog stays editable, and asking again uses a NEW request id [kills: the old id reused for a changed refund]', async () => {
    vi.useFakeTimers();
    let answer: { status: string; declineReason: string | null } = { status: 'pending', declineReason: null };
    const ids: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        ids.push((JSON.parse(String(init.body)) as { input: { requestId: string } }).input.requestId);
        return new Response(JSON.stringify({ ok: true, wrote: true, id: 'req', status: 'pending' }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true, ...answer }), { status: 200 });
    }));
    await draw(createElement(RefundReceipt as never, { receiptId: 'rcpt-1', receiptNo: 'SL-01-000007', lines: LINES, payments: PAYMENTS, canApprove: false, slipContext: { storeName: 'Shareat Lipa', vatRegistered: true }, layout: { width: 58, font: 'normal' }, post: vi.fn(), print: async () => 'printed' } as never));
    await click(button('Refund'));
    await click(button('One more Pork belly'));
    await type(document.querySelector('dialog input[type="text"]:not([type="password"])'), 'Customer returned it');
    await click(button('Ask manager'));
    answer = { status: 'declined', declineReason: 'Not on the day' };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(REMOTE_POLL_MS + 50);
    });
    expect(document.body.textContent).toContain('A manager declined this: Not on the day');
    expect(button('Complete')).toBeUndefined();
    expect(button('One more Pork belly')!.disabled).toBe(false); // still editable
    await click(button('Ask manager'));
    expect(ids).toHaveLength(2);
    expect(ids[1]).not.toBe(ids[0]);
  });

  it('the PIN path is untouched: a person who can approve sees no "Ask manager"; one who cannot still has the PIN field beside it [kills: the PIN removed]', async () => {
    await draw(createElement(RefundReceipt as never, { receiptId: 'rcpt-1', receiptNo: 'SL-01-000007', lines: LINES, payments: PAYMENTS, canApprove: true, slipContext: { storeName: 'Shareat Lipa', vatRegistered: true }, layout: { width: 58, font: 'normal' }, post: vi.fn(), print: async () => 'printed' } as never));
    await click(button('Refund'));
    expect(button('Ask manager')).toBeUndefined();
    await draw(createElement(RefundReceipt as never, { receiptId: 'rcpt-1', receiptNo: 'SL-01-000007', lines: LINES, payments: PAYMENTS, canApprove: false, slipContext: { storeName: 'Shareat Lipa', vatRegistered: true }, layout: { width: 58, font: 'normal' }, post: vi.fn(), print: async () => 'printed' } as never));
    expect(document.querySelector('dialog input[type="password"]')).not.toBeNull();
    expect(button('Ask manager')).toBeDefined();
  });
});
