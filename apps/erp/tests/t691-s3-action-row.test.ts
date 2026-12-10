// @vitest-environment happy-dom
/**
 * T-691 S3 - the ACTION ROW contract (Ian, 7 Dec 2026): primary rightmost, secondary to its left, a destructive action set apart on the
 * far left; on a phone full width (1 = fills, 2 = 1:1, 3 = 1:1:1 when every label is 10 characters or fewer, else the primary on top).
 * DialogActions reads the roles from the buttons (`data-act`) and the band gets `data-n` / `data-fit`; the CSS does the rest.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DialogActions } from '../src/components/ui';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement | null = null;
let root: Root | null = null;
async function mount(node: ReturnType<typeof h>): Promise<HTMLElement> {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => { root!.render(node); });
  return host;
}
afterEach(async () => {
  await act(async () => { root?.unmount(); });
  host?.remove();
  host = root = null;
});

const css = readFileSync(join(__dirname, '..', 'src', 'app', 'globals.css'), 'utf8');

describe('DialogActions marks the action row', () => {
  it('reads each button\'s role, counts them, and says whether every label is short', async () => {
    const el = await mount(h(DialogActions, null,
      h('button', { type: 'submit', className: 'bg-brand' }, 'Save'),
      h('button', { type: 'button' }, 'Cancel'),
      h('button', { type: 'button', className: 'border border-danger' }, 'Void'),
    ));
    const band = el.querySelector<HTMLElement>('[data-dialog-actions]')!;
    expect(band.dataset.n).toBe('3');
    expect(band.dataset.fit).toBe('short');
    expect([...band.querySelectorAll('button')].map((b) => b.dataset.act)).toEqual(['primary', 'secondary', 'danger']);
  });

  it('a label longer than 10 characters makes the row "long" (the primary then takes a row of its own on a phone)', async () => {
    const el = await mount(h(DialogActions, null,
      h('button', { type: 'submit' }, 'Record absence'),
      h('button', { type: 'button' }, 'Cancel'),
    ));
    const band = el.querySelector<HTMLElement>('[data-dialog-actions]')!;
    expect(band.dataset.n).toBe('2');
    expect(band.dataset.fit).toBe('long');
  });

  it('a round icon button does not count towards the label length', async () => {
    const el = await mount(h(DialogActions, null,
      h('button', { type: 'submit', className: 'bg-brand' }, 'Save'),
      h('button', { type: 'button', className: 'erp-icon-btn' }, 'A very long accessible name'),
    ));
    expect(el.querySelector<HTMLElement>('[data-dialog-actions]')!.dataset.fit).toBe('short');
  });
});

describe('the action row CSS', () => {
  it('orders destructive, secondary, primary (primary rightmost) at every width', () => {
    expect(css).toMatch(/\[data-dialog-actions\] > \[data-act="danger"\] \{ order: 0; margin-right: auto; \}/);
    expect(css).toMatch(/\[data-dialog-actions\] > \[data-act="secondary"\] \{ order: 1; \}/);
    expect(css).toMatch(/\[data-dialog-actions\] > \[data-act="primary"\] \{ order: 2; \}/);
  });

  it('on a phone the buttons share the row (1 fills, 2 are 1:1, a long 3-row puts the primary on top); the dialog footer, SaveBar and edit footer follow the same rules', () => {
    const at = css.indexOf('/* T-691 S3, ACTION ROW');
    expect(at).toBeGreaterThan(-1);
    const block = css.slice(at, css.indexOf('/* T-672 S3: the', at));
    expect(block).toContain('@media (max-width: 639px)');
    expect(block).toMatch(/\[data-save-bar\]/);
    expect(block).toMatch(/\.erp-dialog-footer/);
    expect(block).toMatch(/\[data-edit-footer\]/);
    expect(block).toMatch(/flex: 1 1 0/);
    expect(block).toMatch(/\[data-n="1"\] > :is\(button, a\) \{ flex-basis: 100%; \}/);
    expect(block).toMatch(/\[data-fit="long"\]\[data-n="3"\] > \[data-act="primary"\]/);
    expect(block).toMatch(/order: -1/);
  });
});
