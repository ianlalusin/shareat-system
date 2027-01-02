// @vitest-environment happy-dom
/** T-808 S3: the new-expense hint counts the typed payment rows, follows the invoice's month and says a blocking cap will refuse. */
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { BudgetHint, type BudgetCap } from '../src/app/expenses/new/BudgetHint';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const cap = (over: Partial<BudgetCap> = {}): BudgetCap => ({
  categoryId: 'food', label: 'Employee Food', amount: '1000.00', consumed: '900.00', remaining: '100.00', waiting: '0.00', blocks: true, ...over,
});

let host: HTMLElement;
afterEach(() => host.remove());

async function mount(caps: BudgetCap[], febCaps: BudgetCap[] = []) {
  document.body.innerHTML = '';
  host = document.createElement('form');
  document.body.innerHTML = '<form><input name="q" /></form>'; // another form ahead of ours
  document.body.appendChild(host);
  host.innerHTML = '<select name="supplierInvoiceId"><option value="" selected></option><option value="jan"></option><option value="feb"></option></select><input name="categoryId" value="food" /><input name="lineAmount_0" value="" /><input name="lineAmount_1" value="" /><div id="hint"></div>';
  const root = createRoot(host.querySelector('#hint')!);
  await act(async () => {
    root.render(
      createElement(BudgetHint, {
        defaultPeriod: '202601',
        periods: { '202601': { label: 'January 2026', caps }, '202602': { label: 'February 2026', caps: febCaps } },
        invoicePeriods: { jan: '202601', feb: '202602' },
      }),
    );
  });
  const type = async (name: string, value: string) => {
    const el = host.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`)!;
    el.value = value;
    await act(async () => {
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
  };
  return { type, text: () => host.querySelector('#hint')!.textContent ?? '' };
}

const REFUSED = 'This goes over the limit and will be refused. A manager can raise the limit in Budgets.';

describe('BudgetHint', () => {
  it('adds the split payment rows and says a blocking cap will refuse one centavo over', async () => {
    const h = await mount([cap({ waiting: '300.00' })]);
    await h.type('lineAmount_0', '60');
    await h.type('lineAmount_1', '40');
    expect(h.text()).toContain('₱300.00 waiting for approval');
    expect(h.text()).not.toContain(REFUSED);
    await h.type('lineAmount_1', '40.01');
    expect(h.text()).toContain(REFUSED);
  });

  it('a warn-only cap keeps its words', async () => {
    const h = await mount([cap({ blocks: false })]);
    await h.type('lineAmount_0', '500');
    expect(h.text()).toContain('It will still save');
    expect(h.text()).not.toContain(REFUSED);
  });

  it("follows the picked invoice's month", async () => {
    const h = await mount([cap()], [cap({ amount: '50.00', consumed: '0.00', remaining: '50.00' })]);
    await h.type('supplierInvoiceId', 'feb');
    await h.type('lineAmount_0', '51');
    expect(h.text()).toContain('February 2026');
    expect(h.text()).toContain(REFUSED);
  });
});
