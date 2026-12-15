// @vitest-environment happy-dom
/**
 * T-727 rule 4 - the griller confirm on the POS charge sheet, rendered for real in happy-dom.
 *   G1  picking the griller charge opens "Add a griller to <table>?" and adds NOTHING yet [kills: the add firing on the first tap]
 *   G2  Cancel adds nothing and closes the modal [kills: Cancel adding anyway]
 *   G3  "Griller is set, add <amount>" adds exactly one griller (qty 1) [kills: a missing / doubled add]
 *   G4  a charge that is not the griller never opens the modal [kills: the modal on every charge]
 *   G5  take-out (no table label) still asks, with a generic title [kills: a "null" in the title]
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChargeSheet } from '@/app/pos/_payment/ChargeSheet';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PRESETS = [
  { id: 'p-service', name: 'Service charge', amount: '50.00', perUnit: false },
  { id: 'p-griller', name: 'Griller', amount: '150.00', perUnit: false, isGriller: true },
];

let host: HTMLDivElement;
let root: Root;
let onAdd: ReturnType<typeof vi.fn>;
let onClose: ReturnType<typeof vi.fn>;

async function render(tableLabel: string | null) {
  await act(async () => {
    root.render(createElement(ChargeSheet, { presets: PRESETS, tableLabel, onClose: onClose as never, onAdd: onAdd as never }));
  });
}
const choice = (name: string) => [...document.body.querySelectorAll('button')].find((b) => b.textContent?.includes(name)) as HTMLButtonElement;
const confirmBtn = () => document.body.querySelector('[data-griller-confirm]') as HTMLButtonElement | null;
const cancelBtn = () => document.body.querySelector('[data-griller-cancel]') as HTMLButtonElement | null;
async function click(el: Element | null) {
  expect(el, 'button not found').not.toBeNull();
  await act(async () => {
    (el as HTMLElement).click();
  });
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  onAdd = vi.fn(async () => null);
  onClose = vi.fn();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('T-727 griller confirm', () => {
  it('G1 picking the griller opens the confirm with the table and the amount, and adds nothing', async () => {
    await render('Stand 5');
    await click(choice('Griller'));
    expect(document.body.textContent).toContain('Add a griller to Stand 5?');
    expect(document.body.textContent).toContain('Check a griller is free and set up at the table first.');
    expect(confirmBtn()?.textContent).toContain('Griller is set, add');
    expect(confirmBtn()?.textContent).toContain('150');
    expect(onAdd).not.toHaveBeenCalled();
  });

  it('G2 Cancel adds nothing and the modal closes', async () => {
    await render('Stand 5');
    await click(choice('Griller'));
    await click(cancelBtn());
    expect(onAdd).not.toHaveBeenCalled();
    expect(confirmBtn()).toBeNull();
  });

  it('G3 Confirm adds exactly one griller', async () => {
    await render('Stand 5');
    await click(choice('Griller'));
    await click(confirmBtn());
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onAdd).toHaveBeenCalledWith({ presetId: 'p-griller', qty: 1 });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('G4 another charge does not open the modal', async () => {
    await render('Stand 5');
    await click(choice('Service charge'));
    expect(confirmBtn()).toBeNull();
    expect(document.body.textContent).not.toContain('Add a griller');
  });

  it('G5 take-out has no table in the title', async () => {
    await render(null);
    await click(choice('Griller'));
    expect(document.body.textContent).toContain('Add a griller?');
    expect(document.body.textContent).not.toContain('null');
  });
});
