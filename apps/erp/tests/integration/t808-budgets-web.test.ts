import { renderToStaticMarkup } from 'react-dom/server';
import { vi, describe, expect, it } from 'vitest';

/** T-808 S3: /budgets offers "Block when over", says which caps block, and the action saves it. */
const h = vi.hoisted(() => ({ actor: null as null | { personId: string; orgId: string } }));

vi.mock('next/navigation', async () => (await import('../helpers/flash-jar-core')).nextNavigationMock());
vi.mock('../../src/lib/session', () => ({
  requireActor: vi.fn(async () => h.actor),
  requireSession: vi.fn(async () => ({ actor: h.actor, sessionId: 'session-1', credentialKind: 'pin' as const, storeId: null, expiresAt: new Date('2099-01-01') })),
}));
vi.mock('@/components/shell/Page', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), Page: ({ children }: { children: unknown }) => children }));

import { setExpenseBudget } from '@shareat/domain';
import { seedChartOfAccounts } from '../../../../packages/db/seed/chart-of-accounts';
import { testItemCode } from '../../../../packages/domain/tests/integration/_fixtures/item-code';
import { actor, asOrg, captureRedirect, closeAfterAll, outcomeOf, pageParamsOf, person, sql, uid } from './t389-s3-common';

closeAfterAll();

async function setup() {
  const code = uid('t808w');
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  await seedChartOfAccounts(sql, orgId);
  const [store] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid('s')}, 'Store') returning id`;
  const storeId = store!.id;
  const admin = actor(orgId, await person(orgId, 'Admin', 'admin', [storeId]));
  const cat = async (name: string) =>
    (await sql<{ id: string }[]>`insert into expense_categories (org_id, "group", category, account_code) values (${orgId}, 'OPEX', ${name}, '6200') returning id`)[0]!.id;
  const blocking = await cat('Blocking cat');
  const warning = await cat('Warning cat');
  const { currentPeriodKey } = await import('../../src/app/budgets/lib');
  const periodKey = currentPeriodKey();
  await asOrg(orgId, (tx) => setExpenseBudget(tx, admin, { storeId, categoryId: blocking, periodKey, amount: '100.00', blockOver: true }));
  await asOrg(orgId, (tx) => setExpenseBudget(tx, admin, { storeId, categoryId: warning, periodKey, amount: '100.00' }));
  await cat('Uncapped cat');
  h.actor = admin;
  return { orgId, storeId, periodKey, blocking, warning };
}

async function render(c: Awaited<ReturnType<typeof setup>>) {
  const { default: Page } = await import('../../src/app/budgets/page');
  return renderToStaticMarkup((await Page({ searchParams: Promise.resolve({ store: c.storeId, period: c.periodKey }) })) as never);
}

describe('T-808 /budgets', () => {
  it('shows which caps block, offers the switch (on for a new cap) and drops the never-blocks words', async () => {
    const c = await setup();
    const html = await render(c);
    expect(html).toContain('Blocks');
    expect(html).toContain('Warns only');
    expect(html).toContain('Block when over');
    expect(html).toContain('Refuses an expense that goes over this cap. Off: it only warns. Works for one month or Monthly.');
    expect(html).not.toMatch(/never\s+blocks/);
    const switches = [...html.matchAll(/<input[^>]*name="blockOver"[^>]*>/g)].map((m) => m[0].includes('checked'));
    // The two existing caps keep their own state (on, off); the one uncapped category's new-cap form starts on.
    expect(switches.filter(Boolean)).toHaveLength(2);
    expect(switches).toHaveLength(3);
  });

  it('a refused new expense keeps everything typed', async () => {
    const c = await setup();
    const [sup] = await sql<{ id: string }[]>`insert into suppliers (org_id, name, created_by, credit_terms_days) values (${c.orgId}, ${uid('sup')}, ${h.actor!.personId}, 30) returning id`;
    const today = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
    const [inv] = await sql<{ id: string }[]>`
      insert into supplier_invoices (org_id, store_id, supplier_id, invoice_date, total_amount, status, created_by)
      values (${c.orgId}, ${c.storeId}, ${sup!.id}, ${today}, '900.00', 'pending', ${h.actor!.personId}) returning id`;
    const [item] = await sql<{ id: string }[]>`
      insert into items (org_id, code, name, kind, base_unit, created_by, expense_category_id)
      values (${c.orgId}, ${testItemCode()}, ${uid('item')}, 'raw_material', 'kg', ${h.actor!.personId}, ${c.blocking}) returning id`;
    await sql`insert into supplier_invoice_lines (supplier_invoice_id, line_no, item_id, quantity, purchase_unit, conversion_factor, unit_price, line_total)
      values (${inv!.id}, 1, ${item!.id}, '1', 'pcs', '1', '900.00', '900.00')`;
    const typed = {
      supplierInvoiceId: inv!.id, partKey: c.blocking, pickedCategoryId: '', particulars: 'Chicken', lineCount: '1',
      lineMethod_0: 'credit', lineAmount_0: '900.00', lineAccount_0: '', lineRequest_0: '',
    };
    const fd = new FormData();
    for (const [k, v] of Object.entries({ ...typed, storeId: c.storeId, supplierId: sup!.id, categoryId: c.blocking })) fd.set(k, v);
    const { createExpenseAction } = await import('../../src/app/expenses/actions');
    const signal = await captureRedirect(() => createExpenseAction(fd));
    expect(outcomeOf(signal).flash.error).toMatch(/has a limit of ₱100\.00/);
    const { default: NewPage } = await import('../../src/app/expenses/new/page');
    const html = renderToStaticMarkup((await NewPage({ searchParams: Promise.resolve(pageParamsOf(signal.url)) })) as never);
    expect(html).toContain('value="Chicken"');
    expect(html).toMatch(new RegExp(`<option value="${inv!.id}"[^>]*selected`));
  });

  it('the action saves the switch, and refuses it with a weekly renewal', async () => {
    const c = await setup();
    const { setBudgetAction } = await import('../../src/app/budgets/actions');
    const post = async (extra: Record<string, string>) => {
      const fd = new FormData();
      for (const [k, v] of Object.entries({ storeId: c.storeId, periodKey: c.periodKey, categoryId: c.warning, amount: '50.00', ...extra })) fd.set(k, v);
      return outcomeOf(await captureRedirect(() => setBudgetAction(fd)));
    };
    const blocks = async () => (await sql<{ block_over: boolean }[]>`select block_over from expense_budgets where category_id = ${c.warning}`)[0]!.block_over;
    await post({ blockOver: 'on' });
    expect(await blocks()).toBe(true);
    await post({});
    expect(await blocks()).toBe(false);
    const refused = await post({ blockOver: 'on', autoReissue: 'on', reissueInterval: 'weekly' });
    expect(refused.flash.error).toBe('Blocking works only for a cap that is for one month or renews Monthly.');
  });
});
