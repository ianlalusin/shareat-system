// @vitest-environment happy-dom
/** T-779 / WO-16 - Accept and Send back: what is sent, the refusal in the server's words, the typed note kept. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';

const sendBack = vi.fn();
const accept = vi.fn();
const refresh = vi.fn();
vi.mock('../src/app/checklists/actions', () => ({
  sendBackChecklistAction: (...a: unknown[]) => sendBack(...a),
  acceptChecklistAction: (...a: unknown[]) => accept(...a),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

import { ReviewForm } from '../src/app/checklists/ReviewForm';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const kept = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => void kept.set(k, v),
  removeItem: (k: string) => void kept.delete(k),
});
const mounted: Array<() => void> = [];
async function mount(ownWork = false) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      h(ReviewForm, {
        draftKey: 'r', storeId: 's1', reportId: 'r1', ownWork,
        items: [{ id: 'i1', text: 'Wipe', done: false, fileId: null }, { id: 'i2', text: 'Grill', done: true, fileId: null }],
      }),
    ),
  );
  const stop = () => {
    root.unmount();
    host.remove();
  };
  mounted.push(stop);
  return { host, stop: () => act(async () => stop()) };
}
afterEach(async () => {
  for (const stop of mounted.splice(0)) await act(async () => stop());
  kept.clear();
  sendBack.mockReset();
  accept.mockReset();
  refresh.mockReset();
});

const button = (host: HTMLElement, name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === name)!;
const click = (el: Element) => act(async () => (el as HTMLElement).click());
const type = (el: HTMLTextAreaElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });

describe('ReviewForm', () => {
  it('own work: no Accept, and why; Send back stays', async () => {
    const { host } = await mount(true);
    expect(button(host, 'Accept')).toBeUndefined();
    expect(host.textContent).toContain('another manager must accept it');
    expect(button(host, 'Send back')).toBeDefined();
  });

  it('sends the ticked items and the note back', async () => {
    sendBack.mockResolvedValue({ ok: true });
    const { host } = await mount();
    await click(host.querySelectorAll('input[type="checkbox"]')[1]!);
    await type(host.querySelector('textarea')!, 'Redo the grill');
    await click(button(host, 'Send back'));
    expect(sendBack.mock.calls[0]![0]).toEqual({ reportId: 'r1', storeId: 's1', note: 'Redo the grill', itemIds: ['i2'] });
    expect(refresh).toHaveBeenCalled();
  });

  it("a refused Accept shows the server's words; the note and ticks are still there after a reload", async () => {
    accept.mockResolvedValue({ ok: false, error: 'You cannot accept a checklist you submitted or filled in yourself.' });
    const first = await mount();
    await click(first.host.querySelectorAll('input[type="checkbox"]')[0]!);
    await type(first.host.querySelector('textarea')!, 'Look again');
    await click(button(first.host, 'Accept'));
    expect(first.host.querySelector('[role="alert"]')!.textContent).toBe('You cannot accept a checklist you submitted or filled in yourself.');
    await first.stop();
    const { host } = await mount();
    expect(host.querySelector('textarea')!.value).toBe('Look again');
    expect((host.querySelectorAll('input[type="checkbox"]')[0] as HTMLInputElement).checked).toBe(true);
  });
});
