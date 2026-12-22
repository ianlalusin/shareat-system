import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Action gates p4 - `/money-transfers`: the PIN-verified "Reverse" control is drawn only for a row whose store the viewer holds `transfer_funds` at.
 * Data layer mocked, markup asserted.
 */
const H: { canVoid: boolean } = { canVoid: true };
const ROW = {
  id: 't-1', orgId: 'org-1', storeId: 'store-1', fromMoneyAccountId: 'a-1', toMoneyAccountId: 'a-2', amountOut: '100.00', amountIn: '100.00', feeAccountCode: null,
  transferDate: '2026-12-20', reference: null, notes: null, journalEntryId: 'j-1', status: 'posted', fromName: 'Cashier cash', toName: 'Office cash', fee: '0.00', settles: false, inRemittance: false,
};

vi.mock('next/navigation', () => ({
  usePathname: () => '/money-transfers',
  useSearchParams: () => new URLSearchParams(),
  redirect: (to: string) => { throw new Error(`redirect:${to}`); },
  notFound: () => { throw new Error('notFound'); },
}));
vi.mock('@/components/shell/Page', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), Page: ({ children }: { children: unknown }) => children }));
vi.mock('@/lib/flash', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), withFlash: vi.fn(async (p: Promise<unknown>) => p), redirectWithFlash: vi.fn() }));
vi.mock('@/lib/store-scope', () => ({
  storeListScope: vi.fn(async () => ({ actor: { orgId: 'org-1', personId: 'u-1' }, storeIds: ['store-1'], all: false })),
}));
vi.mock('@/lib/action-access', () => ({ canAct: vi.fn(async () => H.canVoid), actionsAllowed: vi.fn(async () => ({})) }));
vi.mock('../../src/app/expenses/lib', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  withOrgPrincipal: async (_o: string, fn: (tx: unknown) => unknown) => fn({}),
}));
vi.mock('../../src/app/money-transfers/actions', () => ({ voidMoneyTransferAction: vi.fn(), recordMoneyTransferAction: vi.fn(), settleBetweenStoresAction: vi.fn() }));
vi.mock('../../src/app/money-transfers/lib', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listStores: vi.fn(async () => [{ id: 'store-1', name: 'Lipa', code: 'LIPA' }]),
  listAccountBalances: vi.fn(async () => []),
  listTransferableAccounts: vi.fn(async () => []),
  listSettlementPairs: vi.fn(async () => []),
  listTransfersPage: vi.fn(async () => ({ rows: [ROW], total: 1, page: 1, pageSize: 50 })),
}));

async function render(): Promise<string> {
  const mod = await import('../../src/app/money-transfers/page');
  const element = await mod.default({ searchParams: Promise.resolve({}) });
  return renderToStaticMarkup(element as never);
}

beforeEach(() => { H.canVoid = true; });

describe('action gates p4 - /money-transfers reverse control', () => {
  it('a viewer holding transfer_funds at the row store sees Reverse', async () => {
    expect(await render()).toContain('Reverse money transfer');
  });

  it('a viewer without it sees the row but no Reverse control', async () => {
    H.canVoid = false;
    const html = await render();
    expect(html).toContain('Cashier cash');
    expect(html).not.toContain('Reverse money transfer');
  });
});
