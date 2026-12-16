// @vitest-environment happy-dom
/**
 * T-737 S2 - the "Variation of" picker takes part in EditableRecord's dirty tracking (hand-back fix 2). Rendered for real in happy-dom.
 * Mutant killed: the chosen parent riding in a type=hidden input, which the dirty test skips - choosing only a new parent would leave the
 * record "clean" (no `parentId` in `__changed`, nothing to stop another record opening), and Cancel (form.reset()) would not restore it.
 */
import { createElement, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/forms', () => ({
  useLookupCheck: (_run: unknown, input: unknown) => (input ? { options: [{ id: 'P2', name: 'Pork belly', code: 'PB-1' }], more: false } : null),
}));
vi.mock('../src/app/items/actions', () => ({ searchVariationParentsAction: vi.fn() }));

import { VariationParentPicker } from '../src/app/items/VariationParentPicker';
import { formChangedNames } from '../src/components/forms/EditableRecord';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const form = () => host.querySelector('form') as HTMLFormElement;
const parentValue = () => new FormData(form()).get('parentId');
const button = (label: string) => (Array.from(host.querySelectorAll('button')) as HTMLButtonElement[]).find((b) => (b.textContent ?? '').includes(label))!;
async function draw(selected: { id: string; label: string } | null) {
  await act(async () => {
    root.render(createElement('form', null, createElement(VariationParentPicker as never, { name: 'parentId', selected } as never)));
  });
}
async function type(text: string) {
  const box = host.querySelector('input[type=search]') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, text);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('T-737 S2: the Variation-of parent is tracked by the form', () => {
  it('untouched: carries the stored parent and is not dirty', async () => {
    await draw({ id: 'P1', label: 'Pork (PK-0)' });
    expect(parentValue()).toBe('P1');
    expect(formChangedNames(form())).toEqual([]);
  });

  it('choosing only a different parent makes the form dirty, and that parent is what Save posts', async () => {
    await draw({ id: 'P1', label: 'Pork (PK-0)' });
    await act(async () => button('Change').click());
    await type('pork');
    await act(async () => button('Pork belly (PB-1)').click());
    expect(parentValue()).toBe('P2');
    expect(formChangedNames(form())).toEqual(['parentId']);
  });

  it('clearing the parent (Change, then nothing) is dirty and posts an empty parent', async () => {
    await draw({ id: 'P1', label: 'Pork (PK-0)' });
    await act(async () => button('Change').click());
    expect(parentValue()).toBe('');
    expect(formChangedNames(form())).toEqual(['parentId']);
  });

  it('adding a parent to an item that had none is dirty', async () => {
    await draw(null);
    await type('pork');
    await act(async () => button('Pork belly (PB-1)').click());
    expect(formChangedNames(form())).toEqual(['parentId']);
  });

  it('Cancel (form.reset) puts the stored parent back and the form is clean again', async () => {
    await draw({ id: 'P1', label: 'Pork (PK-0)' });
    await act(async () => button('Change').click());
    await type('pork');
    await act(async () => button('Pork belly (PB-1)').click());
    await act(async () => form().reset());
    expect(parentValue()).toBe('P1');
    expect(formChangedNames(form())).toEqual([]);
    expect(host.textContent).toContain('Pork (PK-0)');
  });
});
