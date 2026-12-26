// @vitest-environment happy-dom
/**
 * T-785 S4 - Out on the stockroom phone, in happy-dom: which reasons are offered, what Confirm sends, and what the screen says.
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => ({ signIn: vi.fn(), touch: vi.fn(), putAway: vi.fn(), out: vi.fn(), signOut: vi.fn() }));
vi.mock('../src/app/stockroom/actions', () => ({ stockroomSignInAction: H.signIn, stockroomTouchAction: H.touch, stockroomPutAwayAction: H.putAway, stockroomOutAction: H.out, stockroomSignOutAction: H.signOut }));
vi.mock('next/navigation', () => ({ usePathname: () => '/stockroom', useSearchParams: () => new URLSearchParams(), useRouter: () => ({}) }));

import { IDLE_MS, Stockroom } from '../src/app/stockroom/Stockroom';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PORK = { itemId: 'i-pork', name: 'Pork', unit: 'kg' };
const RICE = { itemId: 'i-rice', name: 'Rice', unit: 'sack' };
const OIL = { itemId: 'i-oil', name: 'Oil', unit: 'l' };
const ROOMS = [
  { id: 'r-kitchen', name: 'Kitchen', use: true, holds: ['i-pork', 'i-rice'] },
  { id: 'r-dry', name: 'Dry store', use: false, holds: ['i-oil', 'i-rice'] },
];
const ALL = { move: true, used: true, waste: true, return: true };
const view = (over: Record<string, unknown> = {}) => ({
  personId: 'p-ann',
  personName: 'Ann',
  storeName: 'Lipa',
  rooms: ROOMS,
  out: ALL,
  wasteReasons: [{ value: 'spoilage', label: 'Spoilage' }],
  saleItems: ['i-pork'],
  deliveries: [
    { deliveryId: 'd-1', supplierId: 's-meat', supplierName: 'Meat Co', label: 'Fri, 25 Dec', itemIds: ['i-pork', 'i-oil'] },
    { deliveryId: 'd-2', supplierId: 's-dry', supplierName: 'Dry Co', label: 'Thu, 24 Dec', itemIds: ['i-rice'] },
  ],
  waiting: [],
  items: [PORK, RICE, OIL],
  ...over,
});

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  for (const m of Object.values(H)) m.mockReset();
  H.touch.mockResolvedValue(true);
  window.localStorage?.clear();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

const render = async (initial: unknown) => act(async () => root.render(createElement(Stockroom as never, { storeName: 'Lipa', initial })));
const buttons = (within: ParentNode = host) => Array.from(within.querySelectorAll('button')) as HTMLButtonElement[];
const button = (name: string, within: ParentNode = host) => buttons(within).find((b) => b.textContent?.trim() === name);
const press = async (name: string, within: ParentNode = host) => {
  const b = button(name, within);
  if (!b) throw new Error(`no button "${name}"; have: ${buttons(within).map((x) => x.textContent).join(' | ')}`);
  await act(async () => void b.click());
};
const select = (name: string) => host.querySelector(`select[name="${name}"]`) as HTMLSelectElement | null;
const choose = async (name: string, value: string) =>
  act(async () => {
    const el = select(name)!;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
const box = (label: string) => host.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement | null;
const type = async (el: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
const offered = async () => {
  const input = host.querySelector('[role="combobox"]') as HTMLInputElement;
  await act(async () => input.focus());
  await act(async () => void input.click());
  return Array.from(host.querySelectorAll('[role="option"]')).map((o) => o.textContent!.trim());
};
const add = async (name: string) => {
  await offered();
  const option = Array.from(host.querySelectorAll('[role="option"]')).find((o) => o.textContent!.trim() === name) as HTMLElement;
  await act(async () => {
    option.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    option.click();
  });
};
const confirmWindow = () => host.querySelector('dialog') as HTMLDialogElement;
const confirm = async () => {
  await press('Confirm');
  await press('Confirm', confirmWindow());
};
const out = async (room = 'r-kitchen') => {
  await choose('roomId', room);
  await press('Out');
};
const sent = () => H.out.mock.calls.at(-1)![0] as Record<string, unknown>;
const done = (word = 'Done') => ({ ok: true, done: word, view: view() });

describe('the reasons offered', () => {
  it('no Out button for a person who holds none of the four rights', async () => {
    await render(view({ out: { move: false, used: false, waste: false, return: false } }));
    expect(button('Out')).toBeUndefined();
  });

  it('only the reasons the person holds, each with its full name', async () => {
    await render(view({ out: { move: true, used: false, waste: false, return: false } }));
    await out();
    expect(button('Move')!.getAttribute('aria-label')).toBe('Move to another room');
    expect(button('Move')!.title).toBe('Move to another room');
    for (const name of ['Used', 'Waste', 'Return']) expect(button(name)).toBeUndefined();
  });

  it('nothing to type until a reason is picked', async () => {
    await render(view());
    await out();
    expect(host.querySelector('[role="combobox"]')).toBeNull();
    expect(button('Confirm')).toBeUndefined();
  });
});

describe('Used and Waste', () => {
  it('a storage room offers neither and says to move the goods first', async () => {
    await render(view());
    await out('r-dry');
    for (const name of ['Used', 'Waste']) expect(button(name)).toBeUndefined();
    expect(button('Move')).toBeDefined();
    expect(host.textContent).toContain('Move it to the kitchen first.');
  });

  it('Used sends the lines and says Sent to the manager', async () => {
    H.out.mockResolvedValue(done('Sent to the manager'));
    await render(view());
    await out();
    expect(button('Used')!.title).toBe('Used up');
    await press('Used');
    await add('Pork');
    await type(box('Pork, kg')!, '2');
    await confirm();
    expect(sent()).toMatchObject({ reason: 'used', roomId: 'r-kitchen', lines: [{ itemId: 'i-pork', quantity: '2' }] });
    expect(host.querySelector('[role="status"]')!.textContent).toBe('Sent to the manager');
  });

  it('warns on the line of an item sales already lower, only for Used, and does not refuse', async () => {
    H.out.mockResolvedValue(done('Sent to the manager'));
    await render(view());
    await out();
    await press('Used');
    await add('Pork');
    await add('Rice');
    const line = (name: string) => host.querySelector(`[data-line="${name}"]`)!.textContent;
    const WARNING = 'Sales already lower this. Enter only what packages and refills used.';
    expect(line('Pork')).toContain(WARNING);
    expect(line('Rice')).not.toContain(WARNING);
    await type(box('Pork, kg')!, '2');
    await confirm();
    expect(H.out).toHaveBeenCalledTimes(1);
    await press('Waste');
    await add('Pork');
    expect(line('Pork')).not.toContain(WARNING);
  });

  it('Waste asks why before Confirm, and sends it', async () => {
    H.out.mockResolvedValue(done('Sent to the manager'));
    await render(view());
    await out();
    expect(button('Waste')!.title).toBe('Waste or spoilage');
    await press('Waste');
    await add('Pork');
    await type(box('Pork, kg')!, '2');
    await press('Confirm');
    expect(host.textContent).toContain('Pick why it is waste.');
    expect(H.out).not.toHaveBeenCalled();
    await choose('wastageReason', 'spoilage');
    await confirm();
    expect(sent()).toMatchObject({ reason: 'waste', wastageReason: 'spoilage' });
  });
});

describe('Return', () => {
  it('a number typed for one side of Return never shows under the other', async () => {
    await render(view());
    await out();
    await press('Used');
    await add('Pork');
    await type(box('Pork, kg')!, '2');
    await press('Return');
    await choose('supplierId', 's-meat');
    await choose('deliveryId', 'd-1');
    expect(box('Pork, kg')!.value).toBe('');
    await type(box('Pork, kg')!, '1');
    await press('Waste');
    expect(box('Pork, kg')!.value).toBe('');
  });

  it('asks the supplier and the delivery, then lists what that delivery has in this room', async () => {
    H.out.mockResolvedValue(done());
    await render(view());
    await out();
    expect(button('Return')!.title).toBe('Return to supplier');
    await press('Return');
    expect(box('Pork, kg')).toBeNull();
    expect(Array.from(select('supplierId')!.options).map((o) => o.textContent)).toEqual(['Pick a supplier', 'Meat Co', 'Dry Co']);
    await choose('supplierId', 's-meat');
    expect(Array.from(select('deliveryId')!.options).map((o) => o.textContent)).toEqual(['Pick a delivery', 'Fri, 25 Dec']);
    await choose('deliveryId', 'd-1');
    expect(box('Pork, kg')).not.toBeNull();
    expect(box('Oil, l')).toBeNull(); // not in this room
    expect(box('Rice, sack')).toBeNull(); // not on this delivery
    await type(box('Pork, kg')!, '2');
    await press('Confirm');
    expect(host.textContent).toContain('Say why it goes back.');
    await type(host.querySelector('input[name="why"]') as HTMLInputElement, 'Spoiled');
    await confirm();
    expect(sent()).toMatchObject({ reason: 'return', supplierId: 's-meat', deliveryId: 'd-1', why: 'Spoiled', lines: [{ itemId: 'i-pork', quantity: '2' }] });
    expect(host.querySelector('[role="status"]')!.textContent).toBe('Done');
  });
});

describe('Move', () => {
  it('offers the items the room holds, sends the room and lines, and says Done', async () => {
    H.out.mockResolvedValue(done());
    await render(view());
    await out();
    await press('Move');
    expect(await offered()).toEqual(['Pork', 'Rice']);
    await add('Pork');
    await type(box('Pork, kg')!, '3');
    expect(Array.from(select('toRoomId')!.options).map((o) => o.textContent)).toEqual(['Pick a room', 'Dry store']);
    await choose('toRoomId', 'r-dry');
    await press('Confirm');
    expect(confirmWindow().textContent).toContain('Move to Dry store');
    expect(confirmWindow().textContent).toContain('3 kg');
    await press('Confirm', confirmWindow());
    expect(sent()).toMatchObject({ reason: 'move', roomId: 'r-kitchen', toRoomId: 'r-dry', lines: [{ itemId: 'i-pork', quantity: '3' }] });
    expect(host.querySelector('[role="status"]')!.textContent).toBe('Done');
    expect(box('Pork, kg')).toBeNull();
  });

  it('a lost reply keeps what was typed and sends the same id again', async () => {
    H.out.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue(done());
    await render(view());
    await out();
    await press('Move');
    await add('Pork');
    await type(box('Pork, kg')!, '3');
    await choose('toRoomId', 'r-dry');
    await confirm();
    expect(box('Pork, kg')!.value).toBe('3');
    expect(host.textContent).toContain('Check the internet');
    await confirm();
    expect(H.out.mock.calls[1]![0].requestId).toBe(H.out.mock.calls[0]![0].requestId);
  });

  it('a refusal is shown as it is, and what was typed stays', async () => {
    H.out.mockResolvedValue({ ok: false, message: 'Only 2 kg of Pork is in Kitchen.' });
    await render(view());
    await out();
    await press('Move');
    await add('Pork');
    await type(box('Pork, kg')!, '3');
    await choose('toRoomId', 'r-dry');
    await confirm();
    expect(host.textContent).toContain('Only 2 kg of Pork is in Kitchen.');
    expect(box('Pork, kg')!.value).toBe('3');
  });

  it('a destination picked under Move is not sent with another reason', async () => {
    H.out.mockResolvedValue(done('Sent to the manager'));
    await render(view());
    await out();
    await press('Move');
    await choose('toRoomId', 'r-dry');
    await press('Used');
    await add('Pork');
    await type(box('Pork, kg')!, '2');
    await confirm();
    expect(sent().reason).toBe('used');
    expect(sent().toRoomId).toBeUndefined();
  });

  it('choosing another room clears the Done line', async () => {
    H.out.mockResolvedValue(done());
    await render(view());
    await out();
    await press('Move');
    await add('Pork');
    await type(box('Pork, kg')!, '1');
    await choose('toRoomId', 'r-dry');
    await confirm();
    expect(host.querySelector('[role="status"]')!.textContent).toBe('Done');
    await choose('roomId', 'r-dry');
    expect(host.querySelector('[role="status"]')).toBeNull();
  });

  it('after the PIN lock the same person finds the lines, another person finds none', async () => {
    const lockAndSignIn = async (who: Record<string, string>) => {
      await act(async () => void (await vi.advanceTimersByTimeAsync(IDLE_MS + 5000)));
      expect(box('Pork, kg')).toBeNull();
      H.signIn.mockResolvedValue({ ok: true, view: view(who) });
      await press('7');
      await press('OK');
      for (const d of ['1', '2', '3', '4', '5', '6']) await press(d);
    };
    await render(view());
    await out();
    await press('Move');
    await add('Pork');
    await type(box('Pork, kg')!, '3');
    await lockAndSignIn({});
    expect(box('Pork, kg')!.value).toBe('3');
    await lockAndSignIn({ personId: 'p-bea', personName: 'Bea' });
    await press('Out');
    expect(box('Pork, kg')).toBeNull();
    expect(button('Move')!.getAttribute('aria-pressed')).toBe('false');
  });
});
