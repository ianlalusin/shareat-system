import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { CAPABILITY_MATRIX, SUPER_ADMIN_ONLY_CAPABILITIES } from '../../packages/auth/src/capabilities';
import { ROUTE_CAPABILITY, capabilitiesForRoute } from '../../apps/erp/src/lib/route-capability';
import { parseStaffLines } from '../../apps/erp/src/app/partners/setup/staff-lines';

/**
 * T-693 / T-694 (BUILDER) - the static facts: who holds the new capability, which screen asks for what, the staff box, the migration's journal slot, and that no screen reads
 * on render. Mutants: a route mapped to a weaker capability; the manager cell flipped; the staff parser accepting a line with no position; the journal `when` moved; a licensee page that
 * calls a read from its render.
 */
const root = path.resolve(__dirname, '../..');
const read = (p: string): string => (existsSync(path.join(root, p)) ? readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n') : '');

describe('manage_licensee_agreements - cell by cell', () => {
  it('super admin and admin yes, manager and staff no; org scope', () => {
    expect(CAPABILITY_MATRIX.manage_licensee_agreements).toEqual({ super_admin: true, admin: true, manager: false, staff: false });
  });
  it('is not a super-admin-only capability, so a new company\'s first admin is not handed it as a grant (and Ian, role admin, holds it with no backfill)', () => {
    expect(SUPER_ADMIN_ONLY_CAPABILITIES).not.toContain('manage_licensee_agreements');
  });
  it('has a row in the capability matrix document that names its denial test', () => {
    const doc = read('docs/decisions/CAPABILITY-MATRIX.md');
    const row = doc.split('\n').find((l) => l.startsWith('| `manage_licensee_agreements`'));
    expect(row).toBeDefined();
    expect(row).toMatch(/\| org \| ✅ \| ✅ \| ✗ \| ✗ \|/);
    expect(row).toMatch(/t693-licensee\.test\.ts/);
  });
});

describe('the three screens are gated', () => {
  it('/licensees needs manage_licensee_agreements; /licensees/sales reuses view_franchise_sales; /partners/setup needs a capability only a super admin holds', () => {
    expect(ROUTE_CAPABILITY['/licensees']).toBe('manage_licensee_agreements');
    expect(ROUTE_CAPABILITY['/licensees/sales']).toBe('view_franchise_sales');
    const setup = capabilitiesForRoute('/partners/setup');
    expect(setup.length).toBe(1);
    for (const c of setup) {
      expect(CAPABILITY_MATRIX[c].super_admin).toBe(true);
      expect(CAPABILITY_MATRIX[c].admin, `${c} must be super-admin only`).toBe(false);
    }
  });
  it('each page asks requirePageAccess with its own literal route, and none reads from a render what a press must read', () => {
    for (const [file, route] of [
      ['apps/erp/src/app/licensees/page.tsx', '/licensees'],
      ['apps/erp/src/app/licensees/sales/page.tsx', '/licensees/sales'],
      ['apps/erp/src/app/partners/setup/page.tsx', '/partners/setup'],
    ] as const) {
      const src = read(file);
      expect(src, file).toContain(`requirePageAccess('${route}')`);
    }
    // The sales look is a press, never a render: the page does not call the reader.
    expect(read('apps/erp/src/app/licensees/sales/page.tsx')).not.toMatch(/viewLicenseeSales/);
    expect(read('apps/erp/src/app/licensees/sales/actions.ts')).toMatch(/viewLicenseeSales/);
    // The setup page only renders the form; the domain function runs from the action.
    expect(read('apps/erp/src/app/partners/setup/page.tsx')).not.toMatch(/setUpPartnerCompany/);
  });
});

describe('the setup screen\'s staff box', () => {
  it('reads Last, First, Position per line and names the line that is wrong', () => {
    const ok = parseStaffLines('Santos, Maria, Cashier\n\n  Reyes , Jo , kitchen staff  ');
    expect(ok.problem).toBeNull();
    expect(ok.staff).toEqual([
      { last: 'Santos', first: 'Maria', middle: null, position: 'Cashier' },
      { last: 'Reyes', first: 'Jo', middle: null, position: 'Kitchen Staff' },
    ]);
    expect(parseStaffLines('Santos, Maria').problem).toMatch(/Staff line 1 should read: Last name, First name, Position/);
    expect(parseStaffLines('Santos, Maria, Cashier\nReyes, Jo, Boss').problem).toMatch(/Staff line 2/);
    expect(parseStaffLines('').staff).toEqual([]);
  });
});

describe('migration 0316', () => {
  it('sits at journal idx 316 with when = 0315 + 1 day, and the migration is hand-authored (header names ADR-012)', () => {
    const journal = JSON.parse(read('packages/db/migrations/meta/_journal.json')) as { entries: { idx: number; when: number; tag: string }[] };
    const e315prev = journal.entries.find((e) => e.tag.startsWith('0315_'))!;
    const e315 = journal.entries.find((e) => e.tag === '0316_t693_licence_agreements');
    expect(e315).toBeDefined();
    expect(e315!.idx).toBe(316);
    expect(e315!.when).toBe(e315prev.when + 86_400_000);
    expect(read('packages/db/migrations/0316_t693_licence_agreements.sql')).toMatch(/Hand-authored per ADR-012/);
  });
  it('gives the application role no INSERT on the agreement table and no DELETE on any of the three', () => {
    const sql = read('packages/db/migrations/0316_t693_licence_agreements.sql');
    expect(sql).toMatch(/REVOKE ALL ON "licence_agreements", "licence_rates", "licence_fee_invoices" FROM "shareat_app"/);
    expect(sql).not.toMatch(/GRANT[^;]*INSERT[^;]*"licence_agreements"/);
    expect(sql).not.toMatch(/GRANT[^;]*DELETE/);
  });
});
