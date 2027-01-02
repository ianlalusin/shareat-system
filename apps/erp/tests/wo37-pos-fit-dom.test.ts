// @vitest-environment happy-dom
/**
 * WO-37 - POS fit on small tablets and phones:
 *   1. At 1024 the order summary stays beside the menu but narrower, and the menu has two columns, so no price is covered.
 *   2. MenuPicker places "..." beside the dish (no pb-14), keeps 48px touch size, and tapping "..." never adds the dish.
 *   3. PosShell header hides secondary chrome below lg so the store name stays readable at 768px.
 *   4. Reservations "New reservation" stays on one line at 390px.
 *   5. OrdersView take-out ticket: Cancel calls onCancelLine on a normal line; package lines render no Cancel button.
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MenuPicker } from '@/app/pos/_orders/MenuPicker';
import { OrdersView } from '@/app/pos/_orders/OrdersView';
import { PosContext, type PosContextValue } from '@/app/pos/_shell/pos-context';
import { IDS, MENU, PERSON, id } from './helpers/t527-menu';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SRC = join(__dirname, '..', 'src');
const read = (p: string) => readFileSync(join(SRC, p), 'utf8').split('\r\n').join('\n');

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

const posCtx = (): PosContextValue =>
  ({
    storeId: 's1',
    paired: true,
    personId: PERSON,
    offlineActorPersonId: null,
    online: true,
    openStands: [],
    stateVersion: 1,
    pendingEvents: [],
    soldOut: [],
    held: new Set(['record_sale']),
    ordersSnapshot: null,
    bodiesRef: { current: {} },
    requestDrain: () => undefined,
    setResultsHandler: () => undefined,
  }) as unknown as PosContextValue;

describe('WO-37 Item 2 - MenuPicker "..." beside dish, shorter card, never adds dish', () => {
  it('places the 48px "..." control beside the dish without pb-14, and clicking it never adds the dish', async () => {
    const onChange = vi.fn();
    await act(async () =>
      root.render(
        createElement(
          PosContext.Provider,
          { value: posCtx() },
          createElement(MenuPicker, {
            menu: MENU,
            packageOpen: false,
            heads: 2,
            cart: [],
            onChange,
          }),
        ),
      ),
    );
    const grill = [...host.querySelectorAll('nav button')].find((b) => b.textContent === 'Grill') as HTMLButtonElement;
    await act(async () => grill.click());

    const more = host.querySelector<HTMLButtonElement>('button[aria-label="Sold out options for Plain rice"]')!;
    expect(more).toBeTruthy();
    expect(more.className).toContain('min-h-12');
    expect(more.className).toContain('min-w-12');

    const itemBtn = [...host.querySelectorAll<HTMLButtonElement>('ul button')].find((b) => b.textContent?.startsWith('Plain rice'))!;
    expect(itemBtn.contains(more)).toBe(false);
    expect(itemBtn.className).not.toContain('pb-14');
    expect(itemBtn.className).toContain('pr-16');

    await act(async () => more.click());
    expect(more.getAttribute('aria-expanded')).toBe('true');
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('WO-37 Item 5 - OrdersView take-out ticket Cancel button', () => {
  const A = id(810);
  const T0 = '2026-11-07T09:00:00.000Z';

  it('calls onCancelLine for a normal take-out line and renders no Cancel on a package line', async () => {
    const onCancelLine = vi.fn();
    const noop = () => undefined;
    await act(async () =>
      root.render(
        createElement(OrdersView, {
          readOnly: false,
          tiles: [{ sessionId: A, standId: null, standNumber: null, mode: 'take_out', headsCashier: 0, headsServer: null, openedAtDevice: T0, packageName: 'Unli Grill', needsHeads: false, headsMismatch: false, pending: false }],
          sessions: {
            [A]: {
              headsCashier: 0,
              headsServer: null,
              loaded: true,
              lines: [
                { id: id(811), name: 'Unli Grill', qty: 1, unitPrice: '449.00', note: null, optionNames: [], kitchenStatus: 'queued', pending: false, cancelled: false, addedAtDevice: T0, isPackage: true },
                { id: id(812), name: 'Cola', qty: 1, unitPrice: '80.00', note: null, optionNames: [], kitchenStatus: 'queued', pending: false, cancelled: false, addedAtDevice: T0 },
              ],
            },
          },
          selectedSessionId: A,
          nowMs: Date.parse(T0) + 60_000,
          onSeat: noop,
          onTakeOut: noop,
          onSelect: noop,
          onAddItems: noop,
          onCancelLine,
        }),
      ),
    );
    const cancels = [...host.querySelectorAll<HTMLButtonElement>('button')].filter((b) => (b.textContent ?? '').trim() === 'Cancel');
    expect(cancels).toHaveLength(1);
    expect(cancels[0]!.getAttribute('aria-label')).toBe('Cancel Cola');
    await act(async () => cancels[0]!.click());
    expect(onCancelLine).toHaveBeenCalledWith(id(812));
  });
});

describe('WO-37 Items 1, 3, 4 - responsive breakpoints and wrapping', () => {
  it('at 1024 the summary stays beside the menu, narrower, with two menu columns', () => {
    const src = read('app/pos/_orders/OrderDialogs.tsx');
    expect(src).toContain('lg:flex-row lg:items-start');
    expect(src).toContain('lg:w-72 lg:shrink-0 xl:w-96');
    expect(read('app/pos/_orders/MenuPicker.tsx')).toContain('grid-cols-2 gap-3 xl:grid-cols-3');
  });

  it('PosShell hides secondary header items below lg so store name fits at 768', () => {
    const src = read('app/pos/_shell/PosShell.tsx');
    expect(src).toContain('hidden lg:inline');
    expect(src).toContain('lg:inline-flex');
    expect(src).toContain('lg:hidden');
  });

  it('Reservations "New reservation" stays on one line at 390px', () => {
    const src = read('app/pos/_reservations/Reservations.tsx');
    expect(src).toMatch(/className=\{`\$\{SECONDARY\}[^`]*whitespace-nowrap[^`]*`\}\s+disabled=\{!paired\}\s+onClick=\{openNew\}/);
  });
});
