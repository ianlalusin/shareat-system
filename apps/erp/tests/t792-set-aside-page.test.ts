/** T-792 S1 - the page maps each set-aside event on the server: only the listed fields leave it, never the payload. */
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const { listPosQuarantine } = vi.hoisted(() => ({ listPosQuarantine: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('../src/lib/held-stores', () => ({ heldStoresFor: async () => [{ id: 'store-a', name: 'A' }] }));
vi.mock('../src/lib/viewing-store-page', () => ({ viewingStoreFor: async () => ({ storeId: 'store-a' }) }));
vi.mock('../src/app/expenses/lib', () => ({ withOrgPrincipal: (_org: string, fn: (tx: unknown) => unknown) => fn({}) }));
vi.mock('../src/lib/page-access', () => ({ requirePageAccess: async () => ({ actor: { orgId: 'org', personId: 'p' }, refusal: null }), StoreNotAvailable: () => null }));
vi.mock('@shareat/domain', () => ({ findSalesReceiptByNo: vi.fn(), listDayCloses: async () => ({ closes: [] }), listPendingApprovals: async () => [], listWalletPaymentsToCheck: async () => ({ payments: [] }), listPosQuarantine }));
vi.mock('../src/app/pos-fixes/actions', () => ({ replaySetAsideFixAction: vi.fn(), discardSetAsideFixAction: vi.fn(), checkWalletPaymentFixAction: vi.fn() }));

import PosFixesPage from '../src/app/pos-fixes/page';
import { SetAside } from '../src/app/pos-fixes/SetAside';

type Props = Parameters<typeof SetAside>[0];

function find(node: unknown, type: unknown): ReactElement<Props> | null {
  if (Array.isArray(node)) return node.reduce<ReactElement<Props> | null>((found, child) => found ?? find(child, type), null);
  if (!node || typeof node !== 'object') return null;
  const el = node as ReactElement<{ children?: unknown }>;
  if (el.type === type) return el as unknown as ReactElement<Props>;
  return find(el.props?.children, type);
}

const row = (id: string, at: string, over: Record<string, unknown>) => ({ id, seq: 1, kind: 'sale.completed', personName: 'Cara Counter', occurredAtDevice: new Date(at), receivedAt: new Date(at), error: 'POS_EVENT_REFUSED: This table is already paid.', payload: {}, ...over });

describe('T-792 - what the page sends to the browser', () => {
  it('maps oldest first to exactly the listed fields; a payload with seniors reaches neither the props nor the HTML', async () => {
    listPosQuarantine.mockResolvedValue([
      row('later', '2026-12-31T05:10:00Z', { kind: 'lines.added', personName: null, error: 'POS_EVENT_PERSON_REFUSED: That person is not active any more. (stored without its payload: database error 22021)', payload: { device: { total: '99.00' } } }),
      row('earlier', '2026-12-31T05:05:00Z', { payload: { device: { total: '450.00' }, seniors: [{ dinerNo: 1, kind: 'senior', idNumber: 'OSCA-9990042', holderName: 'Zyxwv Quillfeather' }] } }),
      row('odd', '2026-12-31T05:20:00Z', { kind: 'never.heard_of', error: 'POS_EVENT_PERSON_REFUSED: That person (0f8fad5b-d9cb-469f-a165-70867728950e) is not on this organisation\'s staff list.', payload: { device: { total: 'not money' } } }),
      row('badsale', '2026-12-31T05:30:00Z', { payload: { device: { total: 'not money' } } }),
    ]);
    const el = find(await PosFixesPage({ searchParams: Promise.resolve({}) }), SetAside)!;
    const items = el.props.items;
    expect(items.map((i) => i.id)).toEqual(['earlier', 'later', 'odd', 'badsale']);
    expect(items[0]).toEqual({ id: 'earlier', when: 'Dec 31, 2026, 1:05 PM', what: 'Sale', who: 'Cara Counter', amount: '450.00', why: 'This table is already paid' });
    expect(items[1]).toMatchObject({ what: 'Order', who: 'Not on the staff list', amount: null, why: 'That person is not active any more' });
    expect(items[2]).toMatchObject({ what: 'Change', amount: null, why: "That person is not on this organisation's staff list" });
    expect(items[3]!.amount).toBeNull();
    const sent = JSON.stringify(el.props) + renderToStaticMarkup(createElement(SetAside, el.props));
    for (const secret of ['OSCA-9990042', 'Quillfeather', 'seniors', 'payload', 'dinerNo']) expect(sent).not.toContain(secret);
  });
});
