// @vitest-environment happy-dom
/** T-791 - one photo box: a 64px tile, Replace and Remove inside the full-size view, and three photos that save by themselves. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';

const send = vi.fn();
vi.mock('../src/components/upload/upload-xhr', () => ({ sendFile: (...a: unknown[]) => send(...a), UploadSendError: class extends Error {} }));

import { PhotoThumb } from '../src/components/upload/PhotoThumb';
import { PhotoUpload, type PhotoUploadProps } from '../src/components/upload/PhotoUpload';
import type { PhotoAction } from '../src/lib/photo-save';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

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
  vi.restoreAllMocks();
});

const upload = (over: Partial<PhotoUploadProps> = {}) => h(PhotoUpload, { name: 'photo', purpose: 'menu_item_photo', label: 'Menu photo', ...over });
const STORED = { fileId: 'old', kind: 'image' } as const;

const tile = (host: HTMLElement) => host.querySelector<HTMLButtonElement>('button[aria-label^="Menu photo"]')!;
const input = (host: HTMLElement) => host.querySelector<HTMLInputElement>('input[type="file"]')!;
const view = (host: HTMLElement) => host.querySelector('dialog')!;
const inView = (host: HTMLElement) => [...view(host).querySelectorAll('button')].map((b) => b.textContent);
const beside = (host: HTMLElement) => [...host.querySelectorAll('button')].filter((b) => !b.closest('dialog') && b !== tile(host)).map((b) => b.textContent);
const byText = (root: Element, name: string) => [...root.querySelectorAll('button')].find((b) => b.textContent === name)!;
const click = (el: Element) => act(async () => (el as HTMLElement).click());
const picker = (host: HTMLElement) => vi.spyOn(input(host), 'click').mockImplementation(() => undefined);

async function pick(host: HTMLElement) {
  Object.defineProperty(input(host), 'files', { configurable: true, value: [new File(['x'], 'a.jpg', { type: 'image/jpeg' })] });
  await act(async () => {
    input(host).dispatchEvent(new Event('change', { bubbles: true }));
  });
}
const sent = (fileId = 'new') => send.mockResolvedValue({ fileId, contentType: 'image/jpeg', byteSize: 2048 });

describe('the tile', () => {
  it('empty: 64px, says Add photo, prints nothing beside, and opens the picker', async () => {
    const host = await mount(upload());
    const click_ = picker(host);
    expect(tile(host).className).toContain('h-16');
    expect(tile(host).dataset.erpSize).toBe('free');
    expect(tile(host).textContent).toBe('Add photo');
    expect([...host.querySelectorAll('p:not(.sr-only)')]).toHaveLength(0);
    await click(tile(host));
    expect(click_).toHaveBeenCalledTimes(1);
  });

  it('a purpose that takes a PDF says so inside the tile', async () => {
    const host = await mount(upload({ purpose: 'receipt_photo' }));
    expect(tile(host).textContent).toBe('Add photo or PDF');
  });

  it('a person photo is a circle', async () => {
    const host = await mount(upload({ purpose: 'staff_photo' }));
    expect(tile(host).parentElement!.className).toContain('rounded-full');
  });

  it('filled: opens the view, which has Replace and Close; nothing beside the tile', async () => {
    const host = await mount(upload({ existing: STORED }));
    const click_ = picker(host);
    await click(tile(host));
    expect(click_).not.toHaveBeenCalled();
    expect(inView(host)).toEqual(['Replace', 'Close']);
    expect(beside(host)).toEqual([]);
    await click(byText(view(host), 'Replace'));
    expect(click_).toHaveBeenCalledTimes(1);
    expect(view(host).children).toHaveLength(0);
  });

  it('a photo just chosen can be removed from the view, which puts the stored one back', async () => {
    sent();
    const host = await mount(upload({ existing: STORED }));
    await pick(host);
    expect(beside(host)).toEqual([]);
    await click(tile(host));
    expect(inView(host)).toEqual(['Replace', 'Remove', 'Close']);
    await click(byText(view(host), 'Remove'));
    expect(host.querySelector('img')!.getAttribute('src')).toBe('/files/old');
    expect(host.querySelector('input[name="photoFileId"]')).toBeNull();
  });
});

describe('Retry, Choose another and Cancel', () => {
  it('only Cancel while uploading', async () => {
    send.mockReturnValue(new Promise(() => undefined));
    const host = await mount(upload());
    await pick(host);
    expect(beside(host)).toEqual(['Cancel']);
    await click(byText(host, 'Cancel'));
    expect(tile(host).textContent).toBe('Add photo');
    expect(beside(host)).toEqual([]);
  });

  it('all three after a failure, and Cancel puts the stored photo back', async () => {
    send.mockRejectedValue(new Error('down'));
    const host = await mount(upload({ existing: STORED }));
    await pick(host);
    expect(beside(host)).toEqual(['Retry', 'Choose another', 'Cancel']);
    await click(byText(host, 'Cancel'));
    expect(host.querySelector('img')!.getAttribute('src')).toBe('/files/old');
  });
});

describe('a stored file', () => {
  it('a guarded one is fetched once per open, and Replace needs no second view', async () => {
    const host = await mount(upload({ purpose: 'leave_document', existing: STORED }));
    const click_ = picker(host);
    expect(host.querySelectorAll('img')).toHaveLength(0);
    await click(tile(host));
    expect([...host.querySelectorAll('img')].map((i) => i.getAttribute('src'))).toEqual(['/files/old?open=1']);
    await click(byText(view(host), 'Replace'));
    expect(click_).toHaveBeenCalledTimes(1);
    expect(host.querySelectorAll('img')).toHaveLength(0);
  });

  it('PhotoThumb has neither Replace nor Remove', async () => {
    const host = await mount(h(PhotoThumb, { purpose: 'menu_item_photo', label: 'Menu photo', existing: STORED }));
    await click(tile(host));
    expect(inView(host)).toEqual(['Close']);
  });
});

const photoAction = () => vi.fn<PhotoAction>();

describe('a photo that is the whole form', () => {
  const saving = (action: ReturnType<typeof photoAction>, remove?: ReturnType<typeof photoAction>) =>
    upload({ existing: STORED, autoSave: { action, remove, values: { menuItemId: 'm1' } } });
  const posted = (fn: ReturnType<typeof photoAction>) => Object.fromEntries((fn.mock.calls[0]![0] as FormData).entries());

  it('saves once when the upload is done', async () => {
    sent();
    const action = photoAction().mockResolvedValue(undefined);
    const host = await mount(saving(action));
    await pick(host);
    expect(action).toHaveBeenCalledTimes(1);
    expect(posted(action)).toEqual({ menuItemId: 'm1', photoFileId: 'new' });
  });

  it('a refused save shows the words beside the tile and puts the old photo back', async () => {
    sent();
    const action = photoAction().mockResolvedValue({ error: 'You may not change this photo.' });
    const host = await mount(saving(action));
    await pick(host);
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('You may not change this photo.');
    expect(host.querySelector('img')!.getAttribute('src')).toBe('/files/old');
    expect(action).toHaveBeenCalledTimes(1);
  });

  it('Remove in the view runs the page remove action once', async () => {
    const remove = photoAction().mockReturnValue(new Promise(() => undefined));
    const host = await mount(saving(photoAction(), remove));
    await click(tile(host));
    const button = byText(view(host), 'Remove');
    await act(async () => {
      button.click();
      button.click();
    });
    expect(remove).toHaveBeenCalledTimes(1);
    expect(posted(remove)).toEqual({ menuItemId: 'm1' });
  });

  it('without a remove action the stored photo has no Remove', async () => {
    const host = await mount(saving(photoAction()));
    await click(tile(host));
    expect(inView(host)).toEqual(['Replace', 'Close']);
  });
});
