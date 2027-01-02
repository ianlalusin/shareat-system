import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { money } from '@shareat/core/money';
import { budgetRefusal, type BudgetFacts } from '../../packages/domain/src/budgets/block';

/** T-808 S2: the sentence, the exact arithmetic, and who may switch the check off. */
const facts = (cap: string, posted: string, drafts = '0.00'): BudgetFacts => ({
  categoryName: 'Employee Food',
  periodKey: '202701',
  cap: money(cap),
  posted: money(posted),
  drafts: money(drafts),
});

describe('budgetRefusal', () => {
  it('allows under and exactly at the cap, refuses one centavo over', () => {
    expect(budgetRefusal(facts('1000.00', '900.00'), money('99.99'), 'save')).toBeNull();
    expect(budgetRefusal(facts('1000.00', '900.00'), money('100.00'), 'save')).toBeNull();
    expect(budgetRefusal(facts('1000.00', '900.00'), money('100.01'), 'save')).not.toBeNull();
    expect(budgetRefusal(facts('0.30', '0.10', '0.10'), money('0.10'), 'save'), 'exact money, not floats').toBeNull();
  });

  it('says the limit, what is recorded, what waits, and how far over', () => {
    expect(budgetRefusal(facts('5000.00', '3000.00', '1500.00'), money('800.00'), 'save')).toBe(
      'Employee Food has a limit of ₱5,000.00 for January 2027. ₱4,500.00 is recorded already, ₱1,500.00 of it waiting for approval. This expense of ₱800.00 goes ₱300.00 over. A manager can raise the limit in Budgets.',
    );
    expect(budgetRefusal(facts('5000.00', '4500.00'), money('800.00'), 'save')).toBe(
      'Employee Food has a limit of ₱5,000.00 for January 2027. ₱4,500.00 is recorded already. This expense of ₱800.00 goes ₱300.00 over. A manager can raise the limit in Budgets.',
    );
  });

  it('approving judges posted only, never the other drafts', () => {
    expect(budgetRefusal(facts('5000.00', '4000.00', '9000.00'), money('1000.00'), 'approve')).toBeNull();
    expect(budgetRefusal(facts('5000.00', '4500.00', '9000.00'), money('800.00'), 'approve')).toBe(
      'Employee Food has a limit of ₱5,000.00 for January 2027. ₱4,500.00 is recorded already. This expense of ₱800.00 goes ₱300.00 over. A manager can raise the limit in Budgets.',
    );
  });

  it('a cap of zero refuses everything', () => {
    expect(budgetRefusal(facts('0.00', '0.00'), money('0.01'), 'save')).not.toBeNull();
  });
});

const ROOT = join(__dirname, '..', '..');
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (['node_modules', '.next', 'dist', 'tests', 'browser-tests'].includes(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|mjs)$/.test(name) && !/\.test\./.test(name)) out.push(p);
  }
  return out;
}

describe('who may skip the check', () => {
  it('only the v1 replay and the recurring job pass budgetBlock: false', () => {
    const found = ['packages', 'apps', 'scripts']
      .flatMap((d) => walk(join(ROOT, d)))
      .flatMap((f) => (readFileSync(f, 'utf8').match(/budgetBlock:\s*false/g) ?? []).map(() => relative(ROOT, f).replace(/\\/g, '/')))
      .sort();
    expect(found).toEqual([
      'packages/domain/src/recurring-expenses/job.ts',
      'packages/domain/src/replay/expense.ts',
      'packages/domain/src/replay/expense.ts',
    ]);
  });
});
