// @vitest-environment happy-dom
/**
 * T-801 section 6 - the screens: the till's Voucher window checks before it uses and can remove a money voucher; the lists and papers say what a batch gives with one function.
 * MUTANT INDEX: use without a check; keep an old check after the code changed; drop Remove; "free item" wording left on a screen; a screen writing its own "Gives" words.
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VoucherDialog } from '@/app/pos/_orders/OrderDialogs';
import { batchGives } from '@/app/vouchers/words';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
const click = async (text: string) => act(async () => button(text)!.click());
const type = async (value: string) =>
  act(async () => {
    const input = host.querySelector('input')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });

function open(over: Partial<Parameters<typeof VoucherDialog>[0]> = {}) {
  const props = {
    label: 'Table 1',
    onBill: null,
    onClose: vi.fn(),
    onCheck: vi.fn(async () => ({ ok: true as const, words: '10% off', terms: 'Use once.' })),
    onRedeem: vi.fn(async () => null),
    onRemove: vi.fn(async () => null),
    ...over,
  };
  act(() => root.render(createElement(VoucherDialog, props)));
  return props;
}

describe('the till Voucher window', () => {
  it('checks first, shows what the code gives and its terms, then uses it', async () => {
    const p = open();
    await type('abc123');
    expect(button('Use voucher')).toBeUndefined();
    await click('Check');
    expect(p.onCheck).toHaveBeenCalledWith('ABC123');
    expect(p.onRedeem).not.toHaveBeenCalled();
    expect(host.textContent).toContain('10% off');
    expect(host.textContent).toContain('Use once.');
    await click('Use voucher');
    expect(p.onRedeem).toHaveBeenCalledWith('ABC123');
    expect(p.onClose).toHaveBeenCalled();
  });

  it('a changed code has to be checked again, and a refusal stays on screen', async () => {
    const p = open({ onCheck: vi.fn(async () => ({ ok: false as const, error: 'No voucher has that code.' })) });
    await type('abc123');
    await click('Check');
    expect(host.querySelector('[role=alert]')!.textContent).toBe('No voucher has that code.');
    expect(button('Use voucher')).toBeUndefined();
    await type('abc124');
    expect(host.querySelector('[role=alert]')).toBeNull();
    expect(p.onRedeem).not.toHaveBeenCalled();
  });

  it('shows the money voucher already on the bill with its amount and Remove', async () => {
    const p = open({ onBill: { label: 'Voucher: 10% off', amount: '30.00' } });
    expect(host.textContent).toContain('Voucher: 10% off-30.00');
    await click('Remove');
    expect(p.onRemove).toHaveBeenCalled();
    expect(p.onClose).not.toHaveBeenCalled();
  });
});

describe('what a batch gives, in words', () => {
  const batch = (over: object) => ({ gives: 'items', items: [], value: null, maxOff: null, ...over }) as unknown as Parameters<typeof batchGives>[0];
  it('writes free items, a percent with its cap and pesos', () => {
    expect(batchGives(batch({ items: [{ name: 'Item A', qty: 2 }, { name: 'Item B', qty: 1 }] }))).toBe('2 x Item A, 1 x Item B');
    expect(batchGives(batch({ gives: 'percent', value: '10.00', maxOff: '300.00' }))).toBe('10% off, up to ₱300');
    expect(batchGives(batch({ gives: 'fixed', value: '200.00' }))).toBe('₱200 off');
  });

  it('the list, the batch page, the cards and the CSV all use it', () => {
    for (const f of ['page.tsx', '[batchId]/page.tsx', '[batchId]/print/page.tsx', '[batchId]/export/route.ts']) {
      const src = readFileSync(resolve(__dirname, '../src/app/vouchers', f), 'utf8');
      expect(src, f).toContain('batchGives(');
      expect(src, f).not.toContain('Free item\'');
    }
  });
});
