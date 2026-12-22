import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '..', '..');
const read = (rel: string) => readFileSync(path.join(root, rel), 'utf8');

// Behaviour (right balance, right store, none for a staff float) is proven by
// apps/erp/tests/integration/pay-from-balances-pickers.test.ts. This file checks only what that
// cannot: that the loaders stay batched (no per-account balanceOf) and every dropdown still renders it.
describe('outflow payment-source pickers: batched balances, rendered everywhere', () => {
  it('no touched loader calls balanceOf per account', () => {
    for (const rel of [
      'apps/erp/src/app/expenses/reimbursements/lib.ts',
      'apps/erp/src/app/payroll/statutory-payments/lib.ts',
      'apps/erp/src/app/payroll/lib.ts',
      'apps/erp/src/app/expenses/recurring/lib.ts',
    ]) {
      expect(read(rel), rel).not.toContain('balanceOf(');
    }
    // remittance: cashierAccounts predates this branch; the variance picker must not look accounts up one by one.
    expect(read('apps/erp/src/app/remittance/lib.ts')).not.toContain('getById(');
  });

  it('displays peso(a.balance) in all 7 dropdowns', () => {
    for (const rel of [
      'apps/erp/src/app/expenses/reimbursements/page.tsx',
      'apps/erp/src/app/payroll/statutory-payments/new/page.tsx',
      'apps/erp/src/app/payroll/page.tsx',
      'apps/erp/src/app/payroll/separations/page.tsx',
      'apps/erp/src/app/payroll/thirteenth-month/page.tsx',
      'apps/erp/src/app/expenses/recurring/page.tsx',
      'apps/erp/src/app/remittance/page.tsx',
    ]) {
      const src = read(rel);
      expect(src, rel).toContain('peso(a.balance)');
      expect(src, rel).toMatch(/import[^;]*\bpeso\b/);
    }
  });
});
