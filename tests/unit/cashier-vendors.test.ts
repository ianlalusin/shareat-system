import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CAPABILITIES,
  CAPABILITY_AREA,
  CAPABILITY_LABEL,
  CAPABILITY_MATRIX,
  CAPABILITY_SCOPE,
} from '@shareat/auth';
import { CANONICAL_POSITION_DEFAULTS, OFFERABLE_TO_POSITIONS } from '../../packages/domain/src/people/position-defaults';
import { dailyReviewRepo } from '@shareat/db';
import { ACTION_CAPABILITY } from '../../apps/erp/src/lib/action-capability';
import { ROUTE_CAPABILITY } from '../../apps/erp/src/lib/route-capability';

const root = path.resolve(__dirname, '..', '..');

describe('cashier add customer & supplier capabilities', () => {
  it('declares create_customer and create_supplier as org-scoped manager+ capabilities, toggleable for staff positions', () => {
    for (const cap of ['create_customer', 'create_supplier'] as const) {
      expect(CAPABILITIES).toContain(cap);
      expect(CAPABILITY_SCOPE[cap]).toBe('org');
      expect(CAPABILITY_MATRIX[cap]).toEqual({
        super_admin: true,
        admin: true,
        manager: true,
        staff: false,
      });
      expect(OFFERABLE_TO_POSITIONS).toContain(cap);
      expect(CANONICAL_POSITION_DEFAULTS.Cashier).toContain(cap);
      expect(CAPABILITY_LABEL[cap]).not.toMatch(/_/);
    }
    expect(CAPABILITY_AREA.create_customer).toBe('customers');
    expect(CAPABILITY_AREA.create_supplier).toBe('suppliers');
  });

  it('wires route and action gates while keeping editSupplierAction manager+ only', () => {
    expect(ROUTE_CAPABILITY['/customers']).toEqual(['record_ar_collection', 'create_customer']);
    expect(ROUTE_CAPABILITY['/ap']).toContain('create_supplier');
    expect(ROUTE_CAPABILITY['/daily-review/vendors']).toBe('approve_supplier');

    expect(ACTION_CAPABILITY['customers/actions.ts:createCustomerAction']).toEqual([
      'create_customer',
      'manage_chart_of_accounts',
    ]);
    expect(ACTION_CAPABILITY['ap/actions.ts:createSupplierAction']).toEqual([
      'create_supplier',
      'approve_supplier',
    ]);
    // Non-negotiable: editing an existing supplier (bank details / TIN / terms) stays approve_supplier only
    expect(ACTION_CAPABILITY['ap/actions.ts:editSupplierAction']).toBe('approve_supplier');
    expect(ACTION_CAPABILITY['daily-review/vendors/actions.ts:reviewAddedVendorAction']).toBe('approve_supplier');
  });

  it('registers daily review kinds, routes, and labels for added customers & suppliers', () => {
    expect(dailyReviewRepo.DAILY_KINDS).toContain('daily_new_customer');
    expect(dailyReviewRepo.DAILY_KINDS).toContain('daily_new_supplier');
    expect(dailyReviewRepo.DAILY_RECORD_ROUTES).toContain('/ap/suppliers');
    expect(dailyReviewRepo.addedVendorKey('customer', 'abc')).toBe('daily_new_customer:abc');
    expect(dailyReviewRepo.addedVendorKey('supplier', 'xyz')).toBe('daily_new_supplier:xyz');

    const dailyPage = readFileSync(path.join(root, 'apps/erp/src/app/daily-review/page.tsx'), 'utf8');
    expect(dailyPage).toContain("daily_new_customer: 'New customer added'");
    expect(dailyPage).toContain("daily_new_supplier: 'New supplier added'");
  });

  it('keeps external-only customer rule and editSupplier manager-only gate in domain source', () => {
    const custSrc = readFileSync(path.join(root, 'packages/domain/src/customers/index.ts'), 'utf8');
    expect(custSrc).toContain("if (!mayManageChart) await authorize(trx, actor, 'create_customer', {});");
    expect(custSrc).toContain("if ((storeLink || orgLink) && !mayManageChart) await authorize(trx, actor, 'manage_chart_of_accounts', {});");

    const apSrc = readFileSync(path.join(root, 'packages/domain/src/ap/index.ts'), 'utf8');
    expect(apSrc).toContain("if (!(await can(trx, actor, 'approve_supplier', {}))) await authorize(trx, actor, 'create_supplier', {});");
    expect(apSrc).toMatch(/export async function editSupplier[\s\S]*?await authorize\(trx, actor, 'approve_supplier', \{\}\);/);
  });

  it('includes migration 0356 in the journal with B0356 Cashier backfill', () => {
    const journal = JSON.parse(readFileSync(path.join(root, 'packages/db/migrations/meta/_journal.json'), 'utf8')) as {
      entries: Array<{ idx: number; tag: string }>;
    };
    expect(journal.entries.some((e) => e.idx === 356 && e.tag === '0356_cashier_add_customer_supplier')).toBe(true);
    const sql = readFileSync(path.join(root, 'packages/db/migrations/0356_cashier_add_customer_supplier.sql'), 'utf8');
    expect(sql).toContain('B0356:begin');
    expect(sql).toContain("('Cashier', 'create_customer'), ('Cashier', 'create_supplier')");
    expect(sql).toContain("'create_supplier', 'create_customer'");
  });
});
