// @vitest-environment happy-dom
/** T-779 S4 - every row has a 64px tile: a photo, or a white box with the row's state. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';

const resubmit = vi.fn();
vi.mock('../src/app/checklists/actions', () => ({
  submitChecklistAction: vi.fn(),
  resubmitChecklistAction: (...a: unknown[]) => resubmit(...a),
  sendBackChecklistAction: vi.fn(),
  acceptChecklistAction: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import { FillForm, type FillItem, type FillTarget } from '../src/app/checklists/FillForm';
import { ReadItems } from '../src/app/checklists/ReadItems';
import { ReviewForm } from '../src/app/checklists/ReviewForm';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const kept = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => void kept.set(k, v),
  removeItem: (k: string) => void kept.delete(k),
});

const mounted: Array<() => void> = [];
async function mount(el: React.ReactElement) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(el));
  mounted.push(() => {
    root.unmount();
    host.remove();
  });
  return host;
}
afterEach(async () => {
  for (const stop of mounted.splice(0)) await act(async () => stop());
  kept.clear();
  resubmit.mockReset();
});

const item = (over: Partial<FillItem> = {}): FillItem => ({ id: 'i1', text: 'Wipe the counter', needsPhoto: false, done: false, fileId: null, ...over });
const NEW: FillTarget = { kind: 'new', templateId: 't1', businessDate: '2026-12-26' };
const FIX: FillTarget = { kind: 'fix', reportId: 'r1' };
const fill = (target: FillTarget, items: FillItem[]) => h(FillForm, { draftKey: 'k', storeId: 's1', target, items });

const rows = (host: HTMLElement) => [...host.querySelectorAll('li')];
const stateOfRow = (li: Element) => li.querySelector('[role="img"]')?.getAttribute('aria-label') ?? null;
const states = (host: HTMLElement) => rows(host).map(stateOfRow);
const boxOf = (li: Element) => li.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
const click = (el: Element) => act(async () => (el as HTMLElement).click());
const sendAgain = (host: HTMLElement) => click([...host.querySelectorAll('button')].find((b) => b.textContent === 'Send again')!);

describe('the box itself', () => {
  it('is a 64px white box before the text, a picture and not a button', async () => {
    const li = rows(await mount(fill(NEW, [item()])))[0]!;
    const tile = li.querySelector('[role="img"]')!;
    for (const c of ['h-16', 'w-16', 'shrink-0', 'bg-surface', 'border', 'rounded-[10px]']) expect(tile.className).toContain(c);
    expect(tile.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true');
    expect(li.querySelector('button')).toBeNull();
    expect(tile.compareDocumentPosition(boxOf(li)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(tile.closest('label')).toBeNull();
  });

  it('a row that still needs a photo keeps Add photo instead', async () => {
    const li = rows(await mount(fill(NEW, [item({ needsPhoto: true })])))[0]!;
    expect(stateOfRow(li)).toBeNull();
    expect(li.querySelector('button')!.textContent).toBe('Add photo');
  });
});

describe("the staff's new list", () => {
  it('swaps clock and check on tick and untick', async () => {
    const host = await mount(fill(NEW, [item()]));
    expect(states(host)).toEqual(['Waiting']);
    await click(boxOf(rows(host)[0]!));
    expect(states(host)).toEqual(['Done']);
    await click(boxOf(rows(host)[0]!));
    expect(states(host)).toEqual(['Waiting']);
  });
});

describe('a list that was sent back', () => {
  it('a no-photo item starts unticked with X, and is sent as done once ticked', async () => {
    resubmit.mockResolvedValue({ ok: true });
    const host = await mount(fill(FIX, [item({ done: true })]));
    expect(boxOf(rows(host)[0]!).checked).toBe(false);
    expect(states(host)).toEqual(['Sent back']);
    await click(boxOf(rows(host)[0]!));
    expect(states(host)).toEqual(['Done']);
    await sendAgain(host);
    expect(resubmit.mock.calls[0]![0]).toMatchObject({ items: [{ itemId: 'i1', done: true }] });
  });

  it('left unticked it is sent as not done', async () => {
    resubmit.mockResolvedValue({ ok: true });
    const host = await mount(fill(FIX, [item({ done: true })]));
    await sendAgain(host);
    expect(resubmit.mock.calls[0]![0]).toMatchObject({ items: [{ itemId: 'i1', done: false }] });
  });

  it('an item with a photo starts as before', async () => {
    const host = await mount(fill(FIX, [item({ needsPhoto: true, done: true, fileId: 'f1' })]));
    expect(boxOf(rows(host)[0]!).checked).toBe(true);
    expect(states(host)).toEqual([null]);
    expect(host.querySelector('img')!.getAttribute('src')).toBe('/files/f1');
  });

  it('a draft on the device still wins', async () => {
    kept.set('k', JSON.stringify({ reportId: null, done: { i1: true }, files: {} }));
    const host = await mount(fill(FIX, [item()]));
    expect(boxOf(rows(host)[0]!).checked).toBe(true);
    expect(states(host)).toEqual(['Done']);
  });
});

describe("the manager's list", () => {
  it('done, not done, and X while Redo is ticked', async () => {
    const items = [
      { id: 'a', text: 'A', done: true, fileId: null },
      { id: 'b', text: 'B', done: false, fileId: null },
      { id: 'c', text: 'C', done: true, fileId: 'f1' },
    ];
    const host = await mount(h(ReviewForm, { draftKey: 'r', storeId: 's1', reportId: 'r1', ownWork: false, items }));
    expect(states(host)).toEqual(['Done', 'Not done', null]);
    await click(boxOf(rows(host)[0]!));
    await click(boxOf(rows(host)[1]!));
    expect(states(host)).toEqual(['Sent back', 'Sent back', null]);
    expect(rows(host)[1]!.textContent).toContain('Not done');
    await click(boxOf(rows(host)[0]!));
    await click(boxOf(rows(host)[1]!));
    expect(states(host)).toEqual(['Done', 'Not done', null]);
  });
});

describe('the read-only list', () => {
  it('sent back, done, not done, not filled in', async () => {
    const row = (id: string, done: boolean | null, sentBack = false) => ({ id, text: id, done, sentBack, fileId: null });
    const host = await mount(h(ReadItems, { items: [row('a', true, true), row('b', true), row('c', false), row('d', null)] }));
    expect(states(host)).toEqual(['Sent back', 'Done', 'Not done', 'Waiting']);
  });
});
