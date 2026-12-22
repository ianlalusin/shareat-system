// @vitest-environment happy-dom
/**
 * Salary advance "Pay from" picker: mirrors expense MoneyLines coverage bands, balances, other-branch accounts,
 * raw UUID values, and live judgeDraw overdraft feedback.
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SourceOption } from '@shareat/domain/money-lines';
import { SALARY_ADVANCE_RECORD_RULES, nativeAttrs } from '@shareat/domain/field-rules';
import { PayFromField } from '../src/app/salary-advances/PayFromField';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const OWN_TILL: SourceOption = {
  kind: 'account',
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Cashier drawer',
  storeId: 'store-lipa',
  custodian: 'cashier',
  instrument: 'cash',
  glAccountCode: '1110',
  balance: '300.00',
  overdraftLimit: '20000.00',
  floatTarget: '2000.00',
};
const OWN_OFFICE: SourceOption = {
  kind: 'account',
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Office safe',
  storeId: 'store-lipa',
  custodian: 'office',
  instrument: 'cash',
  glAccountCode: '1130',
  balance: '1000.00',
  overdraftLimit: '0.00',
  floatTarget: null,
};
const OWN_EMPTY: SourceOption = {
  kind: 'account',
  id: '33333333-3333-4333-8333-333333333333',
  name: 'GCash',
  storeId: 'store-lipa',
  custodian: 'office',
  instrument: 'ewallet',
  glAccountCode: '1140',
  balance: '0.00',
  overdraftLimit: '0.00',
  floatTarget: null,
};
const OTHER_BANK: SourceOption = {
  kind: 'account',
  id: '44444444-4444-4444-8444-444444444444',
  name: 'BPI Main',
  storeId: 'store-ho',
  custodian: 'office',
  instrument: 'bank',
  glAccountCode: '1140',
  balance: '25000.00',
  overdraftLimit: '0.00',
  floatTarget: null,
};

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('Salary advance PayFromField', () => {
  it('groups own-store accounts into coverage bands with balances and shows other-branch accounts with store names and raw UUID values', async () => {
    await act(async () => {
      root.render(
        createElement(PayFromField, {
          ownSources: [OWN_TILL, OWN_OFFICE, OWN_EMPTY],
          otherStoreSources: [OTHER_BANK],
          storeNames: { 'store-ho': 'Head Office' },
          defaultAccountId: OWN_OFFICE.id,
          initialAmount: '500.00',
          selectAttrs: nativeAttrs(SALARY_ADVANCE_RECORD_RULES.moneyAccountId),
        }),
      );
    });

    const select = host.querySelector('select[name="moneyAccountId"]') as HTMLSelectElement;
    expect(select).not.toBeNull();
    expect(select.value).toBe(OWN_OFFICE.id);

    const optgroups = Array.from(select.querySelectorAll('optgroup'));
    const labels = optgroups.map((g) => g.getAttribute('label') ?? '');
    expect(labels.some((l) => l.includes('₱500.00'))).toBe(true);
    expect(labels.some((l) => /short/i.test(l))).toBe(true);
    expect(labels.some((l) => /empty/i.test(l))).toBe(true);
    expect(labels.some((l) => l.includes('Another branch') && l.includes('₱500.00'))).toBe(true);

    const options = Array.from(select.querySelectorAll('option'));
    expect(options.find((o) => o.value === OWN_OFFICE.id)?.textContent).toContain('₱1,000.00');
    expect(options.find((o) => o.value === OWN_TILL.id)?.textContent).toContain('cashier');
    expect(options.find((o) => o.value === OWN_TILL.id)?.textContent).toContain('₱300.00');
    expect(options.find((o) => o.value === OTHER_BANK.id)?.textContent).toContain('BPI Main — Head Office');
    expect(options.find((o) => o.value === OTHER_BANK.id)?.textContent).toContain('₱25,000.00');
  });

  it('updates coverage bands dynamically on amount input and renders judgeDraw warning vs block', async () => {
    const form = document.createElement('form');
    form.setAttribute('data-record-advance', '');
    const amount = document.createElement('input');
    amount.name = 'amount';
    amount.value = '100.00';
    form.appendChild(amount);
    const mount = document.createElement('div');
    form.appendChild(mount);
    host.appendChild(form);

    // Render directly inside host form so document.querySelector('[data-record-advance] input[name="amount"]') matches.
    const mountRoot = createRoot(mount);
    await act(async () => {
      mountRoot.render(
        createElement(PayFromField, {
          ownSources: [OWN_TILL, OWN_OFFICE],
          defaultAccountId: OWN_OFFICE.id,
          selectAttrs: nativeAttrs(SALARY_ADVANCE_RECORD_RULES.moneyAccountId),
        }),
      );
    });

    // Raise amount above Office safe balance (1,000.00) with commas (NumericEntryBehaviour format).
    await act(async () => {
      amount.value = '1,500.00';
      amount.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const alert = form.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.textContent).toContain('Office safe');

    // Switch to Cashier drawer (warns, does not block).
    const select = form.querySelector('select[name="moneyAccountId"]') as HTMLSelectElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
      setter.call(select, OWN_TILL.id);
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(form.querySelector('[role="alert"]')).toBeNull();
    expect(form.querySelector('[role="status"]')).not.toBeNull();

    await act(async () => mountRoot.unmount());
  });
});
