/**
 * T-701 S2 - the Branch tab of /prices. Real Postgres, real `@shareat/auth`, real page render and real action; only the session and
 * `next/navigation` are mocked. Proves: the tab is hidden without manage_price_lists; the action refuses a manager (store-scoped) and
 * staff BEFORE reading any figure; an admin saves through the existing setItemPricing; Cost / Margin / "No cost yet"; the manual-cost
 * source; the item page's read-only line. Each test names its killing mutant.
 */
import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import postgres from 'postgres';
import { FLASH_COOKIE, currentJar, paramsOf, resetJar } from '../helpers/flash-jar';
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

async function insertItem(f: Fixture, name: string, wholesale = true): Promise<string> {
  const code = `TZ${String(10 + (seq % 80))}-${String(100 + (++seq % 900))}`;
  const [row] = await sql<{ id: string }[]>`
    insert into items (org_id, code, name, kind, base_unit, sellable_wholesale, created_by)
    values (${f.orgId}, ${code}, ${name}, 'raw_material', 'kg', ${wholesale}, ${f.manager.personId}) returning id`;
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
async function setRule(f: Fixture, itemId: string, r: { mode: string; fixed?: string; pct?: string; amt?: string }) {
  await sql`
    insert into item_pricing (org_id, item_id, pricing_mode, fixed_amount, markup_percent, fixed_markup_amount, set_by)
    values (${f.orgId}, ${itemId}, ${r.mode}, ${r.fixed ?? null}, ${r.pct ?? null}, ${r.amt ?? null}, ${f.manager.personId})`;
}
const ruleRow = async (itemId: string) => (await sql<{ pricing_mode: string; markup_percent: string | null }[]>`select pricing_mode, markup_percent::text from item_pricing where item_id = ${itemId}`)[0];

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
let ItemDetailPage: typeof import('../../src/app/items/[id]/page').default;
let actions: typeof import('../../src/app/prices/actions');
beforeAll(async () => {
  PricesPage = (await import('../../src/app/prices/page')).default;
  ItemDetailPage = (await import('../../src/app/items/[id]/page')).default;
  actions = await import('../../src/app/prices/actions');
}, 60_000);

async function pricesHtml(actor: { orgId: string; personId: string }, sp: Record<string, string> = { tab: 'branch' }): Promise<string> {
  ACTOR_HOLDER.actor = actor;
  const el = await PricesPage({ searchParams: Promise.resolve(sp) });
  return decode(renderToStaticMarkup(el as never));
}

describe('T-701 S2 Branch tab: who sees it', () => {
  it('an admin gets the tab; a manager and staff do not, and asking for it by URL does not show it. MUTANT: tab gate removed', async () => {
    const f = await fixture('gate');
    const id = await insertItem(f, 'Gate item');
    await setRule(f, id, { mode: 'fixed', fixed: '50' });
    const admin = await pricesHtml(f.admin);
    expect(admin).toContain('tab=branch');
    expect(text(admin)).toContain('Gate item');
    for (const who of [f.manager, f.staff]) {
      const html = await pricesHtml(who);
      expect(html).not.toContain('tab=branch');
      expect(text(html)).not.toContain('Gate item');
    }
  }, 60_000);
});

describe('T-701 S2 Branch tab: the rows', () => {
  it('shows Item | Base | Rule | Final | Cost | Margin from costBasisFor and computeBranchPrice; "No cost yet" without a cost; the manual-cost source. MUTANTS: cost ignored; margin sign flipped', async () => {
    const f = await fixture('rows');
    const pork = await insertItem(f, 'Pork belly');
    await deliver(f, pork, '200.00');
    await setRule(f, pork, { mode: 'percent_markup', pct: '10' });
    const fresh = await insertItem(f, 'Fresh item');
    await setRule(f, fresh, { mode: 'percent_markup', pct: '10' });
    const kimchi = await insertItem(f, 'Kimchi');
    await sql`insert into commissary_item_offerings (org_id, commissary_store_id, item_id, manual_cost, created_by) values (${f.orgId}, ${f.storeId}, ${kimchi}, '95.0000', ${f.manager.personId})`;
    const html = await pricesHtml(f.admin);
    const t = text(html);
    for (const h of ['Item', 'Base', 'Rule', 'Final', 'Cost', 'Margin', 'Source']) expect(t).toContain(h);
    // Cost 200, +10% = 220: margin 20 on a 220 price = 9.1%.
    expect(t).toMatch(/Pork belly₱200\.00Cost \+ 10%₱220\.00₱200\.00₱20\.00 \(9\.1%\)/);
    expect(t).toMatch(/Fresh itemNo cost yetCost \+ 10%No cost yetNo cost yet-/);
    expect(t).toContain('Manual cost');
    expect(t).toContain('Commissary manual cost: Commissary ₱95.00');
    expect(t).toContain('₱95.00');
  }, 60_000);
});

describe('T-701 S2 Branch tab: the first price of an item', () => {
  it('an active wholesale item with no rule is listed as "No rule yet" and is priced from the tab; a retail-only item is not listed. MUTANT: only items with a rule are listed', async () => {
    const f = await fixture('first');
    const fresh = await insertItem(f, 'Brand new sauce');
    const retailOnly = await insertItem(f, 'Retail only thing', false);
    const before = text(await pricesHtml(f.admin));
    expect(before).toContain('Brand new sauce');
    expect(before).toMatch(/Brand new sauceNo rule yetNo rule yetNo price yetNo cost yet-/);
    expect(before).not.toContain('Retail only thing');
    expect(await ruleRow(fresh)).toBeUndefined();
    // The item page's "Change price" link carries the item's name, so the tab opens on it.
    const searched = text(await pricesHtml(f.admin, { tab: 'branch', q: 'brand new' }));
    expect(searched).toContain('Brand new sauce');
    ACTOR_HOLDER.actor = f.admin;
    const to = await redirectOf(() => actions.setBranchPriceAction(form({ itemId: fresh, pricingMode: 'fixed', fixedAmount: '75' })));
    expect(param(to, 'ok')).toMatch(/^Saved/);
    expect(await ruleRow(fresh)).toMatchObject({ pricing_mode: 'fixed' });
    const after = text(await pricesHtml(f.admin));
    expect(after).toMatch(/Brand new sauce-Fixed₱75\.00/);
    expect(retailOnly).toBeTruthy();
  }, 60_000);

  it('an item a store (not the item itself) sells wholesale is listed too; an inactive item is not. MUTANT: store exception ignored', async () => {
    const f = await fixture('store');
    const viaStore = await insertItem(f, 'Store exception item', false);
    await sql`insert into store_item_sellability (org_id, store_id, item_id, sellable_wholesale, set_by) values (${f.orgId}, ${f.storeId}, ${viaStore}, true, ${f.admin.personId})`;
    const gone = await insertItem(f, 'Retired thing');
    await sql`update items set status = 'inactive' where id = ${gone}`;
    const t = text(await pricesHtml(f.admin));
    expect(t).toContain('Store exception item');
    expect(t).not.toContain('Retired thing');
  }, 60_000);

  it('two commissaries with different manual costs: Source names each amount', async () => {
    const f = await fixture('twoman');
    const [store2] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${f.orgId}, ${uid('twoman2')}, 'Second commissary') returning id`;
    const id = await insertItem(f, 'Two-cost item');
    await sql`insert into commissary_item_offerings (org_id, commissary_store_id, item_id, manual_cost, created_by) values (${f.orgId}, ${f.storeId}, ${id}, '95.0000', ${f.manager.personId})`;
    await sql`insert into commissary_item_offerings (org_id, commissary_store_id, item_id, manual_cost, created_by) values (${f.orgId}, ${store2!.id}, ${id}, '90.0000', ${f.manager.personId})`;
    const t = text(await pricesHtml(f.admin));
    expect(t).toContain('Commissary ₱95.00');
    expect(t).toContain('Second commissary ₱90.00');
  }, 60_000);
});

describe('T-701 S2 Branch tab: the one Edit', () => {
  it('a manager (held at a store) and staff are refused before any figure is read; nothing is written. MUTANTS: authorize after the field check; capability back to manage_items', async () => {
    const f = await fixture('refuse');
    const id = await insertItem(f, 'Rice');
    for (const who of [f.manager, f.staff]) {
      ACTOR_HOLDER.actor = who;
      // A blank figure would say "The markup percent ..." if the field check ran first.
      const to = await redirectOf(() => actions.setBranchPriceAction(form({ itemId: id, pricingMode: 'percent_markup', markupPercent: '' })));
      expect(param(to, 'error')).toBe('Only an admin can set the price to stores.');
      const ok = await redirectOf(() => actions.setBranchPriceAction(form({ itemId: id, pricingMode: 'percent_markup', markupPercent: '10' })));
      expect(param(ok, 'error')).toBe('Only an admin can set the price to stores.');
      expect(await ruleRow(id)).toBeUndefined();
    }
  }, 60_000);

  it('an admin saves through setItemPricing and lands back on the Branch tab; the figure is audited. MUTANT: wrong return tab', async () => {
    const f = await fixture('save');
    const id = await insertItem(f, 'Chicken');
    ACTOR_HOLDER.actor = f.admin;
    const to = await redirectOf(() => actions.setBranchPriceAction(form({ itemId: id, pricingMode: 'percent_markup', markupPercent: '12.5', fixedAmount: '999' })));
    expect(to).toContain('/prices');
    expect(param(to, 'tab')).toBe('branch');
    expect(param(to, 'ok')).toMatch(/^Saved/);
    expect(await ruleRow(id)).toEqual({ pricing_mode: 'percent_markup', markup_percent: '12.5000' });
    const [a] = await sql<{ n: number }[]>`select count(*)::int n from audit_log where org_id = ${f.orgId} and entity_id = ${id} and action = 'item_pricing.set'`;
    expect(a!.n).toBe(1);
  }, 60_000);

  it('a refused save keeps what was typed (T-389): the flash carries the item.pricing form for THIS item. MUTANT: keepTyping dropped from the action', async () => {
    const f = await fixture('typed');
    const id = await insertItem(f, 'Typed item');
    resetJar();
    ACTOR_HOLDER.actor = f.admin;
    const to = await redirectOf(() => actions.setBranchPriceAction(form({ itemId: id, pricingMode: 'percent_markup', markupPercent: 'abc' })));
    expect(param(to, 'tab')).toBe('branch');
    const raw = currentJar().get(FLASH_COOKIE)?.value;
    const { decodeFlash } = await import('../../src/lib/flash');
    const payload = raw ? (decodeFlash(raw) as { t?: { form: string; record: string; fields: Record<string, string> } } | null) : null;
    expect(payload?.t).toMatchObject({ form: 'item.pricing', record: id, fields: { pricingMode: 'percent_markup', markupPercent: 'abc' } });
    // A person refused for lack of the right gets their typing back too.
    resetJar();
    ACTOR_HOLDER.actor = f.manager;
    await redirectOf(() => actions.setBranchPriceAction(form({ itemId: id, pricingMode: 'percent_markup', markupPercent: '10' })));
    const raw2 = currentJar().get(FLASH_COOKIE)?.value;
    const p2 = raw2 ? (decodeFlash(raw2) as { t?: { fields: Record<string, string> } } | null) : null;
    expect(p2?.t?.fields).toMatchObject({ markupPercent: '10' });
    expect(await ruleRow(id)).toBeUndefined();
  }, 60_000);

  it('a blank figure is refused in words and nothing is written', async () => {
    const f = await fixture('blank');
    const id = await insertItem(f, 'Fish');
    ACTOR_HOLDER.actor = f.admin;
    const to = await redirectOf(() => actions.setBranchPriceAction(form({ itemId: id, pricingMode: 'fixed_markup', fixedMarkupAmount: '' })));
    expect(param(to, 'tab')).toBe('branch');
    expect(param(to, 'error')).toMatch(/markup amount/i);
    expect(await ruleRow(id)).toBeUndefined();
  }, 60_000);
});

describe('T-701 S2 the item page', () => {
  it('shows a read-only "Branch price ₱X (cost + 10%)" line with a link to the Branch tab, and no edit fields. MUTANT: edit fields back', async () => {
    const f = await fixture('item');
    const id = await insertItem(f, 'Ribs');
    await deliver(f, id, '100.00');
    await setRule(f, id, { mode: 'percent_markup', pct: '10' });
    ACTOR_HOLDER.actor = f.admin;
    const el = await ItemDetailPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) });
    const html = decode(renderToStaticMarkup(el as never));
    expect(text(html)).toContain('Branch price ₱110.00 (cost + 10%)');
    expect(html).toContain('/prices?tab=branch');
    expect(html).not.toContain('name="pricingMode"');
  }, 60_000);
});

describe('T-701 S2 /prices opens for either price capability', () => {
  it('manage_price_lists only: opens, shows only the Branch tab (even when Menu is asked for). set_menu_price only (a manager): only Menu. Neither: refused. MUTANT: page gate back to set_menu_price', async () => {
    const f = await fixture('either');
    const id = await insertItem(f, 'Either item');
    await setRule(f, id, { mode: 'fixed', fixed: '50' });
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${f.orgId}, 'Lists only') returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${f.orgId}, 'staff')`;
    await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${f.storeId})`;
    await sql`insert into person_grants (person_id, grant_name, granted_by, grant_source) values (${p!.id}, 'manage_price_lists', ${f.admin.personId}, 'grant')`;
    const listsOnly = { orgId: f.orgId, personId: p!.id };

    for (const sp of [{ tab: 'branch' }, { tab: 'menu' }, {}] as Record<string, string>[]) {
      const html = await pricesHtml(listsOnly, sp);
      expect(html, JSON.stringify(sp)).toContain('tab=branch');
      expect(html, JSON.stringify(sp)).not.toContain('tab=menu');
      expect(text(html), JSON.stringify(sp)).toContain('Either item');
    }
    const menuOnly = await pricesHtml(f.manager, { tab: 'branch' });
    expect(menuOnly).toContain('tab=menu');
    expect(menuOnly).not.toContain('tab=branch');
    const neither = await pricesHtml(f.staff, { tab: 'branch' });
    expect(neither).not.toContain('tab=branch');
    expect(neither).not.toContain('tab=menu');
    expect(text(neither)).not.toContain('Either item');
  }, 60_000);
});
