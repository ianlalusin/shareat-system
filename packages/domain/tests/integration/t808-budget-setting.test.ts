import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { config } from 'dotenv';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';

/** T-808 S1 (docs/tasks/808-budget-block.md): the "Block when over" switch itself - stored, carried, audited, refused where it cannot work. */
config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error('Refusing to run: database name must contain "_test".');

import { budgetsRepo, closeDb } from '@shareat/db';
import { removeExpenseBudget, runBudgetReissue, setExpenseBudget, type SetBudgetInput } from '@shareat/domain';
import { ap475Fixture, asOrg, type Fixture } from './_fixtures/t475-ap';

const sql = postgres(url, { max: 4 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

const SENTENCE = 'Blocking works only for a cap that is for one month or renews Monthly.';
const at = (iso: string) => new Date(iso).getTime();
const cap = (f: Fixture, o: Partial<SetBudgetInput> = {}) =>
  asOrg(f.orgId, (tx) => setExpenseBudget(tx, f.manager, { storeId: f.storeId, categoryId: f.categoryId, periodKey: '202601', amount: '1000.00', ...o }));
const rows = (f: Fixture, periodKey = '202601') => asOrg(f.orgId, (tx) => budgetsRepo.listForStorePeriod(tx, f.orgId, f.storeId, periodKey));
const audit = (f: Fixture) =>
  sql<{ action: string; entity_id: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null }[]>`
    select action, entity_id, before, after from audit_log where org_id = ${f.orgId} and action like 'expense_budget.%' order by occurred_at, id`;

describe('T-808 S1 - the switch', () => {
  it('a cap written without it is warn-only; with it on it blocks', async () => {
    const f = await ap475Fixture(sql, 'b-flag');
    await cap(f);
    expect((await rows(f))[0]!.blockOver).toBe(false);
    await cap(f, { blockOver: true });
    expect((await rows(f))[0]!.blockOver).toBe(true);
    await cap(f, { blockOver: false });
    expect((await rows(f))[0]!.blockOver).toBe(false);
  });

  it('refuses blocking on a cap that renews other than Monthly, in a sentence and in the database', async () => {
    const f = await ap475Fixture(sql, 'b-int');
    for (const reissueInterval of ['daily', 'weekly', 'bi_weekly', 'quarterly', 'annually'] as const) {
      const err = await cap(f, { blockOver: true, autoReissue: true, reissueInterval }).then(() => null, (e: { userMessage?: string }) => e);
      expect(err?.userMessage, reissueInterval).toBe(SENTENCE);
    }
    await cap(f, { blockOver: true, autoReissue: true, reissueInterval: 'monthly' });
    await cap(f, { blockOver: true });
    await expect(
      sql`update expense_budgets set auto_reissue = true, reissue_interval = 'weekly' where org_id = ${f.orgId}`,
    ).rejects.toThrow(/expense_budgets_block_over_interval_check/);
  });

  it('a cap moved from weekly to monthly stops counting from the old week', async () => {
    const f = await ap475Fixture(sql, 'b-reset');
    await cap(f, { autoReissue: true, reissueInterval: 'weekly' });
    await runBudgetReissue({ orgId: f.orgId, trigger: 'manual', nowMs: at('2026-01-16T02:00:00Z') });
    expect((await rows(f))[0]!.lastResetAt).not.toBeNull();
    await cap(f, { autoReissue: true, reissueInterval: 'weekly', amount: '900.00' });
    expect((await rows(f))[0]!.lastResetAt, 'editing a weekly cap keeps its window').not.toBeNull();
    await cap(f, { autoReissue: true, reissueInterval: 'monthly' });
    expect((await rows(f))[0]!.lastResetAt).toBeNull();
  });

  it('the monthly renewal carries the switch to the next month', async () => {
    const f = await ap475Fixture(sql, 'b-renew');
    await cap(f, { blockOver: true, autoReissue: true, reissueInterval: 'monthly' });
    await runBudgetReissue({ orgId: f.orgId, trigger: 'manual', nowMs: at('2026-02-05T02:00:00Z') });
    const next = await rows(f, '202602');
    expect(next).toHaveLength(1);
    expect(next[0]!.blockOver).toBe(true);
  });

  it('setting and removing a cap each write an audit row with before and after', async () => {
    const f = await ap475Fixture(sql, 'b-audit');
    const { id } = await cap(f, { blockOver: true });
    await cap(f, { amount: '1500.00' });
    await asOrg(f.orgId, (tx) => removeExpenseBudget(tx, f.manager, { budgetId: id }));
    const log = await audit(f);
    expect(log.map((r) => r.action)).toEqual(['expense_budget.set', 'expense_budget.set', 'expense_budget.removed']);
    expect(log.every((r) => r.entity_id === id)).toBe(true);
    expect(log[0]!.before).toBeNull();
    expect(log[0]!.after).toMatchObject({ amount: '1000.00', blockOver: true, periodKey: '202601' });
    expect(log[1]!.before).toMatchObject({ amount: '1000.00', blockOver: true });
    expect(log[1]!.after).toMatchObject({ amount: '1500.00', blockOver: false });
    expect(log[2]!.before).toMatchObject({ amount: '1500.00' });
    expect(log[2]!.after).toBeNull();
  });

  it('staff may not set the switch', async () => {
    const f = await ap475Fixture(sql, 'b-staff');
    await expect(
      asOrg(f.orgId, (tx) => setExpenseBudget(tx, f.staff, { storeId: f.storeId, categoryId: f.categoryId, periodKey: '202601', amount: '10.00', blockOver: true })),
    ).rejects.toThrow(/manage_expense_budgets/);
    expect(await audit(f)).toHaveLength(0);
  });
});
