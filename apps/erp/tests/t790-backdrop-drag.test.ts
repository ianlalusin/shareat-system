// @vitest-environment happy-dom
/**
 * DEF-1095: selecting text in a window and releasing outside closed it. A browser then fires `click` on the common ancestor, which is the backdrop's own element.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('next/navigation', () => ({ usePathname: () => '/x', useSearchParams: () => new URLSearchParams() }));

import { Dialog } from '../src/components/ui/Dialog';
import { Lightbox } from '../src/components/upload/Lightbox';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mounted: Array<() => void> = [];
beforeEach(() => {
  (HTMLDialogElement.prototype as unknown as { showModal: () => void }).showModal = function (this: HTMLElement) {
    this.setAttribute('open', '');
  };
  (HTMLDialogElement.prototype as unknown as { close: () => void }).close = function (this: HTMLElement) {
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
});
afterEach(async () => {
  for (const stop of mounted.splice(0)) await act(async () => stop());
  document.body.replaceChildren();
});

async function mount(el: ReturnType<typeof h>) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(el));
  mounted.push(() => root.unmount());
  return host.querySelector('dialog') as HTMLDialogElement;
}

/** What Chromium fires for a mouse press on one element released on another. */
async function gesture(dialog: HTMLElement, down: Element, up: Element) {
  await act(async () => {
    down.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    up.dispatchEvent(new Event('pointerup', { bubbles: true }));
    (down === up ? down : dialog).dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}

const WINDOWS = [
  ['Dialog', (onClose: () => void) => h(Dialog, { open: true, onClose, title: 'T', children: h('input', { 'data-inside': true }) }), '[data-inside]'],
  ['Lightbox', (onClose: () => void) => h(Lightbox, { open: true, onClose, label: 'Photo', fileId: null, localSrc: 'x.png', kind: 'image', count: 0 } as never), 'img'],
] as const;

describe.each(WINDOWS)('%s backdrop', (_name, render, inside) => {
  async function open() {
    const onClose = vi.fn();
    const dialog = await mount(render(onClose));
    return { onClose, dialog, child: dialog.querySelector(inside)! };
  }
  it('a plain backdrop click closes', async () => {
    const { onClose, dialog } = await open();
    await gesture(dialog, dialog, dialog);
    expect(onClose).toHaveBeenCalled();
  });
  it('a press inside released on the backdrop does not close [kills: click target alone]', async () => {
    const { onClose, dialog, child } = await open();
    await gesture(dialog, child, dialog);
    expect(onClose).not.toHaveBeenCalled();
  });
  it('a press on the backdrop released inside does not close [kills: release not checked]', async () => {
    const { onClose, dialog, child } = await open();
    await gesture(dialog, dialog, child);
    expect(onClose).not.toHaveBeenCalled();
  });
  it('the next plain click after a drag still closes [kills: stale press remembered]', async () => {
    const { onClose, dialog, child } = await open();
    await gesture(dialog, child, dialog);
    await gesture(dialog, dialog, dialog);
    expect(onClose).toHaveBeenCalled();
  });
});

describe('the close button', () => {
  it('still closes', async () => {
    const onClose = vi.fn();
    const dialog = await mount(h(Dialog, { open: true, onClose, title: 'T' }));
    await act(async () => (dialog.querySelector('[aria-label="Close"]') as HTMLButtonElement).click());
    expect(onClose).toHaveBeenCalled();
  });
});

describe('one backdrop rule', () => {
  const sources = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? (e.name === '__tests__' ? [] : sources(join(dir, e.name))) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : [],
    );
  it('no ERP or customer window compares the click target itself [kills: a copied handler]', () => {
    const own = /\.target\s*===\s*[\w.]*(currentTarget|ref\.current)/;
    const files = ['apps/erp/src', 'apps/customer/src'].flatMap((d) => sources(join(__dirname, '../../..', d)));
    expect(files.length).toBeGreaterThan(100);
    expect(files.filter((f) => own.test(readFileSync(f, 'utf8')))).toEqual([]);
  });
});
