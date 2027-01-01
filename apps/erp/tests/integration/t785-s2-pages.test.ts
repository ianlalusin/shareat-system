/**
 * T-785 S2 (WO-23) — the recorded number must not reach the counting person through a page: every screen they may open is rendered and searched.
 */
import { config } from 'dotenv';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { toBusinessDate } from '@shareat/core/datetime';

config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');

vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} }),
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  notFound: () => {
    throw new Error('notFound() called');
  },
}));
const HOLDER: { actor: { orgId: string; personId: string } | null } = { actor: null };
vi.mock('../../src/lib/session', () => ({
  requireActor: vi.fn(async () => HOLDER.actor!),
  requireSession: vi.fn(async () => ({ actor: HOLDER.actor! })),
}));
vi.mock('@/components/shell/Page', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  Page: ({ children, actions }: { children: unknown; actions?: unknown }) => [actions ?? null, children],
}));

import { closeDb } from '@shareat/db';
import { putAway, recordGoodsPurchase, openCountSession } from '@shareat/domain';
import { actorOf, asOrg, uid } from '../../../../packages/domain/tests/integration/_fixtures/t475-ap';
import { t785Fixture, type T785 } from '../../../../packages/domain/tests/integration/_fixtures/t785';

const sql = postgres(url, { max: 4 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

// A quantity no id, date or price would contain by accident.
const RECORDED = '8765.432';
// The number standing alone: the clock and random ids in made-up names can hold the same four digits.
const SECRET = /(?<![0-9a-f])8,?765(?![0-9a-f-])/;

let f: T785;
let counter: { orgId: string; personId: string };
let deliveryId = '';
let countId = '';

beforeAll(async () => {
  f = await t785Fixture(sql, 'pages');
  const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${f.orgId}, ${uid('Counter')}) returning id`;
  await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${f.orgId}, 'staff')`;
  await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${f.storeId})`;
  for (const g of ['put_away_stock', 'receive_delivery', 'record_stock_movement', 'transfer_stock', 'record_supplier_return', 'set_item_threshold', 'record_supplier_invoice']) {
    await sql`insert into person_grants (person_id, grant_name, granted_by, grant_source) values (${p!.id}, ${g}, ${f.adminId}, 'grant')`;
  }
  counter = actorOf(f.orgId, p!.id);
  await sql`insert into store_item_thresholds (org_id, store_id, item_id, low_stock_threshold, set_by) values (${f.orgId}, ${f.storeId}, ${f.porkId}, 100000, ${f.adminId})`;
  deliveryId = (
    await asOrg(f.orgId, (tx) =>
      recordGoodsPurchase(tx, f.admin, {
        requestId: crypto.randomUUID(), storeId: f.storeId, kind: 'supplier', supplierId: f.supplierId, referenceNo: null, deliveredOn: toBusinessDate(),
        proofFileId: f.receiptId, bill: null,
        lines: [{ itemId: f.porkId, orderedQuantity: RECORDED, purchaseUnit: 'kg', conversionFactor: '1', unitCost: '1', locationId: null }],
      }),
    )
  ).deliveryId;
  await asOrg(f.orgId, (tx) => putAway(tx, counter, { requestId: crypto.randomUUID(), storeId: f.storeId, roomId: f.kitchenId, lines: [{ itemId: f.porkId, quantity: '1' }] }));
  const opened = await asOrg(f.orgId, (tx) => openCountSession(tx, f.manager, { storeId: f.storeId, locationIds: [f.receivingId], countedOn: toBusinessDate() }));
  if (!opened.ok) throw new Error(opened.reason);
  countId = opened.sessionId;
});

type PageModule = { default: (props: never) => Promise<unknown> };
async function render(load: () => Promise<PageModule>, props: Record<string, unknown>): Promise<string> {
  const page = (await load()).default;
  const tree = await page(props as never);
  return renderToStaticMarkup(createElement('div', null, tree as never));
}

const screens = (): [string, () => Promise<string>][] => {
  const search = (extra: Record<string, string> = {}) => ({ searchParams: Promise.resolve({ store: f.storeId, ...extra }) });
  const record = (id: string) => ({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) });
  return [
    ['deliveries', () => render(() => import('../../src/app/inventory/deliveries/page') as never, search())],
    ['deliveries, waiting tab asked for', () => render(() => import('../../src/app/inventory/deliveries/page') as never, search({ tab: 'waiting' }))],
    ['the delivery', () => render(() => import('../../src/app/inventory/deliveries/[id]/page') as never, record(deliveryId))],
    ['stock on hand', () => render(() => import('../../src/app/inventory/page') as never, search())],
    ['low stock', () => render(() => import('../../src/app/inventory/low-stock/page') as never, search({ view: 'all' }))],
    ['transfers', () => render(() => import('../../src/app/inventory/transfers/page') as never, search())],
    ['returns', () => render(() => import('../../src/app/inventory/returns/page') as never, search())],
    ['the count of Receiving', () => render(() => import('../../src/app/inventory/counts/[id]/page') as never, record(countId))],
    ['the count sheet', () => render(() => import('../../src/app/inventory/counts/[id]/sheet/page') as never, record(countId))],
  ];
};

describe('the counting person', () => {
  it('finds the recorded number on none of the screens they may open', async () => {
    HOLDER.actor = counter;
    for (const [name, show] of screens()) {
      const html = await show();
      expect(html.length, name).toBeGreaterThan(200);
      // the one unit counted into the kitchen leaves 8764.432 waiting
      expect(html, name).not.toMatch(SECRET);
      expect(html, name).not.toMatch(/(?<![0-9a-f])8,?764(?![0-9a-f-])/);
    }
  });

  it('control: a manager sees it, so the search can find it', async () => {
    HOLDER.actor = f.manager;
    const seen: string[] = [];
    for (const [name, show] of screens()) if (/876[45]|8,76[45]/.test(await show())) seen.push(name);
    expect(seen).toEqual(expect.arrayContaining(['deliveries, waiting tab asked for', 'the delivery', 'stock on hand']));
  });
});
