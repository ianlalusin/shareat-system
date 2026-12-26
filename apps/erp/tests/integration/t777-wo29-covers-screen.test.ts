import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

/** T-777 WO-29 / DEF-1102: the "Covers" select in Record handover, through the real page and action. */
const h = vi.hoisted(() => ({ actor: null as null | { personId: string; orgId: string } }));

vi.mock('next/navigation', async () => (await import('../helpers/flash-jar-core')).nextNavigationMock());
vi.mock('../../src/lib/session', () => ({
  requireActor: vi.fn(async () => h.actor),
  requireSession: vi.fn(async () => ({ actor: h.actor, sessionId: 'session-1', credentialKind: 'pin' as const, storeId: null, expiresAt: new Date('2099-01-01') })),
}));
vi.mock('@/components/shell/Page', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  Page: ({ actions, children }: { actions?: unknown; children?: unknown }) => [actions, children],
}));

import { seedChartOfAccounts } from '../../../../packages/db/seed/chart-of-accounts';
import { actor, captureRedirect, closeAfterAll, cookiePayload, formAround, outcomeOf, pageParamsOf, person, resetJar, sql, uid } from './t389-s3-common';

closeAfterAll();

const D1 = '2026-01-05';
const D2 = '2026-01-06';
const D3 = '2026-01-07';

async function setup(dates: string[]) {
  const code = uid('t777wo29ui');
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  await seedChartOfAccounts(sql, orgId);
  const [store] = await sql<{ id: string }[]>`insert into stores (org_id, code, name, opening_date) values (${orgId}, ${uid('s')}, 'Sample Store', '2020-01-01') returning id`;
  const storeId = store!.id;
  const [period] = await sql<{ id: string }[]>`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${orgId}, '2026-01-01', '2026-01-31', 'open') returning id`;
  const adminId = await person(orgId, 'Sample Admin', 'admin', [storeId]);
  const [till] = await sql<{ id: string }[]>`select id from money_accounts where store_id = ${storeId} and instrument = 'cash' and custodian = 'cashier' and is_foundation`;
  const [safe] = await sql<{ id: string }[]>`select id from money_accounts where store_id = ${storeId} and instrument = 'cash' and custodian = 'office' and is_foundation`;
  for (const date of dates) {
    await sql`insert into sales_days (org_id, store_id, business_date, status, total_sales, unli_sales, ala_carte_sales, created_by)
      values (${orgId}, ${storeId}, ${date}, 'verified', '0', '0', '0', ${adminId})`;
    await sql.begin(async (tx) => {
      const [e] = await tx<{ id: string }[]>`
        insert into journal_entries (org_id, entry_date, period_id, source_type, source_id, status)
        values (${orgId}, ${date}, ${period!.id}, 'sale', ${uid('src')}, 'draft') returning id`;
      const [cash] = await tx<{ id: string }[]>`select id from accounts where org_id = ${orgId} and code = '1110'`;
      const [sales] = await tx<{ id: string }[]>`select id from accounts where org_id = ${orgId} and code = '4100'`;
      await tx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit) values (${e!.id}, 1, ${cash!.id}, ${storeId}, '10000.00', '0')`;
      await tx`insert into journal_lines (entry_id, line_no, account_id, store_id, debit, credit) values (${e!.id}, 2, ${sales!.id}, ${storeId}, '0', '10000.00')`;
      await tx`update journal_entries set status = 'posted' where id = ${e!.id}`;
    });
  }
  return { orgId, storeId, admin: actor(orgId, adminId), till: till!.id, safe: safe!.id };
}
type C = Awaited<ReturnType<typeof setup>>;

async function render(c: C, params: Record<string, unknown> = {}) {
  h.actor = c.admin;
  const { default: Page } = await import('../../src/app/remittance/page');
  return renderToStaticMarkup((await Page({ searchParams: Promise.resolve({ store: c.storeId, ...params }) })) as never);
}
const handoverForm = (html: string) => formAround(html, 'name="lineAccountId"');
function covers(html: string): { value: string; label: string; selected: boolean }[] {
  const select = /<select[^>]*name="settleThrough"[^>]*>([\s\S]*?)<\/select>/.exec(html)?.[1] ?? '';
  return [...select.matchAll(/<option([^>]*)>([\s\S]*?)<\/option>/g)].map((m) => ({
    value: /value="([^"]*)"/.exec(m[1]!)?.[1] ?? '',
    label: m[2]!,
    selected: / selected=""/.test(m[1]!),
  }));
}

async function submit(c: C, amount: string, settleThrough: string) {
  h.actor = c.admin;
  resetJar();
  const { createRemittanceAction } = await import('../../src/app/remittance/actions');
  const fd = new FormData();
  for (const [k, v] of Object.entries({ storeId: c.storeId, settleThrough, lineAccountId: c.till, lineAmount_0: amount, lineOverage_0: '', lineTo_0: c.safe, remittedOn: '2026-01-10' })) fd.set(k, v);
  const signal = await captureRedirect(() => createRemittanceAction(fd));
  return { signal, flash: outcomeOf(signal).flash };
}

describe('Record handover: Covers', () => {
  it('has no select when only one verified day is owed, and posts that day', async () => {
    const c = await setup([D1]);
    const form = handoverForm(await render(c));
    expect(covers(form)).toEqual([]);
    expect(form).not.toMatch(/<select[^>]*name="settleThrough"/);
    expect(form).toContain(`<input type="hidden" name="settleThrough" value="${D1}"/>`);
  });

  it('lists the choices oldest first with running totals, above the amounts, with the last chosen', async () => {
    const c = await setup([D1, D2, D3]);
    const form = handoverForm(await render(c));
    expect(covers(form)).toEqual([
      { value: D1, label: 'Through Mon, 5 Jan (1 day, ₱10,000.00)', selected: false },
      { value: D2, label: 'Through Tue, 6 Jan (2 days, ₱20,000.00)', selected: false },
      { value: D3, label: 'Through Wed, 7 Jan (3 days, ₱30,000.00)', selected: true },
    ]);
    expect(form.indexOf('name="settleThrough"')).toBeLessThan(form.indexOf('name="lineAmount_0"'));
    expect((await render(c)).replace(/&#x27;/g, "'")).toContain('up to the day chosen under Covers when that is offered');
  });

  it('a refused form keeps the choice', async () => {
    const c = await setup([D1, D2, D3]);
    const refused = await submit(c, '10000.01', D1);
    expect(refused.flash.error).toMatch(/choose a later day/);
    expect((await cookiePayload()).t).toMatchObject({ record: c.storeId, fields: { settleThrough: D1 } });
    const form = handoverForm(await render(c, pageParamsOf(refused.signal.url)));
    expect(covers(form).filter((o) => o.selected).map((o) => o.value)).toEqual([D1]);
  });

  it('a good save through day 1 settles day 1 only', async () => {
    const c = await setup([D1, D2, D3]);
    const saved = await submit(c, '10000.00', D1);
    expect(saved.flash.error).toBeUndefined();
    expect(saved.flash.ok).toBe(`Handed over 10000.00. Settled 1 day: ${D1} 10000.00.`);
    expect(covers(handoverForm(await render(c))).map((o) => o.value)).toEqual([D2, D3]);
  });
});
