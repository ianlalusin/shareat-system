// @vitest-environment happy-dom
/** T-805 slice 2 - "Print slip" in the Table code window prints the same slip the table start does. */
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ slips: [] as unknown[] }));
const VIEW = vi.hoisted(() => ({ code: 'QX7M2K', version: 1, expiresAt: '2027-01-02T06:30:00.000Z', joinUrl: 'https://customer.shareat.net/join?t=QX7M2KABCDEFGH', tableLabel: 'Stand 4', storeName: 'Sample Store' }));
vi.mock('@/app/pos/table-code/actions', () => ({ tableCodeAction: async () => ({ ok: true, view: VIEW }), newTableCodeAction: vi.fn() }));
vi.mock('@/lib/pos-print/adapter', () => ({
  printTableSlip: async (view: unknown) => {
    h.slips.push(view);
    return 'printed';
  },
}));

import { TableCodeDialog } from '@/app/pos/_orders/TableCodeDialog';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => {
  document.body.innerHTML = '';
});

describe('the Table code window', () => {
  it('Print slip sends the table\'s code, link, table and store to the slip printer', async () => {
    const proto = HTMLDialogElement.prototype as unknown as { showModal: () => void; close: () => void };
    proto.showModal = vi.fn();
    proto.close = vi.fn();
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    await act(async () => root.render(createElement(TableCodeDialog, { storeId: 's', sessionId: 'x', label: 'Stand 4', online: true, layout: { width: 58, font: 'normal' }, onClose: () => undefined })));
    const print = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Print slip')!;
    await act(async () => print.click());
    expect(h.slips).toEqual([VIEW]);
    await act(async () => root.unmount());
  });
});
