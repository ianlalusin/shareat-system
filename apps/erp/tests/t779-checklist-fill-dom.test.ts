// @vitest-environment happy-dom
/**
 * T-779 / WO-16 - ticking a checklist on a phone, in a real DOM. The server actions are stubbed: under test is what the person sees, what is kept and what is sent.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';

const submit = vi.fn();
const resubmit = vi.fn();
const refresh = vi.fn();
vi.mock('../src/app/checklists/actions', () => ({
  submitChecklistAction: (...a: unknown[]) => submit(...a),
  resubmitChecklistAction: (...a: unknown[]) => resubmit(...a),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

import { FillForm } from '../src/app/checklists/FillForm';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
// Node 26 has its own empty localStorage global, which hides the DOM's.
const kept = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => void kept.set(k, v),
  removeItem: (k: string) => void kept.delete(k),
  clear: () => kept.clear(),
});
const mounted: Array<() => void> = [];
async function mount(el: ReturnType<typeof h>) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(el));
  const stop = () => {
    root.unmount();
    host.remove();
  };
  mounted.push(stop);
  return { host, stop: () => act(async () => stop()) };
}
afterEach(async () => {
  for (const stop of mounted.splice(0)) await act(async () => stop());
  localStorage.clear();
  submit.mockReset();
  resubmit.mockReset();
  refresh.mockReset();
});

const ITEMS = [
  { id: 'i1', text: 'Wipe the counter', needsPhoto: false, done: false, fileId: null },
  { id: 'i2', text: 'Check the grill', needsPhoto: false, done: false, fileId: null },
];
const form = (over: Record<string, unknown> = {}) =>
  h(FillForm, { draftKey: 'k1', storeId: 's1', target: { kind: 'new', templateId: 't1', businessDate: '2026-12-26' }, items: ITEMS, ...over });

const boxes = (host: HTMLElement) => [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
const button = (host: HTMLElement, name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === name)!;
const click = (el: Element) => act(async () => (el as HTMLElement).click());

describe('FillForm', () => {
  it('each item is one tap on a row at least 44px high', async () => {
    const { host } = await mount(form());
    const label = boxes(host)[0]!.closest('label')!;
    expect(label.className).toContain('min-h-11');
    await click(label);
    expect(boxes(host)[0]!.checked).toBe(true);
  });

  it('what was ticked survives a reload, and Send sends it under one id', async () => {
    const first = await mount(form());
    await click(boxes(first.host)[1]!);
    await first.stop();
    const { host } = await mount(form());
    expect(boxes(host).map((b) => b.checked)).toEqual([false, true]);

    submit.mockResolvedValue({ ok: false, error: 'Attach a photo for "Check the grill" before submitting.' });
    await click(button(host, 'Send'));
    await click(button(host, 'Send'));
    expect(submit.mock.calls[0]![0]).toMatchObject({
      storeId: 's1',
      templateId: 't1',
      businessDate: '2026-12-26',
      items: [{ templateItemId: 'i1', done: false, fileId: null }, { templateItemId: 'i2', done: true, fileId: null }],
    });
    const ids = submit.mock.calls.map((c) => (c[0] as { reportId: string }).reportId);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("shows the server's own words and keeps the ticks", async () => {
    submit.mockResolvedValue({ ok: false, error: 'A checklist for this shift has already been submitted for that date.' });
    const { host } = await mount(form());
    await click(boxes(host)[0]!);
    await click(button(host, 'Send'));
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('A checklist for this shift has already been submitted for that date.');
    expect(boxes(host)[0]!.checked).toBe(true);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('says check the internet only when the device is offline', async () => {
    submit.mockRejectedValue(new TypeError('Failed to fetch'));
    const { host } = await mount(form());
    await click(boxes(host)[0]!);
    await click(button(host, 'Send'));
    expect(host.querySelector('[role="alert"]')!.textContent).toMatch(/check the internet/i);
    expect(boxes(host)[0]!.checked).toBe(true);
  });

  it('a sent report clears what was kept and reloads the screen', async () => {
    submit.mockResolvedValue({ ok: true });
    const { host } = await mount(form());
    await click(boxes(host)[0]!);
    await click(button(host, 'Send'));
    expect(refresh).toHaveBeenCalled();
    expect(localStorage.getItem('k1')).toBeNull();
  });

  it('a sent-back report sends only the items that can change, and keeps a stored photo by leaving it out', async () => {
    resubmit.mockResolvedValue({ ok: true });
    const { host } = await mount(form({ target: { kind: 'fix', reportId: 'r1' }, items: [{ ...ITEMS[1]!, done: true }] }));
    await click(boxes(host)[0]!);
    await click(button(host, 'Send again'));
    expect(resubmit.mock.calls[0]![0]).toEqual({ reportId: 'r1', storeId: 's1', items: [{ itemId: 'i2', done: true }] });
  });
});
