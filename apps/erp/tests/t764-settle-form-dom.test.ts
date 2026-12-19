// @vitest-environment happy-dom
/**
 * T-764 audit C - "Settle between stores" on /money-transfers. With the top bar on All stores no pair is preselected: the person picks who owes whom and the
 * rest of the form appears only then. With one store chosen it behaves as before (first pair preselected).
 * Mutant: drop `mustChoose` from the initial index - the first test goes red.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';

vi.mock('../src/app/money-transfers/actions', () => ({ settleBetweenStoresAction: async () => {} }));
vi.mock('@/components/forms', () => ({
  CheckedForm: (p: { children: unknown }) => h('form', null, p.children as never),
  FieldCheck: () => null,
}));
vi.mock('@/components/feedback/SubmitButton', () => ({ SubmitButton: (p: { children: unknown }) => h('button', { type: 'submit' }, p.children as never) }));

import { SettleBetweenStoresForm } from '../src/app/money-transfers/SettleBetweenStoresForm';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mounted: Array<() => void> = [];
afterEach(async () => {
  for (const stop of mounted.splice(0)) await act(async () => stop());
  document.body.replaceChildren();
});
const pairs = [
  { label: 'Lipa owes Malvar 650.00', owed: '650.00', from: [{ id: 'a1', label: 'Lipa office' }], to: [{ id: 'b1', label: 'Malvar office' }] },
  { label: 'Tanauan owes Lipa 100.00', owed: '100.00', from: [{ id: 'c1', label: 'Tanauan office' }], to: [{ id: 'a2', label: 'Lipa office 2' }] },
];
async function mount(mustChoose: boolean) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(h(SettleBetweenStoresForm, { pairs, settlementId: 's', today: '2026-12-20', mustChoose })));
  mounted.push(() => root.unmount());
  return host;
}

describe('SettleBetweenStoresForm - no pair preselected on All stores', () => {
  it('All stores: only "Who owes whom" shows, on "Choose…", with no account lists and no Settle button [kills: pair 0 preselected]', async () => {
    const host = await mount(true);
    const selects = host.querySelectorAll('select');
    expect(selects).toHaveLength(1);
    expect(selects[0]!.selectedOptions[0]!.textContent).toBe('Choose…');
    expect(host.querySelector('button[type="submit"]')).toBeNull();
    await act(async () => {
      selects[0]!.value = '1';
      selects[0]!.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(host.querySelectorAll('select')).toHaveLength(3);
    expect(host.querySelector('button[type="submit"]')).not.toBeNull();
  });
  it('one store chosen: the first pair is preselected and the whole form shows, as before', async () => {
    const host = await mount(false);
    expect(host.querySelectorAll('select')).toHaveLength(3);
    expect(host.querySelector('select')!.selectedOptions[0]!.textContent).toBe('Lipa owes Malvar 650.00');
  });
});
