// @vitest-environment happy-dom
/** T-779 S3 - the compact photo rows: tile on the left, words and buttons beside it; the photo box itself is T-791. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';

const send = vi.fn();
vi.mock('../src/components/upload/upload-xhr', () => ({ sendFile: (...a: unknown[]) => send(...a), UploadSendError: class extends Error {} }));
vi.mock('../src/app/checklists/actions', () => ({
  submitChecklistAction: vi.fn(),
  resubmitChecklistAction: vi.fn(),
  sendBackChecklistAction: vi.fn(),
  acceptChecklistAction: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import { FillForm } from '../src/app/checklists/FillForm';
import { ReadItems } from '../src/app/checklists/ReadItems';
import { ReviewForm } from '../src/app/checklists/ReviewForm';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });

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
  send.mockReset();
});

const ITEMS = [
  { id: 'i1', text: 'Wipe the counter', needsPhoto: false, done: false, fileId: null },
  { id: 'i2', text: 'Check the grill', needsPhoto: true, done: false, fileId: null },
];
const fill = () => h(FillForm, { draftKey: 'k', storeId: 's1', target: { kind: 'new', templateId: 't1', businessDate: '2026-12-26' }, items: ITEMS });

const before = (a: Node, b: Node) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
const rows = (host: HTMLElement) => [...host.querySelectorAll('li')];
const tileOf = (li: Element) => li.querySelector<HTMLButtonElement>('button[aria-label^="Photo of"]');
const boxOf = (li: Element) => li.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
const visibleText = (el: Element) => {
  const copy = el.cloneNode(true) as Element;
  copy.querySelectorAll('.sr-only').forEach((n) => n.remove());
  return copy.textContent ?? '';
};

async function pick(li: Element) {
  const input = li.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, 'files', { configurable: true, value: [new File(['x'], 'grill.jpg', { type: 'image/jpeg' })] });
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

describe('FillForm compact rows', () => {
  it('the tile is 64px and comes before the text of a photo item', async () => {
    const li = rows(await mount(fill()))[1]!;
    const tile = tileOf(li)!;
    expect(tile.className).toContain('h-16');
    expect(tile.className).toContain('w-16');
    // Without this the compact desktop button rule shrinks the tile's button and leaves a band under the photo.
    expect(tile.dataset.erpSize).toBe('free');
    expect(before(tile, boxOf(li))).toBe(true);
    expect(tile.closest('label')).toBeNull();
    expect(boxOf(li).closest('label')!.className).toContain('min-h-11');
  });

  it('the empty tile says Add photo and nothing is printed beside it', async () => {
    const li = rows(await mount(fill()))[1]!;
    const tile = tileOf(li)!;
    expect(tile.textContent).toBe('Add photo');
    expect(visibleText(li)).toBe('Add photoCheck the grill');
    expect([...li.querySelectorAll('button')]).toHaveLength(1);
  });

  it('a no-photo item has a state box and no photo controls', async () => {
    const li = rows(await mount(fill()))[0]!;
    expect(li.querySelector('button')).toBeNull();
    expect(li.querySelector('input[type="file"]')).toBeNull();
    expect(li.querySelector('[role="img"].w-16')).not.toBeNull();
  });

  it('after an upload the words are beside the tile, and Replace and Remove are in the view', async () => {
    send.mockResolvedValue({ fileId: 'f1', contentType: 'image/jpeg', byteSize: 2048 });
    const li = rows(await mount(fill()))[1]!;
    await pick(li);
    const tile = tileOf(li)!;
    const column = boxOf(li).closest('.flex-1')!;
    expect(column.contains(tile)).toBe(false);
    expect(visibleText(column)).toContain('Uploaded');
    expect(column.querySelector('button')).toBeNull();
    expect(tile.getAttribute('aria-label')).toBe('Photo of Check the grill: open full size');
    await act(async () => tile.click());
    expect([...li.querySelectorAll('dialog button')].map((b) => b.textContent)).toEqual(['Replace', 'Remove', 'Close']);
  });

  it('ticking does not open the file picker, and the tile does not tick', async () => {
    const li = rows(await mount(fill()))[1]!;
    const picker = vi.spyOn(li.querySelector<HTMLInputElement>('input[type="file"]')!, 'click').mockImplementation(() => undefined);
    await act(async () => boxOf(li).closest('label')!.click());
    expect(boxOf(li).checked).toBe(true);
    expect(picker).not.toHaveBeenCalled();
    await act(async () => tileOf(li)!.click());
    expect(picker).toHaveBeenCalledTimes(1);
    expect(boxOf(li).checked).toBe(true);
  });
});

describe('review and read-only rows', () => {
  const stored = [{ id: 'i1', text: 'Check the grill', done: false, fileId: 'f1' }];

  const tileThenTextThenState = (li: Element) => {
    const tile = tileOf(li)!;
    const text = [...li.querySelectorAll('p')].find((p) => p.textContent === 'Check the grill')!;
    expect(tile.parentElement!.className).toContain('h-16');
    expect(tile.dataset.erpSize).toBe('free');
    expect(tile.getAttribute('aria-label')).toBe('Photo of Check the grill: open full size');
    expect(before(tile, text)).toBe(true);
    expect(text.parentElement!.textContent).toContain('Not done');
    expect(text.parentElement!.contains(tile)).toBe(false);
    return text;
  };

  it('review: tile, then text, then Not done and Redo on one line', async () => {
    const host = await mount(h(ReviewForm, { draftKey: 'r', storeId: 's1', reportId: 'r1', ownWork: false, items: stored }));
    const line = tileThenTextThenState(rows(host)[0]!).nextElementSibling!;
    expect(line.textContent).toBe('Not doneRedo');
  });

  it('read only: tile, then text, then the state', async () => {
    const host = await mount(h(ReadItems, { items: [{ ...stored[0]!, sentBack: true }] }));
    const line = tileThenTextThenState(rows(host)[0]!).nextElementSibling!;
    expect(line.textContent).toBe('Sent backNot done');
  });
});
