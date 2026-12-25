// @vitest-environment happy-dom
/** T-779 / WO-16 - the list editor: items added, reordered and retired in one window, refusals in the server's words. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';

const save = vi.fn();
const refresh = vi.fn();
vi.mock('../src/app/settings/checklists/actions', () => ({ saveChecklistAction: (...a: unknown[]) => save(...a) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }), usePathname: () => '/settings/checklists', useSearchParams: () => new URLSearchParams() }));

import { ChecklistEditor } from '../src/app/settings/checklists/ChecklistEditor';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const kept = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => void kept.set(k, v),
  removeItem: (k: string) => void kept.delete(k),
});
const mounted: Array<() => void> = [];
beforeEach(() => {
  (HTMLDialogElement.prototype as unknown as { showModal: () => void }).showModal = function (this: HTMLElement) {
    this.setAttribute('open', '');
  };
  (HTMLDialogElement.prototype as unknown as { close: () => void }).close = function (this: HTMLElement) {
    this.removeAttribute('open');
  };
});
afterEach(async () => {
  for (const stop of mounted.splice(0)) await act(async () => stop());
  kept.clear();
  save.mockReset();
  refresh.mockReset();
});

const LIST = {
  id: 't1', name: 'Opening prep', shift: 'opening' as const, positionId: null, position: 'Anyone', isActive: true, version: '1',
  items: [{ id: 'a', text: 'Grill', needsPhoto: true }, { id: 'b', text: 'Counter', needsPhoto: false }],
};

async function mount() {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(h(ChecklistEditor, { storeId: 's1', personId: 'p1', positions: [{ id: 'pos', name: 'Cashier' }], lists: [LIST] })));
  mounted.push(() => {
    root.unmount();
    host.remove();
  });
  return host;
}
const button = (host: ParentNode, name: string) => [...host.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name)!;
const click = (el: Element) => act(async () => (el as HTMLElement).click());
const type = (el: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
const texts = (host: ParentNode) => [...host.querySelectorAll<HTMLInputElement>('input[aria-label^="Item "]')].map((i) => i.value);

describe('ChecklistEditor', () => {
  it('reorders, retires and adds items, and sends them in the order shown', async () => {
    save.mockResolvedValue({ ok: true });
    const host = await mount();
    await click(button(host, 'Edit Opening prep'));
    expect(texts(host)).toEqual(['Grill', 'Counter']);
    await click(button(host, 'Move item 2 up'));
    await click(button(host, 'Retire item 2'));
    await click(button(host, 'Add item'));
    await type(host.querySelector<HTMLInputElement>('input[aria-label="Item 2"]')!, 'Sweep');
    await click(button(host, 'Save'));
    expect(save.mock.calls[0]![0]).toEqual({
      id: 't1', storeId: 's1', shift: 'opening', positionId: null, name: 'Opening prep', isActive: true,
      items: [{ id: 'b', text: 'Counter', needsPhoto: false, sortOrder: 0 }, { text: 'Sweep', needsPhoto: false, sortOrder: 1 }],
    });
    expect(refresh).toHaveBeenCalled();
  });

  it("a new checklist is refused in the server's words and keeps what was typed", async () => {
    save.mockResolvedValue({ ok: false, error: 'An active checklist template needs at least one active item.' });
    const host = await mount();
    await click(button(host, 'Checklist'));
    await type(host.querySelector<HTMLInputElement>('input[name="name"]')!, 'Closing');
    await click(button(host, 'Save'));
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('An active checklist template needs at least one active item.');
    expect(host.querySelector<HTMLInputElement>('input[name="name"]')!.value).toBe('Closing');
    expect(save.mock.calls[0]![0]).toMatchObject({ name: 'Closing', items: [] });
    expect((save.mock.calls[0]![0] as { id?: string }).id).toBeUndefined();
  });
});
