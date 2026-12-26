import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { splitDays } from '../../src/app/remittance/split-days';

/**
 * WO-12 / T-777 S9 — Remittance page: negative days and drawer Top up.
 *
 * Tests first:
 *   1. splitDays: negative owed always leaves "Not yet remitted" (even if state says unremitted),
 *      zero owed stays out of "Not yet remitted" when closed, positive owed stays in "Not yet remitted".
 *   2. Remittance page: negative day renders "Drawer paid out ₱X more than it took in" in the
 *      remitted/closed list (never under "Not yet remitted"); when below float, shows
 *      "The drawer is ₱X below its float." and a "Top up" button (hover/aria-label:
 *      "Top up the drawer from the office") ONLY when below float and ONLY with `transfer_funds`.
 *   3. Money transfers page: valid top-up URL opens the Record transfer modal prefilled with from,
 *      to, amount, date; an address with another store's account, an unauthorized store's account,
 *      same account, or a bad amount opens an empty form.
 */

const STORE_A = '11111111-1111-4111-8111-111111111111';
const STORE_B = '22222222-2222-4222-8222-222222222222';
const OFFICE_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DRAWER_A = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const OFFICE_B = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const DRAWER_B = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const state = {
  days: [] as Array<{
    businessDate: string;
    movement: string;
    allocated: string;
    owed: string;
    salesDayId: string | null;
    salesDayStatus: string | null;
    remittable: boolean;
    shortAccounts?: { name: string | null; amount: string }[];
    state: 'nothing_owed' | 'unremitted' | 'partially_remitted' | 'remitted';
  }>,
  floor: { floatTarget: '5000.00' as string | null, cashierBalance: '3500.00', floatPosition: '3500.00' },
  canTransfer: true,
  mtStoreIds: [STORE_A] as string[] | undefined,
  mtUsable: [
    { id: OFFICE_A, storeId: STORE_A, name: 'Office cash', instrument: 'cash', custodian: 'office', glAccountCode: '1130', balance: '20000.00' },
    { id: DRAWER_A, storeId: STORE_A, name: 'Cashier cash', instrument: 'cash', custodian: 'cashier', glAccountCode: '1110', balance: '3500.00' },
    { id: OFFICE_B, storeId: STORE_B, name: 'Office cash', instrument: 'cash', custodian: 'office', glAccountCode: '1130', balance: '15000.00' },
    { id: DRAWER_B, storeId: STORE_B, name: 'Cashier cash', instrument: 'cash', custodian: 'cashier', glAccountCode: '1110', balance: '5000.00' },
  ],
};

vi.mock('next/navigation', () => ({
  usePathname: () => '/money-transfers',
  useSearchParams: () => new URLSearchParams(),
  redirect: (to: string) => { throw new Error(`redirect:${to}`); },
  notFound: () => { throw new Error('notFound'); },
}));

vi.mock('@shareat/auth', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  heldCapabilities: vi.fn(async () => new Set(state.canTransfer ? ['transfer_funds'] : [])),
  can: vi.fn(async (_tx: unknown, _actor: unknown, cap: string) => cap === 'transfer_funds' && state.canTransfer),
}));

vi.mock('@/components/shell/Page', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  Page: ({ actions, children }: { actions?: unknown; children?: unknown }) =>
    createElement('div', null, actions as never, children as never),
}));

vi.mock('@/components/ui', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const RealFormModal = actual.FormModal as (props: Record<string, unknown>) => unknown;
  return {
    ...actual,
    FormModal: (props: Record<string, unknown>) =>
      createElement(
        'div',
        { 'data-modal-title': String(props.title ?? ''), 'data-modal-default-open': String(Boolean(props.defaultOpen)) },
        RealFormModal(props) as never,
      ),
  };
});

vi.mock('@/lib/flash', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  withFlash: vi.fn(async (p: Promise<unknown>) => p),
  redirectWithFlash: vi.fn(),
}));

vi.mock('@/lib/store-scope', () => ({
  storePageScope: vi.fn(async () => ({ actor: { orgId: 'org-1', personId: 'u-1' }, storeId: STORE_A })),
  listStoreIds: vi.fn(async () => [STORE_A]),
  storeListScope: vi.fn(async (_path: string, requested?: string) => ({
    actor: { orgId: 'org-1', personId: 'u-1' },
    storeIds: requested ? [requested] : state.mtStoreIds,
    all: !requested && state.mtStoreIds === undefined,
  })),
}));

vi.mock('@/lib/action-access', () => ({
  canAct: vi.fn(async () => false),
  actionsAllowed: vi.fn(async () => ({})),
}));

vi.mock('../../src/app/expenses/lib', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listActingPersons: vi.fn(async () => []),
  withOrgPrincipal: async (_o: string, fn: (tx: unknown) => unknown) => fn({}),
}));

vi.mock('../../src/app/remittance/actions', () => ({
  createRemittanceAction: vi.fn(),
  resolveVarianceAction: vi.fn(),
  reverseRemittanceAction: vi.fn(),
  setCashPolicyAction: vi.fn(),
}));

vi.mock('../../src/app/remittance/lib', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  endDays: vi.fn(async () => state.days),
  cashierAccounts: vi.fn(async () => [
    { id: DRAWER_A, storeId: STORE_A, name: 'Cashier cash', instrument: 'cash', custodian: 'cashier', glAccountCode: '1110', floatTarget: state.floor.floatTarget, balance: state.floor.cashierBalance },
  ]),
  officeAccounts: vi.fn(async () => [
    { id: OFFICE_A, storeId: STORE_A, name: 'Office cash', instrument: 'cash', custodian: 'office', glAccountCode: '1130' },
  ]),
  recentRemittances: vi.fn(async () => []),
  openVariances: vi.fn(async () => []),
  openVarianceCountForOrg: vi.fn(async () => 0),
  cashCustodyFindings: vi.fn(async () => []),
  storeCashPolicy: vi.fn(async () => null),
  tillFloorPosition: vi.fn(async () => state.floor),
  today: vi.fn(() => '2026-12-23'),
  withOrgPrincipal: async (_o: string, fn: (tx: unknown) => unknown) => fn({}),
}));

vi.mock('../../src/app/money-transfers/actions', () => ({
  createMoneyTransferAction: vi.fn(),
  settleBetweenStoresAction: vi.fn(),
  voidMoneyTransferAction: vi.fn(),
}));

vi.mock('../../src/app/money-transfers/lib', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listStores: vi.fn(async () => [
    { id: STORE_A, name: 'Lipa', code: 'LIPA' },
    { id: STORE_B, name: 'Malvar', code: 'MLV' },
  ]),
  listAccountBalances: vi.fn(async () => state.mtUsable),
  listTransferableAccounts: vi.fn(async () => state.mtUsable),
  listSettlementPairs: vi.fn(async () => []),
  listTransfersPage: vi.fn(async () => ({ rows: [], total: 0, page: 1, pageSize: 50 })),
}));

beforeEach(() => {
  state.days = [];
  state.floor = { floatTarget: '5000.00', cashierBalance: '3500.00', floatPosition: '3500.00' };
  state.canTransfer = true;
  state.mtStoreIds = [STORE_A];
});

describe('WO-12 — splitDays (negative, zero, positive)', () => {
  it('moves any day with owed < 0 out of Not yet remitted and into remittedNewestFirst, even if state says unremitted', () => {
    const negNothing = { businessDate: '2026-12-20', owed: '-1250.50', state: 'nothing_owed' };
    const negUnremitted = { businessDate: '2026-12-21', owed: '-300.00', state: 'unremitted' };
    const zeroClosed = { businessDate: '2026-12-19', owed: '0.00', state: 'remitted' };
    const zeroNothing = { businessDate: '2026-12-18', owed: '0', state: 'nothing_owed' };
    const positive = { businessDate: '2026-12-22', owed: '4500.00', state: 'unremitted' };

    const { notRemitted, remittedNewestFirst } = splitDays([
      zeroNothing,
      zeroClosed,
      negNothing,
      negUnremitted,
      positive,
    ]);

    expect(notRemitted.map((d) => d.businessDate)).toEqual(['2026-12-22']);
    expect(remittedNewestFirst.map((d) => d.businessDate)).toEqual([
      '2026-12-21',
      '2026-12-20',
      '2026-12-19',
      '2026-12-18',
    ]);
  });
});

describe('WO-12 — Remittance page: negative days and below-float Top up', () => {
  async function renderRemittance(): Promise<string> {
    const mod = await import('../../src/app/remittance/page');
    const el = await mod.default({ searchParams: Promise.resolve({}) });
    return renderToStaticMarkup(el as never);
  }

  it('shows negative day in the closed list with "Drawer paid out ₱X more than it took in", not in "Not yet remitted"', async () => {
    state.days = [
      {
        businessDate: '2026-12-21',
        movement: '-1250.50',
        allocated: '0.00',
        owed: '-1250.50',
        salesDayId: 'sd-1',
        salesDayStatus: 'verified',
        remittable: true,
        state: 'nothing_owed',
      },
    ];
    const html = await renderRemittance();
    expect(html).toContain('Every day is remitted.');
    expect(html).toContain('Drawer paid out ₱1,250.50 more than it took in');
  }, 30_000);

  it('when below float and viewer has transfer_funds, shows the line and Top up button linking to /money-transfers with office cash, drawer, shortfall and today', async () => {
    state.floor = { floatTarget: '5000.00', cashierBalance: '3500.00', floatPosition: '3500.00' };
    state.canTransfer = true;
    const html = await renderRemittance();
    expect(html).toContain('The drawer is ₱1,500.00 below its float.');
    expect(html).toContain('>Top up<');
    expect(html).toContain('title="Top up the drawer from the office"');
    expect(html).toContain(`from=${OFFICE_A}`);
    expect(html).toContain(`to=${DRAWER_A}`);
    expect(html).toContain('amount=1500.00');
    expect(html).toContain('date=2026-12-23');
    expect(html).toContain(`store=${STORE_A}`);
  });

  it('when at or above float, or when the store has no float target, shows neither the line nor the Top up button', async () => {
    state.floor = { floatTarget: '5000.00', cashierBalance: '5000.00', floatPosition: '5000.00' };
    let html = await renderRemittance();
    expect(html).not.toContain('below its float.');
    expect(html).not.toContain('>Top up<');

    state.floor = { floatTarget: '5000.00', cashierBalance: '6200.00', floatPosition: '6200.00' };
    html = await renderRemittance();
    expect(html).not.toContain('below its float.');
    expect(html).not.toContain('>Top up<');

    state.floor = { floatTarget: null, cashierBalance: '1000.00', floatPosition: '1000.00' };
    html = await renderRemittance();
    expect(html).not.toContain('below its float.');
    expect(html).not.toContain('>Top up<');
  });

  it('without transfer_funds at the store, shows the line but NO Top up button', async () => {
    state.floor = { floatTarget: '5000.00', cashierBalance: '3500.00', floatPosition: '3500.00' };
    state.canTransfer = false;
    const html = await renderRemittance();
    expect(html).toContain('The drawer is ₱1,500.00 below its float.');
    expect(html).not.toContain('>Top up<');
    expect(html).not.toContain('Top up the drawer from the office');
  });
});

describe('WO-32 — each account counts by itself', () => {
  async function renderDay(day: { owed: string; movement: string; short: { name: string | null; amount: string }[]; state: 'nothing_owed' | 'unremitted' }): Promise<string> {
    state.days = [
      { businessDate: '2026-12-21', movement: day.movement, allocated: '0.00', owed: day.owed, shortAccounts: day.short, salesDayId: 'sd-1', salesDayStatus: 'verified', remittable: true, state: day.state },
    ];
    const mod = await import('../../src/app/remittance/page');
    return renderToStaticMarkup((await mod.default({ searchParams: Promise.resolve({}) })) as never);
  }

  it('cash only, drawer below zero: the sentence stands alone, Nothing owed, closed list', async () => {
    const html = await renderDay({ owed: '0.00', movement: '-5000.00', short: [{ name: null, amount: '5000.00' }], state: 'nothing_owed' });
    expect(html).toContain('Drawer paid out ₱5,000.00 more than it took in');
    expect(html).toContain('Nothing owed');
    expect(html).toContain('Every day is remitted.');
    expect(html).not.toContain('₱0.00</span><span class="block');
  }, 30_000);

  it('mixed day: the amount owed with the sentence under it, in Not yet remitted', async () => {
    const html = await renderDay({ owed: '20000.00', movement: '15000.00', short: [{ name: null, amount: '5000.00' }], state: 'unremitted' });
    expect(html).toMatch(/₱20,000\.00<\/span><span[^>]*>Drawer paid out ₱5,000\.00 more than it took in/);
    expect(html).not.toContain('Every day is remitted.');
  });

  it('a wallet below zero is named in place of Drawer', async () => {
    const html = await renderDay({ owed: '8000.00', movement: '5000.00', short: [{ name: 'Second wallet', amount: '3000.00' }], state: 'unremitted' });
    expect(html).toContain('Second wallet paid out ₱3,000.00 more than it took in');
    expect(html).not.toContain('Drawer paid out');
  });
});

describe('WO-12 — /money-transfers prefill checked on the server', () => {
  async function renderTransfers(params: Record<string, string>): Promise<string> {
    const mod = await import('../../src/app/money-transfers/page');
    const el = await mod.default({ searchParams: Promise.resolve(params) });
    return renderToStaticMarkup(el as never);
  }

  function recordModalSlice(html: string): string {
    const idx = html.indexOf('data-modal-title="Record a transfer"');
    expect(idx, 'Record a transfer modal present').toBeGreaterThanOrEqual(0);
    return html.slice(idx, idx + 8000);
  }

  it('valid top-up URL opens the transfer modal prefilled with from, to, amount and date', async () => {
    const html = await renderTransfers({
      store: STORE_A,
      from: OFFICE_A,
      to: DRAWER_A,
      amount: '1500.00',
      date: '2026-12-23',
    });
    const modal = recordModalSlice(html);
    expect(modal).toContain('data-modal-default-open="true"');
    expect(modal).toMatch(new RegExp(`<option[^>]*selected=""[^>]*value="${OFFICE_A}"|<option[^>]*value="${OFFICE_A}"[^>]*selected=""`));
    expect(modal).toMatch(new RegExp(`<option[^>]*selected=""[^>]*value="${DRAWER_A}"|<option[^>]*value="${DRAWER_A}"[^>]*selected=""`));
    expect(modal).toContain('value="1500.00"');
    expect(modal).toContain('value="2026-12-23"');
  });

  it('an address naming another store\'s account opens an empty form', async () => {
    const html = await renderTransfers({
      store: STORE_A,
      from: OFFICE_B,
      to: DRAWER_A,
      amount: '1500.00',
      date: '2026-12-23',
    });
    const modal = recordModalSlice(html);
    expect(modal).toContain('data-modal-default-open="true"');
    expect(modal).not.toMatch(new RegExp(`<option[^>]*selected=""[^>]*value="${OFFICE_B}"|<option[^>]*value="${OFFICE_B}"[^>]*selected=""`));
    expect(modal).not.toMatch(new RegExp(`<option[^>]*selected=""[^>]*value="${DRAWER_A}"|<option[^>]*value="${DRAWER_A}"[^>]*selected=""`));
    expect(modal).not.toContain('value="1500.00"');
  });

  it.each(['-100.00', '0', '0.00', 'abc', 'NaN', '100.123', ''])('a bad amount (%s) opens an empty form', async (badAmount) => {
    const html = await renderTransfers({
      store: STORE_A,
      from: OFFICE_A,
      to: DRAWER_A,
      amount: badAmount,
      date: '2026-12-23',
    });
    const modal = recordModalSlice(html);
    expect(modal).toContain('data-modal-default-open="true"');
    expect(modal).not.toMatch(new RegExp(`<option[^>]*selected=""[^>]*value="${OFFICE_A}"|<option[^>]*value="${OFFICE_A}"[^>]*selected=""`));
    expect(modal).not.toMatch(new RegExp(`<option[^>]*selected=""[^>]*value="${DRAWER_A}"|<option[^>]*value="${DRAWER_A}"[^>]*selected=""`));
    if (badAmount) expect(modal).not.toContain(`value="${badAmount}"`);
  });

  it('a bad date opens an empty form', async () => {
    const html = await renderTransfers({
      store: STORE_A,
      from: OFFICE_A,
      to: DRAWER_A,
      amount: '1500.00',
      date: '2026-02-30',
    });
    const modal = recordModalSlice(html);
    expect(modal).toContain('data-modal-default-open="true"');
    expect(modal).not.toMatch(new RegExp(`<option[^>]*selected=""[^>]*value="${OFFICE_A}"|<option[^>]*value="${OFFICE_A}"[^>]*selected=""`));
    expect(modal).not.toContain('value="1500.00"');
  });

  it('normal /money-transfers load without prefill params keeps the modal closed and empty', async () => {
    const html = await renderTransfers({});
    const modal = recordModalSlice(html);
    expect(modal).toContain('data-modal-default-open="false"');
    expect(modal).not.toMatch(new RegExp(`<option[^>]*selected=""[^>]*value="${OFFICE_A}"|<option[^>]*value="${OFFICE_A}"[^>]*selected=""`));
  });
});
