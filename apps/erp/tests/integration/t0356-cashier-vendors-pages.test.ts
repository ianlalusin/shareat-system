import { afterAll, describe, it, vi } from 'vitest';

import { M, expectAbsent, expectNotAvailable, expectPresent, render, sql, world, type World } from './t435-fixture';

/** Ian, 22 Dec 2026: the add-only and added-vendor pages need a store; a person with none gets the one sentence. */
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('next/navigation', async () => (await import('../helpers/flash-jar-core')).nextNavigationMock());
vi.mock('../../src/lib/session', async () => (await import('./t435-fixture')).sessionMock());
vi.mock('@/components/shell/Page', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  Page: ({ children, actions }: { children: unknown; actions?: unknown }) => [actions, children],
}));

afterAll(async () => {
  const { closeDb } = await import('@shareat/db');
  await closeDb();
  await sql.end({ timeout: 5 });
});

const customers = () => import('../../src/app/customers/page');
const addSupplier = () => import('../../src/app/ap/suppliers/new/page');
const addedVendors = () => import('../../src/app/daily-review/vendors/page');

const grantAdd = async (w: World, personId: string) => {
  for (const cap of ['create_customer', 'create_supplier']) {
    await sql`insert into person_grants (person_id, grant_name, granted_by, grant_source) values (${personId}, ${cap}, ${w.A.personId}, 'grant')`;
  }
};

describe('cashier vendors pages', () => {
  it('a cashier with one store gets the add form and never the register', async () => {
    const w = await world();
    await grantAdd(w, w.C.personId);
    const html = await render(customers, w.C);
    expectPresent(html, 'C /customers', 'Add customer', 'You can add a customer here.');
    expectAbsent(html, 'C /customers', M.xName, M.yName, M.zName, M.xPhone, M.owesAll);
    expectPresent(await render(addSupplier, w.C), 'C add supplier', 'Supplier details');
  });

  it('a person with no store is refused on each page', async () => {
    const w = await world();
    for (const [what, page] of [['/customers', customers], ['/ap/suppliers/new', addSupplier], ['/daily-review/vendors', addedVendors]] as const) {
      const html = await render(page, w.G);
      expectNotAvailable(html, `G ${what}`);
      expectAbsent(html, `G ${what}`, 'Add customer', 'Supplier details', 'Added customers and suppliers', M.xName);
    }
  });

  it('staff holding the add words but no store is refused too', async () => {
    const w = await world();
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${w.orgId}, 'No store') returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${w.orgId}, 'staff')`;
    await grantAdd(w, p!.id);
    for (const [what, page] of [['/customers', customers], ['/ap/suppliers/new', addSupplier]] as const) {
      expectNotAvailable(await render(page, { orgId: w.orgId, personId: p!.id }), `scopeless ${what}`);
    }
  });

  it('an admin with a store still opens the added-vendor list', async () => {
    const w = await world();
    expectPresent(await render(addedVendors, w.A), 'A vendors', 'Added customers and suppliers');
  });
});
