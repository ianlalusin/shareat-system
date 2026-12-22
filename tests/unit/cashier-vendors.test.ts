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
import { ROUTE_CAPABILITY, navHrefAllowed } from '../../apps/erp/src/lib/route-capability';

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
    expect(ROUTE_CAPABILITY['/ap']).not.toContain('create_supplier');
    expect(ROUTE_CAPABILITY['/ap/suppliers/new']).toContain('create_supplier');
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

  it('registers daily review kinds and routes for added customers & suppliers', () => {
    expect(dailyReviewRepo.DAILY_KINDS).toContain('daily_new_customer');
    expect(dailyReviewRepo.DAILY_KINDS).toContain('daily_new_supplier');
    expect(dailyReviewRepo.DAILY_RECORD_ROUTES).toContain('/ap/suppliers');
    expect(dailyReviewRepo.addedVendorKey('customer', 'abc')).toBe('daily_new_customer:abc');
    expect(dailyReviewRepo.addedVendorKey('supplier', 'xyz')).toBe('daily_new_supplier:xyz');

  });

  it('a holder of only the new words reaches the Add supplier page and nothing else under /ap (Ian, 22 Dec: add-only)', () => {
    const only = new Set<string>(['create_supplier', 'create_customer']);
    expect(navHrefAllowed('/ap/suppliers/new', only)).toBe(true);
    for (const href of ['/ap', '/ap/suppliers', '/ap/suppliers/019a0000-0000-7000-8000-000000000001', '/ap/invoices/019a0000-0000-7000-8000-000000000001']) {
      expect(navHrefAllowed(href, only), href).toBe(false);
    }
  });

  it('the real Cashier defaults: Add supplier yes; the supplier list and supplier pages no (record_supplier_invoice still opens /ap for logging bills)', () => {
    const cashier = new Set<string>(CANONICAL_POSITION_DEFAULTS.Cashier);
    expect(navHrefAllowed('/ap/suppliers/new', cashier)).toBe(true);
    expect(navHrefAllowed('/ap/suppliers', cashier)).toBe(false);
    expect(navHrefAllowed('/ap/suppliers/019a0000-0000-7000-8000-000000000001', cashier)).toBe(false);
    expect(navHrefAllowed('/ap', cashier)).toBe(true);
    // a manager (approve_supplier) keeps the list
    expect(navHrefAllowed('/ap/suppliers', new Set(['approve_supplier']))).toBe(true);
  });

  it('registers migration 0356 in the journal (its backfill is proved in t0356-cashier-vendors-backfill.test.ts)', () => {
    const journal = JSON.parse(readFileSync(path.join(root, 'packages/db/migrations/meta/_journal.json'), 'utf8')) as {
      entries: Array<{ idx: number; tag: string }>;
    };
    expect(journal.entries.some((e) => e.idx === 356 && e.tag === '0356_cashier_add_customer_supplier')).toBe(true);
  });
});
