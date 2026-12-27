// @vitest-environment happy-dom
/** T-778 WO-6b - the photo box as one field of an edit form: Remove for a stored picture, Cancel puts it back, and a locked box that only shows. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';

const send = vi.fn();
vi.mock('../src/components/upload/upload-xhr', () => ({ sendFile: (...a: unknown[]) => send(...a), UploadSendError: class extends Error {} }));

import { PhotoUpload, type PhotoUploadProps } from '../src/components/upload/PhotoUpload';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mounted: Array<() => void> = [];
afterEach(async () => {
  for (const stop of mounted.splice(0)) await act(async () => stop());
  send.mockReset();
});

async function mount(over: Partial<PhotoUploadProps>) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const props = { name: 'walletQr', purpose: 'site_wallet_qr', label: 'QR', storeId: 's', formField: true, ...over } as PhotoUploadProps;
  await act(async () => root.render(h('dialog', { 'data-edit': true }, h('form', null, h(PhotoUpload, props)))));
  mounted.push(() => {
    root.unmount();
    host.remove();
  });
  return host;
}

const STORED = { fileId: 'old', kind: 'image' } as const;
const posted = (host: HTMLElement) => Object.fromEntries([...host.querySelectorAll<HTMLInputElement>('input[type="hidden"]')].map((i) => [i.name, i.value]));
const tile = (host: HTMLElement) => host.querySelector<HTMLButtonElement>('button[aria-label^="QR"]')!;
const viewButtons = (host: HTMLElement) => [...host.querySelectorAll('dialog dialog button')].map((b) => b.textContent);
const press = (el: Element) => act(async () => (el as HTMLElement).click());
const viewButton = (host: HTMLElement, name: string) => [...host.querySelectorAll('dialog dialog button')].find((b) => b.textContent === name)!;
const closeDialog = (host: HTMLElement) => act(async () => void host.querySelector('dialog[data-edit]')!.dispatchEvent(new Event('close')));

describe('a photo field of an edit form', () => {
  it('a stored picture can be removed: the form posts Removed, and closing without saving puts it back', async () => {
    const host = await mount({ existing: STORED });
    expect(posted(host)).toEqual({});
    await press(tile(host));
    expect(viewButtons(host)).toEqual(['Replace', 'Remove', 'Close']);
    await press(viewButton(host, 'Remove'));
    expect(posted(host)).toEqual({ walletQrRemoved: '1' });
    expect(tile(host).textContent).toBe('Add photo');
    await closeDialog(host);
    expect(posted(host)).toEqual({});
    expect(host.querySelector('img')?.getAttribute('src')).toBe('/files/old');
  });

  it('a new pick posts its id, and closing without saving forgets it', async () => {
    send.mockResolvedValue({ fileId: 'new', contentType: 'image/png', byteSize: 10 });
    const host = await mount({});
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['x'], 'a.png', { type: 'image/png' })] });
    await act(async () => void input.dispatchEvent(new Event('change', { bubbles: true })));
    expect(posted(host)).toEqual({ walletQrFileId: 'new' });
    await closeDialog(host);
    expect(posted(host)).toEqual({});
  });

  it('after a refused save the picked picture, or the removal, is still posted; closing puts the stored one back', async () => {
    const picked = await mount({ existing: STORED, kept: { fileId: 'new' } });
    expect(posted(picked)).toEqual({ walletQrFileId: 'new' });
    expect(picked.querySelector('img')?.getAttribute('src')).toBe('/files/new');
    await closeDialog(picked);
    expect(posted(picked)).toEqual({});
    expect(picked.querySelector('img')?.getAttribute('src')).toBe('/files/old');

    const removed = await mount({ existing: STORED, kept: { removed: true } });
    expect(posted(removed)).toEqual({ walletQrRemoved: '1' });
  });

  it('locked: a stored picture opens with only Close, and there is nothing to pick', async () => {
    const host = await mount({ existing: STORED, locked: true });
    expect(host.querySelector('input[type="file"]')).toBeNull();
    await press(tile(host));
    expect(viewButtons(host)).toEqual(['Close']);
  });

  it('locked and empty: the tile says No photo and is off', async () => {
    const host = await mount({ locked: true });
    expect(tile(host).disabled).toBe(true);
    expect(tile(host).textContent).toBe('No photo');
  });
});
