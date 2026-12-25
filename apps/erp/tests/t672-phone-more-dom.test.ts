// @vitest-environment happy-dom
/**
 * T-672 S3 (Ian, 3 Dec 2026, phone rows) + T-767 S2 (board 5 = B, 20 Dec): at most 3 controls per row on EVERY width, then a ⋯ that opens a small modal with every other action stacked.
 * A control past `max` is not rendered in the row at all (the caller lists it in the ⋯ items); the ⋯ is never hidden by a width class.
 * Each case says [kills: ...] the mutant it goes red on.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';

const calls: { name: string; fd: FormData }[] = [];
vi.mock('../src/app/menu/package-actions', () => {
  const make = (name: string) => async (fd: FormData) => {
    calls.push({ name, fd });
    return { ok: true, message: 'ok' };
  };
  return {
    quickPriceAction: make('price'),
    quickSwitchAction: make('switch'),
    quickKitchenAction: make('kitchen'),
    savePackageSetupAction: make('save'),
    quickRefillKindAction: make('kind'),
    saveRefillFlavoursAction: make('refillFlavours'),
    copyPriceToStoreAction: make('copy'),
    movePackageAction: make('move'),
  };
});
vi.mock('next/link', () => ({ default: (p: { href: string; children: unknown; [k: string]: unknown }) => h('a', { href: p.href, className: p.className }, p.children as never) }));

import { MoreActions } from '../src/app/menu/PackageControls';
import { KindPick } from '../src/app/menu/RefillControls';
import { RowActions, SheetEditButton } from '../src/components/ui';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mounted: Array<() => void> = [];
beforeEach(() => {
  calls.length = 0;
  (HTMLDialogElement.prototype as unknown as { showModal: () => void }).showModal = function (this: HTMLElement) {
    this.setAttribute('open', '');
  };
  (HTMLDialogElement.prototype as unknown as { close: () => void }).close = function (this: HTMLElement) {
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
});
afterEach(async () => {
  for (const stop of mounted.splice(0)) await act(async () => stop());
  document.body.replaceChildren();
});
async function mount(el: ReturnType<typeof h>) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(el));
  mounted.push(() => root.unmount());
  return host;
}

const S = '11111111-1111-4111-8111-111111111111';
const V = '22222222-2222-4222-8222-222222222222';
const ctl = (k: string) => ({ key: k, node: h('button', { type: 'button' }, k) });
const FIVE = ['price', 'on', 'edit', 'kitchen', 'extra'].map(ctl);
const dots = (host: HTMLElement) => host.querySelector('[data-row-more]') as HTMLButtonElement;

describe('RowActions cap contract', () => {
  it('renders exactly 3 controls on every width, drops the rest from the row, and shows one ⋯ on every width [kills: 4th control rendered / ⋯ missing / ⋯ hidden on a laptop / max ignored]', async () => {
    const host = await mount(h(RowActions, { controls: FIVE, more: { name: 'Pork', items: [{ key: 'a', node: h('span', null, 'A') }] } }));
    const boxes = [...host.querySelectorAll('[data-row-control]')] as HTMLElement[];
    expect(boxes.map((b) => b.dataset.rowControl)).toEqual(['price', 'on', 'edit']);
    expect(boxes.some((b) => b.className.includes('hidden'))).toBe(false);
    expect(host.querySelectorAll('[data-row-more]').length).toBe(1);
    expect(dots(host).getAttribute('aria-label')).toBe('More actions for Pork');
    expect(dots(host).className).not.toContain('hidden');
    expect(dots(host).getAttribute('data-tip')).toBe('More');
    expect(dots(host).className).toContain('min-h-11');
    expect(dots(host).querySelector('svg')).not.toBeNull();
  });
  it('max is honoured [kills: 3 hard-coded]', async () => {
    const host = await mount(h(RowActions, { controls: FIVE, max: 2 }));
    expect(host.querySelectorAll('[data-row-control]').length).toBe(2);
  });
  it('no ⋯ when nothing is hidden [kills: empty sheet button]', async () => {
    const host = await mount(h(RowActions, { controls: FIVE.slice(0, 3) }));
    expect(host.querySelector('[data-row-more]')).toBeNull();
  });
  it('⋯ opens a sheet titled with the row name that lists every item stacked; closing removes it [kills: sheet missing / items dropped / Escape ignored]', async () => {
    const items = ['One', 'Two', 'Three'].map((t) => ({ key: t, label: t, value: 'v', node: h('button', { type: 'button' }, `do ${t}`) }));
    const host = await mount(h(RowActions, { controls: FIVE, more: { name: 'Pork', items } }));
    expect(document.querySelector('[data-row-sheet]')).toBeNull();
    await act(async () => dots(host).click());
    const dialog = document.querySelector('dialog')!;
    expect(dialog.getAttribute('open')).not.toBeNull();
    expect(dialog.querySelector('h2')!.textContent).toBe('Pork');
    expect([...dialog.querySelectorAll('[data-row-sheet] > li')].map((l) => l.textContent)).toEqual(['One: vdo One', 'Two: vdo Two', 'Three: vdo Three']);
    await act(async () => {
      dialog.close();
    });
    expect(document.querySelector('[data-row-sheet]')).toBeNull();
  });
  it('tapping outside (the backdrop) closes the sheet [kills: no outside-tap close]', async () => {
    const host = await mount(h(RowActions, { controls: FIVE, more: { name: 'Pork', items: [{ key: 'a', node: h('span', null, 'A') }] } }));
    await act(async () => dots(host).click());
    await act(async () => {
      const backdrop = document.querySelector('dialog') as HTMLElement;
      for (const type of ['pointerdown', 'pointerup']) backdrop.dispatchEvent(new Event(type, { bubbles: true }));
      backdrop.click();
    });
    expect(document.querySelector('[data-row-sheet]')).toBeNull();
  });
});

describe('the sheet runs the same actions as the row', () => {
  it('Refills: Other refill switch inside the sheet sends the same kind action [kills: sheet control not wired]', async () => {
    const items = [{ key: 'kind', label: 'Other refill', value: 'No (meat)', node: h(KindPick, { itemId: S, name: 'Pork', isSide: false, lockedBecause: null }) }];
    const host = await mount(h(RowActions, { controls: FIVE, more: { name: 'Pork', items } }));
    await act(async () => dots(host).click());
    const side = document.querySelector('dialog button[role="switch"]') as HTMLButtonElement;
    await act(async () => side.click());
    expect(calls.map((c) => [c.name, c.fd.get('kind'), c.fd.get('itemId')])).toEqual([['kind', 'side', S]]);
  });
  it('Packages: Copy price, Move up and Move down sit in the sheet, one per line, and call the same actions [kills: action missing / wrong handler]', async () => {
    const slots = [{ daypartId: null, daypartName: null, amount: '499.00', bundleHeads: null, extraHeadAmount: null }] as never;
    const more = h(MoreActions, { storeId: S, itemId: S, name: 'Buffet', variantId: V, slots, otherStores: [{ id: V, name: 'Malvar' }], canPrice: true, canManage: true });
    const host = await mount(h(RowActions, { controls: FIVE, more: { name: 'Buffet', items: [{ key: 'more', node: h('div', { className: 'flex flex-col' }, more) }] } }));
    await act(async () => dots(host).click());
    const names = [...document.querySelectorAll('dialog button')].map((b) => b.textContent).filter((t) => /Copy|Move/.test(t ?? ''));
    expect(names).toEqual(['Copy price to Malvar', 'Move up', 'Move down']);
    const click = async (t: string) => act(async () => ([...document.querySelectorAll('dialog button')].find((b) => b.textContent === t) as HTMLButtonElement).click());
    await click('Copy price to Malvar');
    await click('Move up');
    await click('Move down');
    expect(calls.map((c) => c.name)).toEqual(['copy', 'move', 'move']);
    expect(calls[0]!.fd.get('storeId')).toBe(V);
    expect(calls.slice(1).map((c) => c.fd.get('direction'))).toEqual(['up', 'down']);
  });
  it('Edit in the sheet closes it and clicks the row Edit button [kills: Edit item dead / sheet left open over the Edit window]', async () => {
    vi.useFakeTimers();
    let edits = 0;
    const edit = h('button', { type: 'button', 'data-edit-for': S, onClick: () => edits++ }, 'Edit');
    const host = await mount(h('div', null, edit, h(RowActions, { controls: FIVE, more: { name: 'Pork', items: [{ key: 'e', node: h(SheetEditButton, { id: S, label: 'Edit flavours' }) }] } })));
    await act(async () => dots(host).click());
    await act(async () => ([...document.querySelectorAll('dialog button')].find((b) => b.textContent?.startsWith('Edit flavours')) as HTMLButtonElement).click());
    await act(async () => {
      vi.runAllTimers();
    });
    vi.useRealTimers();
    expect(edits).toBe(1);
    expect(document.querySelector('[data-row-sheet]')).toBeNull();
  });
});

describe('the ⋯ sheet is small, not the full-height phone panel (Ian, 3 Dec 2026)', () => {
  it('opens as a bottom sheet: sheet size, drag handle, title + X, no full-height class [kills: size="sm" (full-height on phone) / handle missing]', async () => {
    const host = await mount(h(RowActions, { controls: FIVE, more: { name: 'Refills 390', items: [{ key: 'a', node: h('button', { type: 'button' }, 'A') }] } }));
    await act(async () => dots(host).click());
    const d = document.querySelector('dialog.erp-dialog') as HTMLElement;
    expect(d.getAttribute('data-size')).toBe('sheet');
    expect(d.querySelector('[data-sheet-handle]')).not.toBeNull();
    expect(d.querySelector('h2')?.textContent).toBe('Refills 390');
    expect(d.querySelector('button[aria-label="Close"]')).not.toBeNull();
    expect(d.className).not.toMatch(/h-screen|h-full|h-dvh/);
    expect(d.style.height).toBe('');
  });
  it('the stylesheet sizes the sheet to its content, max 60vh, rounded top, after the phone full-height rule [kills: height:100dvh wins / no max-height]', async () => {
    const { readFileSync } = await import('node:fs');
    const css = readFileSync('apps/erp/src/app/globals.css', 'utf8');
    const rule = css.match(/\.erp-dialog\[data-size="sheet"\]\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toMatch(/height:\s*fit-content/);
    expect(rule).toMatch(/max-height:\s*60dvh/);
    expect(rule).toMatch(/border-radius:\s*20px 20px 0 0/);
    expect(css.indexOf('.erp-dialog[data-size="sheet"] {')).toBeGreaterThan(css.indexOf('height: 100dvh'));
  });
});
