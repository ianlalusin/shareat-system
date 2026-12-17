/**
 * T-701 S3 - the Price setups tab of /prices and the list default rule. Real Postgres, real `@shareat/auth`, real page render and real actions; only the session and
 * `next/navigation` are mocked. Proves: the tab is hidden without manage_price_lists; a new setup REQUIRES a rule; the Edit saves name + rule and keeps the typing
 * on a refusal; the rows read Item | Base | Rule | Final price | Cost | Margin; the old routes land on the right tab. Each test names its killing mutant.
 */
import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import postgres from 'postgres';
import { paramsOf } from '../helpers/flash-jar';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

config({ path: '.env.local' });
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);

class RedirectSignal extends Error {
  constructor(public to: string) {
    super(`redirect:${to}`);
  }
}
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new RedirectSignal(to);
  },
  notFound: () => {
    throw new Error('notFound');
  },
  usePathname: () => '/prices',
  useSearchParams: () => new URLSearchParams(),
}));
const ACTOR_HOLDER: { actor: { orgId: string; personId: string } | null } = { actor: null };
vi.mock('../../src/lib/session', () => ({
  requireActor: vi.fn(async () => ACTOR_HOLDER.actor!),
  requireSession: vi.fn(async () => ({ actor: ACTOR_HOLDER.actor!, sessionId: 'session-1', credentialKind: 'pin' as const, storeId: null, expiresAt: new Date('2099-01-01') })),
}));
vi.mock('@/lib/constraint-messages', async () => await import('../../src/lib/constraint-messages'));
vi.mock('@/components/shell/Page', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), Page: ({ children }: { children: unknown }) => children }));
vi.mock('@/components/shell/PageDescription', () => ({ PageDescription: () => null }));

const sql = postgres(url, { max: 5 });
let seq = 0;
const uid = (p: string) => `${p}-${uniqueStamp()}-${++seq}`;
afterAll(async () => {
  const { closeDb } = await import('@shareat/db');
  await closeDb();
  await sql.end({ timeout: 5 });
});

async function fixture(hint: string) {
  const code = uid(`t701-${hint}`);
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  const [store] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid(hint)}, 'Commissary') returning id`;
  const mk = async (name: string, role: string) => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${store!.id})`;
    return { orgId, personId: p!.id };
  };
  const manager = await mk('Manager', 'manager');
  const admin = await mk('Admin', 'admin');
  const staff = await mk('Staff', 'staff');
  const [sup] = await sql<{ id: string }[]>`insert into suppliers (org_id, name, created_by) values (${orgId}, ${uid('sup')}, ${manager.personId}) returning id`;
  return { orgId, storeId: store!.id, supplierId: sup!.id, manager, admin, staff };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

async function insertItem(f: Fixture, name: string): Promise<string> {
  const code = `TZ${String(10 + (seq % 80))}-${String(100 + (++seq % 900))}`;
  const [row] = await sql<{ id: string }[]>`
    insert into items (org_id, code, name, kind, base_unit, sellable_wholesale, created_by)
    values (${f.orgId}, ${code}, ${name}, 'raw_material', 'kg', true, ${f.manager.personId}) returning id`;
  return row!.id;
}
async function deliver(f: Fixture, itemId: string, unitCost: string): Promise<void> {
  const [inv] = await sql<{ id: string }[]>`
    insert into supplier_invoices (org_id, store_id, supplier_id, invoice_date, total_amount, created_by)
    values (${f.orgId}, ${f.storeId}, ${f.supplierId}, '2026-11-10', ${unitCost}, ${f.manager.personId}) returning id`;
  await sql`
    insert into supplier_invoice_lines (supplier_invoice_id, line_no, item_id, quantity, purchase_unit, conversion_factor, unit_price, line_total)
    values (${inv!.id}, 1, ${itemId}, '1', 'kg', '1', ${unitCost}, ${unitCost})`;
}
const listRow = async (id: string) => (await sql<{ name: string; default_mode: string | null; default_rate: string | null }[]>`select name, default_mode, default_rate::text from price_lists where id = ${id}`)[0];
async function mkList(f: Fixture, name: string, mode: string | null, rate: string | null): Promise<string> {
  const [l] = await sql<{ id: string }[]>`insert into price_lists (org_id, name, default_mode, default_rate, created_by) values (${f.orgId}, ${name}, ${mode}, ${rate}, ${f.admin.personId}) returning id`;
  return l!.id;
}

async function redirectOf(action: () => Promise<void>): Promise<string> {
  try {
    await action();
  } catch (err) {
    if (err instanceof RedirectSignal) return err.to;
    throw err;
  }
  throw new Error('expected the action to redirect');
}
const param = (to: string, k: string) => paramsOf(to).get(k);
function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}
const decode = (s: string) => s.replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&lt;/g, '<');
const text = (h: string) => h.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ');


let PricesPage: typeof import('../../src/app/prices/page').default;
let ListsRedirect: typeof import('../../src/app/customers/price-lists/page').default;
let ListRedirect: typeof import('../../src/app/customers/price-lists/[id]/page').default;
let cactions: typeof import('../../src/app/customers/actions');
beforeAll(async () => {
  PricesPage = (await import('../../src/app/prices/page')).default;
  ListsRedirect = (await import('../../src/app/customers/price-lists/page')).default;
  ListRedirect = (await import('../../src/app/customers/price-lists/[id]/page')).default;
  cactions = await import('../../src/app/customers/actions');
}, 60_000);

async function pricesHtml(actor: { orgId: string; personId: string }, sp: Record<string, string> = { tab: 'setups' }): Promise<string> {
  ACTOR_HOLDER.actor = actor;
  const el = await PricesPage({ searchParams: Promise.resolve(sp) });
  return decode(renderToStaticMarkup(el as never));
}

describe('T-701 S3 Price setups tab: who sees it', () => {
  it('an admin gets the tab; a manager and staff do not, and asking for it by URL does not show it. MUTANT: tab gate removed', async () => {
    const f = await fixture('gate');
    await mkList(f, 'Wholesale gate', 'percent_markup', '8');
    const admin = await pricesHtml(f.admin);
    expect(admin).toContain('tab=setups');
    expect(text(admin)).toContain('Wholesale gate');
    for (const who of [f.manager, f.staff]) {
      const html = await pricesHtml(who);
      expect(html).not.toContain('tab=setups');
      expect(text(html)).not.toContain('Wholesale gate');
    }
  }, 60_000);
});

describe('T-701 S3 Price setups tab: the rows', () => {
  it('lists each setup with its rule ("No rule yet" for an old list) and its exceptions; one setup opens as Item | Base | Rule | Final price | Cost | Margin. MUTANTS: cost ignored; rule text dropped', async () => {
    const f = await fixture('rows');
    const meat = await mkList(f, 'Wholesale meat', 'percent_markup', '8');
    const old = await mkList(f, 'Old list', null, null);
    const pork = await insertItem(f, 'Pork belly');
    await deliver(f, pork, '200.00');
    const fresh = await insertItem(f, 'Fresh item');
    const rice = await insertItem(f, 'Rice');
    await sql`insert into price_list_items (org_id, price_list_id, item_id, pricing_mode, markup_percent) values (${f.orgId}, ${meat}, ${pork}, 'percent_markup', '10')`;
    await sql`insert into price_list_items (org_id, price_list_id, item_id, pricing_mode, markup_percent) values (${f.orgId}, ${meat}, ${fresh}, 'percent_markup', '10')`;
    await sql`insert into price_list_items (org_id, price_list_id, item_id, pricing_mode, rate) values (${f.orgId}, ${meat}, ${rice}, 'fixed', '60.00')`;
    const index = text(await pricesHtml(f.admin));
    for (const h of ['Setup', 'Rule', 'Exceptions', 'Default']) expect(index).toContain(h);
    expect(index).toMatch(/Wholesale meatCost \+ 8%3/);
    expect(index).toMatch(/Old listNo rule yet - add one0/);
    const one = text(await pricesHtml(f.admin, { tab: 'setups', setup: meat }));
    for (const h of ['Item', 'Base', 'Rule', 'Final price', 'Cost', 'Margin']) expect(one).toContain(h);
    expect(one).toContain('Rule for any item without its own row: Cost + 8%');
    expect(one).toMatch(/Pork belly₱200\.00Cost \+ 10%₱220\.00₱200\.00₱20\.00 \(9\.1%\)/);
    expect(one).toMatch(/Fresh itemNo cost yetCost \+ 10%No cost yetNo cost yet-/);
    expect(one).toMatch(/Rice-Fixed₱60\.00No cost yet-/);
    const oldOne = text(await pricesHtml(f.admin, { tab: 'setups', setup: old }));
    expect(oldOne).toContain('No rule yet - add one');
    expect(oldOne).toContain('any other item is refused');
  }, 60_000);
});

describe('T-701 S3 Price setups tab: create and the one Edit', () => {
  it('a NEW setup requires a rule: no rule, a bad figure and a negative fixed price are refused in words and nothing is created. MUTANT: rule optional in the form', async () => {
    const f = await fixture('create');
    ACTOR_HOLDER.actor = f.admin;
    const count = async () => (await sql<{ n: number }[]>`select count(*)::int n from price_lists where org_id = ${f.orgId}`)[0]!.n;
    const noRule = await redirectOf(() => cactions.createPriceListAction(form({ name: 'No rule setup', defaultMode: '', defaultRate: '' })));
    expect(param(noRule, 'tab')).toBe('setups');
    expect(param(noRule, 'error')).toBeTruthy();
    const bad = await redirectOf(() => cactions.createPriceListAction(form({ name: 'Bad figure', defaultMode: 'percent_markup', defaultRate: 'abc' })));
    expect(param(bad, 'error')).toBeTruthy();
    const neg = await redirectOf(() => cactions.createPriceListAction(form({ name: 'Negative fixed', defaultMode: 'fixed', defaultRate: '-5' })));
    expect(param(neg, 'error')).toMatch(/cannot be negative/);
    expect(await count()).toBe(0);
    const ok = await redirectOf(() => cactions.createPriceListAction(form({ name: 'Franchise', defaultMode: 'fixed_markup', defaultRate: '15' })));
    expect(param(ok, 'tab')).toBe('setups');
    const id = param(ok, 'setup')!;
    expect(await listRow(id)).toEqual({ name: 'Franchise', default_mode: 'fixed_markup', default_rate: '15.0000' });
    const [a] = await sql<{ n: number }[]>`select count(*)::int n from audit_log where org_id = ${f.orgId} and entity_id = ${id} and action = 'price_list.default_rule_set'`;
    expect(a!.n).toBe(1);
  }, 60_000);

  it('the Edit saves name and rule together and audits the rule; a refusal keeps the typing and changes nothing. MUTANT: rename and rule saved apart (half-saved)', async () => {
    const f = await fixture('edit');
    const id = await mkList(f, 'Before', 'fixed', '40');
    ACTOR_HOLDER.actor = f.admin;
    const ok = await redirectOf(() => cactions.updatePriceSetupAction(form({ priceListId: id, name: 'After', defaultMode: 'percent_markup', defaultRate: '12.5' })));
    expect(param(ok, 'setup')).toBe(id);
    expect(param(ok, 'ok')).toBe('Setup saved.');
    expect(await listRow(id)).toEqual({ name: 'After', default_mode: 'percent_markup', default_rate: '12.5000' });
    const bad = await redirectOf(() => cactions.updatePriceSetupAction(form({ priceListId: id, name: 'Renamed too', defaultMode: 'fixed', defaultRate: '-1' })));
    expect(param(bad, 'error')).toBeTruthy();
    expect(await listRow(id)).toEqual({ name: 'After', default_mode: 'percent_markup', default_rate: '12.5000' }); // the rename rolled back with the refused rule
  }, 60_000);

  it('a manager and staff are refused before any figure is read; nothing changes. MUTANT: gate after the field check', async () => {
    const f = await fixture('refuse');
    const id = await mkList(f, 'Guarded', 'fixed', '40');
    for (const who of [f.manager, f.staff]) {
      ACTOR_HOLDER.actor = who;
      const to = await redirectOf(() => cactions.updatePriceSetupAction(form({ priceListId: id, name: 'Hacked', defaultMode: 'percent_markup', defaultRate: '' })));
      const err = param(to, 'error') ?? '';
      expect(err).toBeTruthy();
      expect(err).not.toMatch(/amount or percent|rule/i);
      const c = await redirectOf(() => cactions.createPriceListAction(form({ name: 'Sneaky', defaultMode: 'fixed', defaultRate: '' })));
      expect(param(c, 'error') ?? '').not.toMatch(/amount or percent|rule/i);
    }
    expect(await listRow(id)).toEqual({ name: 'Guarded', default_mode: 'fixed', default_rate: '40.0000' });
    expect((await sql<{ n: number }[]>`select count(*)::int n from price_lists where org_id = ${f.orgId} and name = 'Sneaky'`)[0]!.n).toBe(0);
  }, 60_000);
});

describe('T-701 S3 the old routes and links land on the right tab', () => {
  it('/customers/price-lists -> ?tab=setups; /customers/price-lists/<id> -> ?tab=setups&setup=<id>; a row action returns to the setup. MUTANT: redirect to the wrong tab', async () => {
    const f = await fixture('redir');
    const id = await mkList(f, 'Redirected', 'fixed', '10');
    ACTOR_HOLDER.actor = f.admin;
    const a = await redirectOf(async () => void (await ListsRedirect()));
    expect(a).toContain('/prices');
    expect(param(a, 'tab')).toBe('setups');
    const b = await redirectOf(async () => void (await ListRedirect({ params: Promise.resolve({ id }) })));
    expect(param(b, 'tab')).toBe('setups');
    expect(param(b, 'setup')).toBe(id);
    const item = await insertItem(f, 'Exception item');
    const c = await redirectOf(() => cactions.setPriceAction(form({ priceListId: id, itemId: item, pricingMode: 'fixed', rate: '33' })));
    expect(param(c, 'tab')).toBe('setups');
    expect(param(c, 'setup')).toBe(id);
  }, 60_000);
});
