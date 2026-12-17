/**
 * T-715 (Ian, 13 Dec 2026: "add a way to archive disable or retire a customer and add how customer can be sorted, by balance, number of order,
 * recently used etc"). Source scans, the pattern the t713 guards use for page controls.
 *
 * 1. The new-order picker lists ACTIVE customers only, and the customer profile shows no "New wholesale order" for a retired one (Retired + Reactivate instead).
 * 2. The AR aging report still lists retired customers: they can still owe money.
 * 3. Retire / reactivate is wired through the one server action and gated by the same capability as editing a customer.
 * 4. The register reads its status and sort from the URL, offers the five sorts, and gets owed/orders/last order from ONE grouped query (no per-row query).
 * MUTANTS: picker filter dropped -> 1a; ar-aging filtered -> 2a; retired still gets the button -> 1c; per-row query in lib -> 4c.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const APP = join(__dirname, '..', 'src', 'app');
const read = (p: string) => readFileSync(join(APP, p), 'utf8');

describe('T-715 retire a customer', () => {
  it('1a. the trade-order customer picker lists active customers only', () => {
    const lib = read('trade/orders/lib.ts');
    expect(lib).toMatch(/customerRows\s*\.filter\(\(c\) => c\.status === 'active'\)\s*\.map\(/);
  });

  it('1b. an order for a retired customer is refused in the domain, not only hidden', () => {
    const trade = readFileSync(join(__dirname, '..', '..', '..', 'packages', 'domain', 'src', 'trade', 'index.ts'), 'utf8');
    expect(trade).toMatch(/customer\.status !== 'active'[\s\S]{0,200}refuse\(/);
  });

  it('1c. the profile hides "New wholesale order" for a retired customer and offers Reactivate', () => {
    const page = read('customers/[customerId]/page.tsx');
    expect(page).toContain("const retired = customer.status !== 'active'");
    expect(page).toMatch(/\{!retired && \(\s*<Link\s+href=\{`\/trade\/orders\?new=1&customer=\$\{customerId\}`\}/);
    expect(page).toMatch(/\{retired \? \([\s\S]{0,600}name="reactivate" value="1"[\s\S]{0,200}Reactivate/);
  });

  it('1d. dispatching an order that already exists still bills a customer retired since; nothing else passes that flag', () => {
    const root = join(__dirname, '..', '..', '..', 'packages', 'domain', 'src');
    expect(readFileSync(join(root, 'trade', 'index.ts'), 'utf8')).toMatch(/billsExistingOrder: true/);
    expect(readFileSync(join(root, 'ar', 'index.ts'), 'utf8')).toMatch(/status !== 'active' && !input\.billsExistingOrder/);
    expect(read('customers/actions.ts')).not.toContain('billsExistingOrder');
  });

  it('1e. the profile hides Retire and Reactivate for one of our own stores\' customer records', () => {
    expect(read('customers/[customerId]/page.tsx')).toContain("!== 'internal'");
  });

  it('2a. the AR aging report does not drop retired customers', () => {
    for (const f of ['reports/ar-aging/page.tsx', 'reports/ar-aging/export/route.ts']) {
      expect(read(f), f).not.toMatch(/status === 'active'|status !== 'inactive'/);
    }
  });

  it('3. one server action retires and reactivates; the gate lives in the domain', () => {
    const actions = read('customers/actions.ts');
    expect(actions).toMatch(/export async function setCustomerRetiredAction/);
    expect(actions).toMatch(/bringBack \? reactivateCustomer\(tx, actor, \{ customerId \}\) : retireCustomer\(tx, actor, \{ customerId \}\)/);
    const domain = readFileSync(join(__dirname, '..', '..', '..', 'packages', 'domain', 'src', 'customers', 'index.ts'), 'utf8');
    expect(domain).toMatch(/async function setRetired[\s\S]{0,300}authorize\(trx, actor, 'manage_chart_of_accounts'/);
  });

  it('3b. the confirm says what is still owed and how many drafts stay open; retiring is never refused for a balance', () => {
    const page = read('customers/[customerId]/page.tsx');
    expect(page).toMatch(/They still owe \$\{peso\(owedOverall\)\}/);
    expect(page).toMatch(/draft \$\{draftOrders === 1 \? 'order stays' : 'orders stay'\} open/);
    const domain = readFileSync(join(__dirname, '..', '..', '..', 'packages', 'domain', 'src', 'customers', 'index.ts'), 'utf8');
    const body = domain.slice(domain.indexOf('async function setRetired'), domain.indexOf('export async function retireCustomer'));
    expect(body).not.toMatch(/balanceOf|refuse\(/);
  });
});

describe('T-715 sort and filter the customer register', () => {
  const page = read('customers/page.tsx');
  const lib = read('customers/lib.ts');

  it('4a. status and sort come from the URL, with Active and Name as the defaults', () => {
    expect(page).toMatch(/sp\.status === 'retired' \|\| sp\.status === 'all' \? sp\.status : 'active'/);
    expect(page).toMatch(/\.includes\(sp\.sort \?\? ''\) \? \(sp\.sort as CustomerSort\) : 'name'/);
  });

  it('4b. the five sorts are offered, in words', () => {
    for (const label of ['Name (A to Z)', 'Owed, highest first', 'Orders, most first', 'Last order, most recent first', 'Newest added']) {
      expect(lib).toContain(label);
    }
    for (const col of ['>Name<', '>Type<', '>Price list<', '>Owed<', '>Orders<', '>Last order<']) expect(page).toContain(col);
  });

  it('4c. owed, orders and last order come from ONE grouped query, not one per customer (T-737: in the repo, for the page shown)', () => {
    const body = lib.slice(lib.indexOf('export async function listRegister'), lib.indexOf('export async function draftOrdersFor'));
    expect(body).toContain('customersRepo.listRegisterPage(tx, orgId, storeIds, filter)');
    expect(body).not.toMatch(/balanceOf\(|map\(async/);
    const repo = readFileSync(join(__dirname, '..', '..', '..', 'packages', 'db', 'src', 'repo', 'customers.ts'), 'utf8');
    const page = repo.slice(repo.indexOf('export async function listRegisterPage'));
    expect(page).toContain('${statsJoins(orgId, storeIds)}');
    expect(page).not.toMatch(/balanceOf\(|map\(async/);
  });
});
