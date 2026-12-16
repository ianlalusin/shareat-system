// @vitest-environment happy-dom
/**
 * T-663 leftovers: PendingFormMirror / PendingReport follow the enclosing form's status. `useFormStatus` is mocked (the workspace react-dom is 18,
 * where the hook does not exist; see SubmitButton.tsx), so each case flips `pending` and reads the DOM.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';

const status = { pending: false };
vi.mock('react-dom', async (orig) => ({ ...(await orig<typeof import('react-dom')>()), useFormStatus: () => ({ pending: status.pending }) }));
import { PendingFormMirror, PendingReport } from '../src/components/feedback/PendingControls';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(() => {
  document.body.replaceChildren();
  status.pending = false;
});
async function render(el: ReturnType<typeof h>) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(el));
  return { root, host };
}

describe('T-663 pending controls', () => {
  it('PendingFormMirror disables the Receive button outside the form, then restores it [kills: Receive pressed twice]', async () => {
    const outside = document.createElement('button');
    outside.setAttribute('form', 'rf');
    outside.textContent = 'Receive';
    document.body.append(outside);
    const { root } = await render(h('form', { id: 'rf' }, h(PendingFormMirror, { forId: 'rf' })));
    expect(outside.disabled).toBe(false);
    status.pending = true;
    await act(async () => root.render(h('form', { id: 'rf' }, h(PendingFormMirror, { forId: 'rf' }))));
    expect(outside.disabled).toBe(true);
    expect(outside.getAttribute('aria-busy')).toBe('true');
    expect(outside.textContent).toBe('Receive');
    status.pending = false;
    await act(async () => root.render(h('form', { id: 'rf' }, h(PendingFormMirror, { forId: 'rf' }))));
    expect(outside.disabled).toBe(false);
    expect(outside.hasAttribute('aria-busy')).toBe(false);
    expect(outside.textContent).toBe('Receive');
  });

  it('PendingReport tells its owner when the form runs [kills: a second drag while the order saves]', async () => {
    const seen: boolean[] = [];
    const { root } = await render(h(PendingReport, { onPending: (p: boolean) => seen.push(p) }));
    status.pending = true;
    await act(async () => root.render(h(PendingReport, { onPending: (p: boolean) => seen.push(p) })));
    expect(seen).toEqual([false, true]);
  });
});
