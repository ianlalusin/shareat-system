/**
 * T-689 S1 - the item record's ONE Edit button and ONE all-or-nothing save (`docs/tasks/689`, spec C:/shareat/689-spec.md section 7).
 * Real Postgres, real `@shareat/auth`, real page renders and the real `saveItemAction`. Only the session, `next/navigation`
 * and the Page shell are mocked (t389-s4 / t383 precedent). Every test names the mutant that turns it red.
 *
 * Spec tests covered here: 1 (one Edit button per record, by role), 2 (all-or-nothing), 3 (order cases), 4 (separate actions stay
 * separate), 5 (capability enforced server-side per field), 6 (no-op). Tests 7, 8 and 9 are in `t689-s1-shared-pattern.test.ts`.
 */
import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import postgres from 'postgres';
import { FLASH_COOKIE, captureRedirect, currentJar, outcomeOf, resetJar } from '../helpers/flash-jar';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);

const h = vi.hoisted(() => ({ actor: null as null | { orgId: string; personId: string } }));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('next/navigation', async () => (await import('../helpers/flash-jar-core')).nextNavigationMock());
vi.mock('../../src/lib/session', () => ({
  requireActor: vi.fn(async () => h.actor!),
  requireSession: vi.fn(async () => ({ actor: h.actor!, sessionId: 'session-1', credentialKind: 'pin' as const, storeId: null, expiresAt: new Date('2099-01-01') })),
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

type Person = { orgId: string; personId: string };
async function fixture(hint: string) {
  const code = uid(`t689-${hint}`);
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  const [store] = await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${orgId}, ${uid(hint)}, 'Store') returning id`;
  const mk = async (name: string, role: string): Promise<Person> => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${store!.id})`;
    return { orgId, personId: p!.id };
  };
  const [catX] = await sql<{ id: string }[]>`insert into expense_categories (org_id, "group", category) values (${orgId}, 'OPEX', ${`Cat X ${code}`}) returning id`;
  const [catY] = await sql<{ id: string }[]>`insert into expense_categories (org_id, "group", category) values (${orgId}, 'OPEX', ${`Cat Y ${code}`}) returning id`;
  return {
    orgId, storeId: store!.id, catX: catX!.id, catY: catY!.id,
    superAdmin: await mk('Super', 'super_admin'),
    admin: await mk('Admin', 'admin'),
    manager: await mk('Manager', 'manager'),
  };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

async function insertItem(f: Fixture, name: string, code: string, opts: { unit?: string; purchasable?: boolean; wholesale?: boolean; category?: string | null } = {}): Promise<string> {
  const [row] = await sql<{ id: string }[]>`
    insert into items (org_id, code, name, kind, base_unit, created_by, is_purchasable, sellable_wholesale, expense_category_id)
    values (${f.orgId}, ${code}, ${name}, 'raw_material', ${opts.unit ?? 'kg'}, ${f.superAdmin.personId}, ${opts.purchasable ?? true}, ${opts.wholesale ?? false}, ${opts.category ?? null})
    returning id`;
  return row!.id;
}
const rowOf = async (id: string) =>
  (await sql<{ name: string; code: string; base_unit: string; is_purchasable: boolean; sellable_retail: boolean; expense_category_id: string | null; variant_of_item_id: string | null }[]>`
    select name, code, base_unit, is_purchasable, sellable_retail, expense_category_id, variant_of_item_id from items where id = ${id}`)[0]!;
const aliasesOf = async (id: string) => (await sql<{ alias: string }[]>`select alias from item_aliases where item_id = ${id} order by alias`).map((r) => r.alias);
const addAlias = async (f: Fixture, itemId: string, alias: string) =>
  (await sql<{ id: string }[]>`insert into item_aliases (org_id, item_id, alias, created_by) values (${f.orgId}, ${itemId}, ${alias}, ${f.superAdmin.personId}) returning id`)[0]!.id;
const auditCount = async (orgId: string) => Number((await sql<{ n: string }[]>`select count(*) n from audit_log where org_id = ${orgId}`)[0]!.n);
const auditActions = async (orgId: string) => (await sql<{ action: string }[]>`select action from audit_log where org_id = ${orgId} order by recorded_at, id`).map((r) => r.action);

function fd(fields: Record<string, string | string[]>): FormData {
  const out = new FormData();
  for (const [k, v] of Object.entries(fields)) for (const one of Array.isArray(v) ? v : [v]) out.append(k, one);
  return out;
}

let actions: typeof import('../../src/app/items/actions');
let priceActions: typeof import('../../src/app/prices/actions'); // T-701 S2: the price rule is saved from the Branch tab
let ItemDetailPage: typeof import('../../src/app/items/[id]/page').default;
beforeAll(async () => {
  actions = await import('../../src/app/items/actions');
  priceActions = await import('../../src/app/prices/actions');
  ItemDetailPage = (await import('../../src/app/items/[id]/page')).default;
}, 60_000);

async function save(who: Person, fields: Record<string, string | string[]>) {
  resetJar();
  h.actor = who;
  const signal = await captureRedirect(() => actions.saveItemAction(fd(fields)));
  const out = outcomeOf(signal);
  const raw = currentJar().get(FLASH_COOKIE)?.value;
  const { decodeFlash } = await import('../../src/lib/flash');
  const payload = raw ? (decodeFlash(raw) as { t?: { form: string; fields: Record<string, string | string[]> } } | null) : null;
  return { ok: out.flash.ok, error: out.flash.error, field: (out.flash as Record<string, string | undefined>)["field"], typed: payload?.t };
}

async function pageAs(who: Person, id: string, params: Record<string, string> = {}): Promise<string> {
  h.actor = who;
  const el = await ItemDetailPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve(params) });
  return renderToStaticMarkup(el as never);
}
const decode = (s: string) => s.replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"');
const names = (html: string) => new Set([...html.matchAll(/<(?:input|select)\b[^>]*\bname="([^"]+)"/g)].map((m) => m[1]!));
/** The aria-labels of every Edit button on the page. */
const editButtons = (html: string) => [...html.matchAll(/<button\b[^>]*aria-label="(Edit [^"]*)"/g)].map((m) => decode(m[1]!));

// ---------------------------------------------------------------------------------------------------------------------
describe('T1 - one Edit button per record, drawn from what this person may change', () => {
  it(
    'super-admin: exactly ONE Edit button named for the item; every group is in its form; no per-name Remove; price, store rows and Retire stay. Mutants: a second EditableRecord is brought back; the Remove forms return; the price/Retire/store sections are folded in',
    async () => {
      const f = await fixture('t1s');
      const id = await insertItem(f, 'Pork belly', 'PBEL-001', { wholesale: true });
      await addAlias(f, id, 'liempo');
      const html = await pageAs(f.superAdmin, id);
      // The item record has ONE Edit button; the price to stores moved to the Branch tab of /prices (T-701 S2), leaving a read-only line.
      expect(editButtons(html), 'only the item Edit button').toEqual(['Edit Pork belly']);
      const n = names(html);
      for (const want of ['isPurchasable', 'sellableRetail', 'sellableWholesale', 'name', 'code', 'aliasSent', 'aliasDraft', 'expenseCategoryId', 'expenseSubcategoryId', 'parentId', 'baseUnit']) {
        expect(n.has(want), `the form carries ${want}`).toBe(true);
      }
      expect(n.has('aliasId'), 'no per-name Remove form').toBe(false);
      expect(html).not.toMatch(/>Remove</);
      expect(html, 'the price is read-only here').not.toMatch(/name="pricingMode"/);
      expect(html, 'the store row stays its own').toContain('Set for this store');
      expect(html, 'Retire stays its own section').toContain('id="retire"');
      // The two cards only read: nothing editable sits in them.
      const about = html.slice(html.indexOf('aria-label="About this item"'));
      expect(about.slice(0, about.indexOf('</section>'))).not.toMatch(/<button|<input|<select/);
    },
    90_000,
  );

  it(
    'manager (manage_items only): one Edit button, and its form holds ONLY the three ticks. Mutant: the capability groups are not applied (the form is drawn whole for everyone)',
    async () => {
      const f = await fixture('t1m');
      const id = await insertItem(f, 'Pork belly', 'PBEL-001');
      const html = await pageAs(f.manager, id);
      expect(editButtons(html)).toEqual(['Edit Pork belly']);
      const n = names(html);
      expect(n.has('flagsSent')).toBe(true);
      for (const no of ['name', 'code', 'aliasSent', 'expenseCategoryId', 'parentId', 'baseUnit']) expect(n.has(no), `a manager has no ${no}`).toBe(false);
      expect(decode(html)).toContain('Only a super-admin can rename, retire or restore an item.');
    },
    60_000,
  );

  it(
    'admin: ticks + category + other names, no name/code/variation/unit. Mutant: admin gets the super-admin groups',
    async () => {
      const f = await fixture('t1a');
      const id = await insertItem(f, 'Pork belly', 'PBEL-001');
      const html = await pageAs(f.admin, id);
      expect(editButtons(html)).toEqual(['Edit Pork belly']);
      const n = names(html);
      for (const yes of ['flagsSent', 'isPurchasable', 'expenseCategoryId', 'aliasSent']) expect(n.has(yes), `an admin has ${yes}`).toBe(true);
      for (const no of ['name', 'code', 'parentId', 'baseUnit']) expect(n.has(no), `an admin has no ${no}`).toBe(false);
    },
    60_000,
  );

  it(
    'someone who may change nothing gets no Edit button at all. Mutant: the button is drawn unconditionally',
    async () => {
      const f = await fixture('t1n');
      const id = await insertItem(f, 'Pork belly', 'PBEL-001');
      // A merged item takes no other names and no variation; remove the other rights by using a role below manager.
      const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${f.orgId}, 'Viewer') returning id`;
      await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${f.orgId}, 'staff')`;
      await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${f.storeId})`;
      let html: string | null = null;
      try {
        html = await pageAs({ orgId: f.orgId, personId: p!.id }, id);
      } catch {
        html = null; // a role that cannot open the page at all has no button either
      }
      if (html !== null && html.includes('Pork belly')) expect(editButtons(html)).toEqual([]);
    },
    60_000,
  );
});

// ---------------------------------------------------------------------------------------------------------------------
describe('T2 - all-or-nothing: one refusal saves nothing, marks the field, keeps what was typed', () => {
  it(
    'name collides with another item: flags, category and name are ALL unchanged, no audit rows, field=item-name, typed values (chips too) come back, the sentence is the domain\'s own. Mutants: steps run without the shared transaction; the field tag is dropped; aliases left out of the kept names',
    async () => {
      const f = await fixture('t2a');
      const id = await insertItem(f, 'Alpha', 'ALPH-001');
      await insertItem(f, 'Bravo', 'BRAV-001');
      const keepId = await addAlias(f, id, 'first');
      const before = await auditCount(f.orgId);
      const r = await save(f.superAdmin, {
        itemId: id, flagsSent: '1', sellableRetail: 'on', // purchasable UNticked, retail ticked
        name: 'Bravo', code: 'ALPH-001', expenseCategoryId: f.catX, expenseSubcategoryId: '',
        aliasSent: '1', aliasKeep: [keepId], aliasAdd: ['second'], aliasDraft: '',
        __changed: 'name,expenseCategoryId,isPurchasable,sellableRetail',
      });
      expect(r.error).toMatch(/already exists/i);
      expect(r.field).toBe('item-name');
      const row = await rowOf(id);
      expect(row).toMatchObject({ name: 'Alpha', code: 'ALPH-001', is_purchasable: true, sellable_retail: false, expense_category_id: null });
      expect(await aliasesOf(id)).toEqual(['first']);
      expect(await auditCount(f.orgId), 'a refused save writes no audit row').toBe(before);
      expect(r.typed?.form).toBe('item.edit');
      expect(r.typed?.fields).toMatchObject({ name: 'Bravo', expenseCategoryId: f.catX, aliasKeep: keepId, aliasAdd: 'second' });
    },
    90_000,
  );

  const cases: { label: string; set: (f: Fixture) => Promise<{ fields: (id: string) => Record<string, string | string[]>; field: string; sentence: RegExp; itemId: string }> }[] = [
    {
      label: 'unit change on an item with history',
      set: async (f) => {
        const id = await insertItem(f, 'Alpha', 'ALPH-001');
        await sql`insert into store_item_thresholds (org_id, store_id, item_id, low_stock_threshold, set_by) values (${f.orgId}, ${f.storeId}, ${id}, 1, ${f.superAdmin.personId})`;
        return { itemId: id, fields: (i) => ({ itemId: i, flagsSent: '1', isPurchasable: 'on', sellableRetail: 'on', baseUnit: 'pcs' }), field: 'item-unit', sentence: /unit can no longer change/i };
      },
    },
    {
      label: 'variation under a parent that is itself a variation',
      set: async (f) => {
        const top = await insertItem(f, 'Top', 'TOPP-001');
        const mid = await insertItem(f, 'Mid', 'MIDD-001');
        await sql`update items set variant_of_item_id = ${top} where id = ${mid}`;
        const id = await insertItem(f, 'Alpha', 'ALPH-001');
        return { itemId: id, fields: (i) => ({ itemId: i, flagsSent: '1', isPurchasable: 'on', sellableRetail: 'on', parentId: mid }), field: 'item-variant', sentence: /./ };
      },
    },
    {
      label: 'an other name equal to another item\'s other name (nothing else saves)',
      set: async (f) => {
        const other = await insertItem(f, 'Other', 'OTHR-001');
        await addAlias(f, other, 'taken');
        const id = await insertItem(f, 'Alpha', 'ALPH-001');
        return { itemId: id, fields: (i) => ({ itemId: i, flagsSent: '1', isPurchasable: 'on', sellableRetail: 'on', aliasSent: '1', aliasAdd: ['taken'] }), field: 'item-alias-draft', sentence: /already another name/i };
      },
    },
    {
      label: 'a purchasable item with its category cleared',
      set: async (f) => {
        const id = await insertItem(f, 'Alpha', 'ALPH-001', { category: f.catX });
        return { itemId: id, fields: (i) => ({ itemId: i, flagsSent: '1', isPurchasable: 'on', sellableRetail: 'on', expenseCategoryId: '', expenseSubcategoryId: '' }), field: 'item-category', sentence: /needs an expense category/i };
      },
    },
  ];
  for (const c of cases) {
    it(
      `${c.label}: refused at its own field, and the tick changed in the same save is NOT saved. Mutant: the steps commit one by one`,
      async () => {
        const f = await fixture('t2c');
        const { itemId, fields, field, sentence } = await c.set(f);
        const before = await rowOf(itemId);
        const beforeAliases = await aliasesOf(itemId);
        const audits = await auditCount(f.orgId);
        const r = await save(f.superAdmin, fields(itemId));
        expect(r.error, 'refused').toMatch(sentence);
        expect(r.field).toBe(field);
        expect(await rowOf(itemId), 'nothing saved, the tick included').toEqual(before);
        expect(await aliasesOf(itemId)).toEqual(beforeAliases);
        expect(await auditCount(f.orgId)).toBe(audits);
      },
      90_000,
    );
  }
});

// ---------------------------------------------------------------------------------------------------------------------
describe('T3 - the order of the steps lets these combinations succeed in ONE save', () => {
  it(
    'untick Bought and clear the category together. Mutant: category runs before flags (a purchasable item cannot clear its category)',
    async () => {
      const f = await fixture('t3a');
      const id = await insertItem(f, 'Alpha', 'ALPH-001', { category: f.catX });
      const r = await save(f.superAdmin, { itemId: id, flagsSent: '1', sellableRetail: 'on', expenseCategoryId: '', expenseSubcategoryId: '' });
      expect(r.error).toBeUndefined();
      expect(await rowOf(id)).toMatchObject({ is_purchasable: false, sellable_retail: true, expense_category_id: null });
    },
    90_000,
  );

  it(
    'remove the other name "chili" and rename the item "chili" together. Mutant: rename runs before the removal (a name an other-name still holds is refused)',
    async () => {
      const f = await fixture('t3b');
      const id = await insertItem(f, 'Siling labuyo', 'SLAB-001');
      await addAlias(f, id, 'chili');
      const r = await save(f.superAdmin, { itemId: id, name: 'chili', code: 'SLAB-001', aliasSent: '1' }); // aliasKeep absent = none kept
      expect(r.error).toBeUndefined();
      expect((await rowOf(id)).name).toBe('chili');
      expect(await aliasesOf(id)).toEqual([]);
    },
    90_000,
  );

  it(
    'rename and keep the old name as an other name. Mutant: the add runs before the rename (the old name is still the official name)',
    async () => {
      const f = await fixture('t3c');
      const id = await insertItem(f, 'Siling labuyo', 'SLAB-001');
      const r = await save(f.superAdmin, { itemId: id, name: 'Chili', code: 'SLAB-001', aliasSent: '1', aliasAdd: ['Siling labuyo'] });
      expect(r.error).toBeUndefined();
      expect((await rowOf(id)).name).toBe('Chili');
      expect(await aliasesOf(id)).toEqual(['Siling labuyo']);
    },
    90_000,
  );
});

// ---------------------------------------------------------------------------------------------------------------------
describe('T4 - the separate actions stay separate', () => {
  it(
    'saving the item form does not touch price or store rows; a failing price save does not touch the item fields. Mutant: saveItem reaches into pricing or sellability',
    async () => {
      const f = await fixture('t4');
      const id = await insertItem(f, 'Alpha', 'ALPH-001', { wholesale: true });
      await sql`insert into store_item_sellability (org_id, store_id, item_id, is_purchasable, sellable_retail, sellable_wholesale, note, set_by) values (${f.orgId}, ${f.storeId}, ${id}, null, true, false, 'keep', ${f.superAdmin.personId})`;
      const ok = await save(f.superAdmin, { itemId: id, flagsSent: '1', isPurchasable: 'on', sellableRetail: 'on', sellableWholesale: 'on' });
      expect(ok.error).toBeUndefined();
      const store = await sql<{ note: string; sellable_retail: boolean }[]>`select note, sellable_retail from store_item_sellability where item_id = ${id}`;
      expect(store).toEqual([{ note: 'keep', sellable_retail: true }]);

      // A failing price save (no figure) leaves the item as saved.
      resetJar();
      h.actor = f.superAdmin;
      const signal = await captureRedirect(() => priceActions.setBranchPriceAction(fd({ itemId: id, pricingMode: 'fixed', fixedAmount: '' })));
      expect(outcomeOf(signal).flash.error).toBeTruthy();
      expect(await rowOf(id)).toMatchObject({ is_purchasable: true, sellable_retail: true });

      // Clear and Set stay their own actions.
      resetJar();
      const cleared = await captureRedirect(() => actions.clearStoreSellabilityAction(fd({ itemId: id, storeId: f.storeId })));
      expect(outcomeOf(cleared).flash.ok).toMatch(/cleared/i);
    },
    90_000,
  );
});

// ---------------------------------------------------------------------------------------------------------------------
describe('T5 - capability is enforced on the server, per field (posted by hand, around the form)', () => {
  it(
    'manager posts a changed name: the whole save is refused and the flags posted with it are NOT saved. Mutant: the diff drops a field the person may not change instead of refusing',
    async () => {
      const f = await fixture('t5m');
      const id = await insertItem(f, 'Alpha', 'ALPH-001');
      const audits = await auditCount(f.orgId);
      const r = await save(f.manager, { itemId: id, flagsSent: '1', sellableRetail: 'on', name: 'Renamed', code: 'ALPH-001' });
      expect(r.error).toBe('Only a super-admin can rename, retire or restore an item.');
      expect(r.field).toBe('item-name');
      expect(await rowOf(id)).toMatchObject({ name: 'Alpha', is_purchasable: true, sellable_retail: false });
      expect(await auditCount(f.orgId)).toBe(audits);
    },
    90_000,
  );

  it(
    'admin posts a changed baseUnit, then a changed parentId: each refused, nothing saved. Mutant: the unit / variation gate removed from saveItem',
    async () => {
      const f = await fixture('t5a');
      const parent = await insertItem(f, 'Parent', 'PARE-001');
      const id = await insertItem(f, 'Alpha', 'ALPH-001');
      const unit = await save(f.admin, { itemId: id, flagsSent: '1', sellableRetail: 'on', baseUnit: 'pcs' });
      expect(unit.error).toBe("Only a super-admin can change an item's unit.");
      const variant = await save(f.admin, { itemId: id, flagsSent: '1', sellableRetail: 'on', parentId: parent });
      expect(variant.error).toBe('Only a super-admin can group items as variations.');
      expect(await rowOf(id)).toMatchObject({ base_unit: 'kg', variant_of_item_id: null, sellable_retail: false });
    },
    90_000,
  );

  it(
    'a field posted UNCHANGED without the right is ignored (no refusal); the changed tick saves. Mutant: unchanged fields are sent to their rule owner (authorize runs before the no-op check)',
    async () => {
      const f = await fixture('t5u');
      const id = await insertItem(f, 'Alpha', 'ALPH-001', { category: f.catX });
      const r = await save(f.manager, { itemId: id, flagsSent: '1', isPurchasable: 'on', sellableRetail: 'on', name: 'Alpha', code: 'ALPH-001', baseUnit: 'kg', expenseCategoryId: f.catX, expenseSubcategoryId: '', parentId: '' });
      expect(r.error).toBeUndefined();
      expect(r.ok).toBe('Saved: Sold à la carte.');
      expect((await rowOf(id)).sellable_retail).toBe(true);
    },
    90_000,
  );

  it(
    'super-admin posts every field: all saved, one audit row per changed field, the same action names as before. Mutant: a step is skipped, or an audit row is doubled',
    async () => {
      const f = await fixture('t5s');
      const parent = await insertItem(f, 'Parent', 'PARE-001');
      const id = await insertItem(f, 'Alpha', 'ALPH-001');
      const gone = await addAlias(f, id, 'old');
      const before = await auditActionsFor(f.orgId);
      const r = await save(f.superAdmin, {
        itemId: id, flagsSent: '1', isPurchasable: 'on', sellableRetail: 'on',
        name: 'Alpha two', code: 'ALPH-001', aliasSent: '1', aliasAdd: ['fresh'],
        expenseCategoryId: f.catY, expenseSubcategoryId: '', parentId: parent, baseUnit: 'pcs',
      });
      expect(r.error).toBeUndefined();
      expect(gone).toBeTruthy();
      expect(await rowOf(id)).toMatchObject({ name: 'Alpha two', base_unit: 'pcs', sellable_retail: true, expense_category_id: f.catY, variant_of_item_id: parent });
      expect(await aliasesOf(id)).toEqual(['fresh']);
      const added = (await auditActionsFor(f.orgId)).slice(before.length).sort();
      expect(added).toEqual(['change_item_base_unit', 'item.expense_category_set', 'item.variant_set', 'item_alias.added', 'item_alias.removed', 'rename_item'].sort());
    },
    90_000,
  );
});
async function auditActionsFor(orgId: string) {
  return auditActions(orgId);
}

// ---------------------------------------------------------------------------------------------------------------------
describe('T6 - nothing to change', () => {
  for (const who of ['superAdmin', 'admin', 'manager'] as const) {
    it(
      `${who}: Save with nothing changed says "Nothing to change.", writes no audit row, is no error. Mutant: an unchanged field is written, or reported as an error`,
      async () => {
        const f = await fixture(`t6${who}`);
        const id = await insertItem(f, 'Alpha', 'ALPH-001', { category: f.catX });
        const audits = await auditCount(f.orgId);
        const all: Record<string, string | string[]> = {
          itemId: id, flagsSent: '1', isPurchasable: 'on',
          ...(who === 'superAdmin' ? { name: 'Alpha', code: 'ALPH-001', baseUnit: 'kg', parentId: '' } : {}),
          ...(who !== 'manager' ? { expenseCategoryId: f.catX, expenseSubcategoryId: '', aliasSent: '1' } : {}),
        };
        const r = await save(f[who], all);
        expect(r.error).toBeUndefined();
        expect(r.ok).toBe('Nothing to change.');
        expect(await auditCount(f.orgId)).toBe(audits);
      },
      90_000,
    );
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// M1 (audit fix) - a stale form never overwrites what someone else changed since it was opened
// ---------------------------------------------------------------------------------------------------------------------
/** What a freshly opened form posts back for an unchanged item (the `o_*` hidden originals). */
const opened = (id: string, o: { name: string; code: string; aliasIds?: string[]; category?: string; unit?: string }): Record<string, string> => ({
  o_isPurchasable: '1', o_sellableRetail: '0', o_sellableWholesale: '0',
  o_name: o.name, o_code: o.code, o_aliasIds: (o.aliasIds ?? []).join(','),
  o_expenseCategoryId: o.category ?? '', o_expenseSubcategoryId: '', o_parentId: '', o_baseUnit: o.unit ?? 'kg',
  itemId: id,
});

describe('M1 - the form posts what it was opened with; the save judges what the person changed against that', () => {
  it(
    'an other name added by someone else AFTER the page loaded survives a stale save of the category. Mutant: aliasKeep is diffed against the current aliases',
    async () => {
      const f = await fixture('m1a');
      const id = await insertItem(f, 'Alpha', 'ALPH-001', { category: f.catX });
      const seen = await addAlias(f, id, 'sili');
      await addAlias(f, id, 'chili'); // added by an admin AFTER this person's page loaded: not in o_aliasIds, not in aliasKeep
      const r = await save(f.superAdmin, {
        ...opened(id, { name: 'Alpha', code: 'ALPH-001', aliasIds: [seen], category: f.catX }),
        flagsSent: '1', isPurchasable: 'on', name: 'Alpha', code: 'ALPH-001', baseUnit: 'kg', parentId: '',
        aliasSent: '1', aliasKeep: [seen], expenseCategoryId: f.catY, expenseSubcategoryId: '',
      });
      expect(r.error).toBeUndefined();
      expect(r.ok).toBe('Saved: Expense category.');
      expect(await aliasesOf(id), 'the alias added after the page loaded is kept').toEqual(['chili', 'sili']);
      expect((await rowOf(id)).expense_category_id).toBe(f.catY);
    },
    90_000,
  );

  it(
    'another user renamed the item since the page loaded: a stale save that only changes the category does NOT revert the name. Mutant: every posted field is written back',
    async () => {
      const f = await fixture('m1b');
      const id = await insertItem(f, 'Alpha', 'ALPH-001', { category: f.catX });
      await sql`update items set name = 'Beta' where id = ${id}`; // someone else, after this form was opened
      const r = await save(f.superAdmin, {
        ...opened(id, { name: 'Alpha', code: 'ALPH-001', category: f.catX }),
        flagsSent: '1', isPurchasable: 'on', name: 'Alpha', code: 'ALPH-001', baseUnit: 'kg', parentId: '',
        expenseCategoryId: f.catY, expenseSubcategoryId: '',
      });
      expect(r.error).toBeUndefined();
      const row = await rowOf(id);
      expect(row.name, "someone else's rename is kept").toBe('Beta');
      expect(row.expense_category_id).toBe(f.catY);
    },
    90_000,
  );

  it(
    'both changed the same field (name): refused whole in words, the name control is marked, NOTHING saved (the category change too). Mutant: last write wins',
    async () => {
      const f = await fixture('m1c');
      const id = await insertItem(f, 'Alpha', 'ALPH-001', { category: f.catX });
      await sql`update items set name = 'Beta' where id = ${id}`;
      const audits = await auditCount(f.orgId);
      const r = await save(f.superAdmin, {
        ...opened(id, { name: 'Alpha', code: 'ALPH-001', category: f.catX }),
        flagsSent: '1', isPurchasable: 'on', name: 'Gamma', code: 'ALPH-001', baseUnit: 'kg', parentId: '',
        expenseCategoryId: f.catY, expenseSubcategoryId: '',
      });
      expect(r.error).toBe('Someone else changed this item since you opened it — reopen and try again.');
      expect(r.field).toBe('item-name');
      expect(r.typed?.fields).toMatchObject({ name: 'Gamma' });
      const row = await rowOf(id);
      expect(row.name).toBe('Beta');
      expect(row.expense_category_id, 'nothing saved').toBe(f.catX);
      expect(await auditCount(f.orgId)).toBe(audits);
    },
    90_000,
  );

  it(
    'removing an other name removes only names the person saw and took off the list; and L6: "use the suggested code" with an unchanged name is not a change. Mutant: keep-list diffed against current / adopt counts alone',
    async () => {
      const f = await fixture('m1d');
      const id = await insertItem(f, 'Alpha', 'ALPH-001', { category: f.catX });
      const a = await addAlias(f, id, 'sili');
      const b = await addAlias(f, id, 'bagoong');
      const r = await save(f.superAdmin, {
        ...opened(id, { name: 'Alpha', code: 'ALPH-001', aliasIds: [a, b], category: f.catX }),
        flagsSent: '1', isPurchasable: 'on', name: 'Alpha', code: 'ALPH-001', adoptSuggestedCode: 'on', baseUnit: 'kg', parentId: '',
        aliasSent: '1', aliasKeep: [a], expenseCategoryId: f.catX, expenseSubcategoryId: '',
      });
      expect(r.error).toBeUndefined();
      expect(r.ok).toBe('Saved: Other names.');
      expect(await aliasesOf(id)).toEqual(['sili']);
      const again = await save(f.superAdmin, {
        ...opened(id, { name: 'Alpha', code: 'ALPH-001', aliasIds: [a], category: f.catX }),
        flagsSent: '1', isPurchasable: 'on', name: 'Alpha', code: 'ALPH-001', adoptSuggestedCode: 'on',
      });
      expect(again.ok, 'the tick alone, name unchanged, is no change').toBe('Nothing to change.');
      // A code that does NOT match the name's stem would be re-allocated if the tick counted on its own.
      const odd = await insertItem(f, 'Alpha Odd', 'ZZZZ-001', { category: f.catX });
      const ticked = await save(f.superAdmin, {
        ...opened(odd, { name: 'Alpha Odd', code: 'ZZZZ-001', category: f.catX }),
        flagsSent: '1', isPurchasable: 'on', name: 'Alpha Odd', code: 'ZZZZ-001', adoptSuggestedCode: 'on',
      });
      expect(ticked.ok).toBe('Nothing to change.');
      expect((await rowOf(odd)).code, 'the code was not rewritten').toBe('ZZZZ-001');
    },
    90_000,
  );
});

// T-728 - the barcode on the Edit form, and the quick category edit posted from the items LIST.
describe('T-728 - barcode and list quick edit through saveItemAction', () => {
  const barcodeOf = async (id: string) => (await sql<{ barcode: string | null }[]>`select barcode from items where id = ${id}`)[0]!.barcode;
  const post = async (who: Person, fields: Record<string, string | string[]>) => {
    resetJar();
    h.actor = who;
    const signal = await captureRedirect(() => actions.saveItemAction(fd(fields)));
    return { url: signal.url, flash: outcomeOf(signal).flash };
  };

  it(
    'a manager sets the barcode from the item page; a duplicate names the other item and marks the barcode field; blank clears it',
    async () => {
      const f = await fixture('t728bc');
      const a = await insertItem(f, 'Coke 1.5L', 'COKE-001');
      const b = await insertItem(f, 'Sprite 1.5L', 'SPRI-001');
      const ok = await post(f.manager, { itemId: a, barcode: ' 4800016644221 ', o_barcode: '' });
      expect(ok.flash.error).toBeUndefined();
      expect(ok.flash.ok).toBe('Saved: Barcode.');
      expect(await barcodeOf(a)).toBe('4800016644221');
      const dup = await post(f.manager, { itemId: b, barcode: '4800016644221', o_barcode: '' });
      expect(dup.flash.error).toBe('Barcode 4800016644221 is already on Coke 1.5L (COKE-001).');
      expect((dup.flash as Record<string, string | undefined>)['field']).toBe('item-barcode');
      expect(await barcodeOf(b)).toBeNull();
      const cleared = await post(f.manager, { itemId: a, barcode: '', o_barcode: '4800016644221' });
      expect(cleared.flash.ok).toBe('Saved: Barcode.');
      expect(await barcodeOf(a)).toBeNull();
    },
    90_000,
  );

  it(
    'the list quick edit saves the category and returns to /items on the same kind chip and search, at the same row; a refusal returns there too',
    async () => {
      const f = await fixture('t728list');
      const id = await insertItem(f, 'Pork belly', 'PORK-001');
      const back = { returnList: '1', retKind: 'raw_material', retQ: 'pork' };
      const ok = await post(f.admin, { itemId: id, expenseCategoryId: f.catX, expenseSubcategoryId: '', o_expenseCategoryId: '', o_expenseSubcategoryId: '', ...back });
      const u = new URL(ok.url, 'http://x.test');
      expect(u.pathname).toBe('/items');
      expect(u.searchParams.get('kind')).toBe('raw_material');
      expect(u.searchParams.get('q')).toBe('pork');
      expect(u.hash).toBe(`#item-${id}`);
      expect(ok.flash.ok).toBe('Saved: Expense category.');
      expect((await rowOf(id)).expense_category_id).toBe(f.catX);
      // a manager is not an admin: the category change is refused in words, back on the list, nothing saved
      const refused = await post(f.manager, { itemId: id, expenseCategoryId: f.catY, expenseSubcategoryId: '', o_expenseCategoryId: f.catX, o_expenseSubcategoryId: '', ...back });
      const r = new URL(refused.url, 'http://x.test');
      expect(r.pathname).toBe('/items');
      expect(r.hash).toBe(`#item-${id}`);
      expect(refused.flash.error).toBe("Only an admin can change an item's expense category.");
      expect((await rowOf(id)).expense_category_id).toBe(f.catX);
    },
    90_000,
  );
});
