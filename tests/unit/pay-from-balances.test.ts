import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '..', '..');
const read = (rel: string) => readFileSync(path.join(root, rel), 'utf8');

describe('outflow payment-source pickers show live account balances', () => {
  it('loads balanceOf in reimbursements, statutory payments, and payroll cashAccountsFor', () => {
    for (const rel of [
      'apps/erp/src/app/expenses/reimbursements/lib.ts',
      'apps/erp/src/app/payroll/statutory-payments/lib.ts',
      'apps/erp/src/app/payroll/lib.ts',
    ]) {
      expect(read(rel), rel).toContain('moneyAccountsRepo.balanceOf(tx,');
    }
  });

  it('displays peso(a.balance) in all 5 outflow payment-source dropdowns', () => {
    for (const rel of [
      'apps/erp/src/app/expenses/reimbursements/page.tsx',
      'apps/erp/src/app/payroll/statutory-payments/new/page.tsx',
      'apps/erp/src/app/payroll/page.tsx',
      'apps/erp/src/app/payroll/separations/page.tsx',
      'apps/erp/src/app/payroll/thirteenth-month/page.tsx',
    ]) {
      const src = read(rel);
      expect(src, rel).toContain('peso(a.balance)');
      expect(src, rel).toMatch(/import[^;]*\bpeso\b/);
    }
  });
});
