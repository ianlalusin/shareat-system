// @vitest-environment happy-dom
/** T-779 S3 - the compact photo rows: tile on the left, words and buttons beside it; every other photo box as before. */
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
import { PhotoUpload } from '../src/components/upload/PhotoUpload';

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

  it('after an upload the words, Replace and Remove are beside the tile', async () => {
    send.mockResolvedValue({ fileId: 'f1', contentType: 'image/jpeg', byteSize: 2048 });
    const li = rows(await mount(fill()))[1]!;
    await pick(li);
    const tile = tileOf(li)!;
    const buttons = [...li.querySelectorAll('button')].filter((b) => b !== tile);
    expect(buttons.map((b) => b.textContent)).toEqual(['Replace', 'Remove']);
    const column = boxOf(li).closest('.flex-1')!;
    expect(column.contains(tile)).toBe(false);
    for (const b of buttons) expect(column.contains(b)).toBe(true);
    expect(visibleText(column)).toContain('Uploaded');
    expect(before(boxOf(li), buttons[0]!)).toBe(true);
    expect(tile.getAttribute('aria-label')).toBe('Photo of Check the grill: open full size');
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

describe('PhotoUpload without beside is the box it was', () => {
  it('empty', async () => {
    const host = await mount(h(PhotoUpload, { name: 'p', purpose: 'receipt_photo', label: 'Receipt photo' }));
    expect(host.innerHTML).toMatchInlineSnapshot(`"<div class="space-y-2"><div class="relative h-24 w-24 overflow-hidden rounded-[10px] border border-dashed border-field-border bg-neutral-100 dark:bg-neutral-800"><button type="button" aria-label="Receipt photo: Add photo or PDF" aria-busy="false" class="relative flex h-24 w-24 items-center justify-center overflow-hidden rounded-[inherit] text-sm text-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"><svg viewBox="0 0 24 24" class="h-8 w-8" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M12 16V5M7.5 9.5 12 5l4.5 4.5M5 19h14"></path></svg></button></div><input type="file" name="p" accept="image/jpeg,image/png,image/webp,application/pdf" tabindex="-1" class="sr-only py-2 text-sm"><p class="max-w-[12rem] text-xs text-muted">Add photo or PDF</p><p class="sr-only" aria-live="polite">Add photo or PDF</p><div class="flex flex-wrap gap-2 text-xs"></div><dialog aria-label="Receipt photo" class="erp-lightbox open:flex flex-col max-h-[95dvh] max-w-[95vw] overflow-hidden rounded-[10px] text-sm border border-field-border bg-surface p-4 text-ink backdrop:bg-black/60"></dialog></div>"`);
  });

  it('on file', async () => {
    const host = await mount(h(PhotoUpload, { name: 'p', purpose: 'receipt_photo', label: 'Receipt photo', existing: { fileId: 'f1', kind: 'image' } }));
    expect(host.innerHTML).toMatchInlineSnapshot(`"<div class="space-y-2"><div class="relative h-24 w-24 overflow-hidden rounded-[10px] border border-field-border bg-field"><button type="button" aria-label="Receipt photo: open full size" aria-busy="false" class="relative flex h-24 w-24 items-center justify-center overflow-hidden rounded-[inherit] text-sm text-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"><img src="/files/f1" alt="Receipt photo (on file)" loading="lazy" class="h-full w-full object-cover"></button></div><input type="file" name="p" accept="image/jpeg,image/png,image/webp,application/pdf" tabindex="-1" class="sr-only py-2 text-sm"><p class="max-w-[12rem] text-xs text-muted">On file</p><p class="sr-only" aria-live="polite">On file</p><div class="flex flex-wrap gap-2 text-xs"><button type="button" class="rounded-[10px] border border-field-border bg-field px-2 py-1 text-xs text-ink">Replace</button></div><dialog aria-label="Receipt photo" class="erp-lightbox open:flex flex-col max-h-[95dvh] max-w-[95vw] overflow-hidden rounded-[10px] text-sm border border-field-border bg-surface p-4 text-ink backdrop:bg-black/60"></dialog></div>"`);
  });
});
