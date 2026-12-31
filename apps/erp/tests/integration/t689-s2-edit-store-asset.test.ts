/**
 * T-689 S2 - the store record and the fixed-asset record each get ONE Edit button and ONE all-or-nothing save
 * (`saveStoreAction`, `saveAssetAction`; spec C:/shareat/689-spec.md section 6 and the S2 note). Real Postgres, real `@shareat/auth`,
 * real page renders and the real actions. Only the session, `next/navigation` and the Page shell are mocked (t689-s1 precedent).
 * Every test names the mutant that turns it red.
 *
 * Covers: one Edit button per record; a failing field saves nothing (BOTH directions: a later refusal rolls back an earlier
 * change); the separate actions stay separate (opening date, POS mode, Dispose); capability enforced on a direct POST.
 */
import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import postgres from 'postgres';
import { FLASH_COOKIE, captureRedirect, currentJar, outcomeOf, resetJar } from '../helpers/flash-jar';
import { seedChartOfAccounts } from '../../../../packages/db/seed/chart-of-accounts';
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
// The store page ends with the async "Selling at this store" area (own tests: t622 / t633 / t634).
vi.mock('../../src/app/admin/stores/[id]/SellingSection', () => ({ SellingSection: () => null }));

const sql = postgres(url, { max: 5 });
let seq = 0;
const uid = (p: string) => `${p}-${uniqueStamp()}-${++seq}`;

afterAll(async () => {
  const { closeDb } = await import('@shareat/db');
  await closeDb();
  await sql.end({ timeout: 5 });
});

type Person = { orgId: string; personId: string };
async function fixture(hint: string, opts: { openingDate?: string | null } = {}) {
  const code = uid(`t689s2-${hint}`);
  const [org] = await sql<{ id: string }[]>`insert into organizations (name, code) values (${`Org ${code}`}, ${code}) returning id`;
  const orgId = org!.id;
  await seedChartOfAccounts(sql, orgId);
  for (let m = 1; m <= 12; m++) {
    const mm = String(m).padStart(2, '0');
    const last = new Date(Date.UTC(2026, m, 0)).getUTCDate();
    await sql`insert into fiscal_periods (org_id, starts_on, ends_on, status) values (${orgId}, ${`2026-${mm}-01`}, ${`2026-${mm}-${last}`}, 'open')`;
  }
  const opening = opts.openingDate === undefined ? '2020-01-01' : opts.openingDate;
  const [store] = await sql<{ id: string }[]>`
    insert into stores (org_id, code, name, timezone, opening_date) values (${orgId}, ${uid(hint)}, 'Lipa Test', 'Asia/Manila', ${opening}) returning id`;
  const storeId = store!.id;
  const mk = async (name: string, role: string): Promise<Person> => {
    const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${orgId}, ${name}) returning id`;
    await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${orgId}, ${role})`;
    await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${storeId})`;
    return { orgId, personId: p!.id };
  };
  return { orgId, storeId, admin: await mk('Admin', 'admin'), manager: await mk('Manager', 'manager') };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

const storeRow = async (id: string) =>
  (await sql<{ name: string; timezone: string; address: string | null; tin_branch_code: string | null; stock_model: string; opening_date: string | null }[]>`
    select name, timezone, address, tin_branch_code, stock_model, opening_date::text as opening_date from stores where id = ${id}`)[0]!;
const auditCount = async (orgId: string) => Number((await sql<{ n: string }[]>`select count(*) n from audit_log where org_id = ${orgId}`)[0]!.n);

function fd(fields: Record<string, string>): FormData {
  const out = new FormData();
  for (const [k, v] of Object.entries(fields)) out.append(k, v);
  return out;
}

let storeActions: typeof import('../../src/app/admin/stores/actions');
let assetActions: typeof import('../../src/app/fixed-assets/actions');
let StorePage: typeof import('../../src/app/admin/stores/[id]/page').default;
let AssetPage: typeof import('../../src/app/fixed-assets/[id]/page').default;
beforeAll(async () => {
  storeActions = await import('../../src/app/admin/stores/actions');
  assetActions = await import('../../src/app/fixed-assets/actions');
  StorePage = (await import('../../src/app/admin/stores/[id]/page')).default;
  AssetPage = (await import('../../src/app/fixed-assets/[id]/page')).default;
}, 60_000);

async function run(who: Person, call: () => Promise<void>) {
  resetJar();
  h.actor = who;
  const signal = await captureRedirect(call);
  const out = outcomeOf(signal);
  const raw = currentJar().get(FLASH_COOKIE)?.value;
  const { decodeFlash } = await import('../../src/lib/flash');
  const payload = raw ? (decodeFlash(raw) as { t?: { form: string; fields: Record<string, string | string[]> } } | null) : null;
  return { ok: out.flash.ok, error: out.flash.error, confirm: (out.flash as Record<string, string | undefined>)['confirm'], field: (out.flash as Record<string, string | undefined>)['field'], typed: payload?.t };
}
const saveStore = (who: Person, fields: Record<string, string>) => run(who, () => storeActions.saveStoreAction(fd(fields)));
const saveAsset = (who: Person, fields: Record<string, string>) => run(who, () => assetActions.saveAssetAction(fd(fields)));

const decode = (s: string) => s.replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"');
/** The accessible name of every Edit button: its aria-label, or its text ("Edit store") with the icon in front left out (WO-34). */
const editButtons = (html: string) =>
  [...html.replace(/<svg\b.*?<\/svg>/gs, '').matchAll(/<button\b[^>]*?(?:aria-label="(Edit [^"]*)"[^>]*>|>(Edit [^<]*)<\/button>)/g)].map((m) => decode((m[1] ?? m[2])!));
const names = (html: string) => new Set([...html.matchAll(/<(?:input|select|textarea)\b[^>]*\bname="([^"]+)"/g)].map((m) => m[1]!));
const storePageAs = async (who: Person, id: string, params: Record<string, string> = {}) => {
  h.actor = who;
  return renderToStaticMarkup((await StorePage({ params: Promise.resolve({ id }), searchParams: Promise.resolve(params) })) as never);
};
const assetPageAs = async (who: Person, id: string, params: Record<string, string> = {}) => {
  h.actor = who;
  return renderToStaticMarkup((await AssetPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve(params) })) as never);
};

// ---------------------------------------------------------------------------------------------------------------------
// STORE
// ---------------------------------------------------------------------------------------------------------------------
describe('T689-S2 store - one Edit store button', () => {
  it(
    'the page has ONE Edit button for the store (details + stock model in its form) plus the opening date\'s own; no "Edit stock model". Mutants: the stock-model EditableRecord comes back; the details form is split again',
    async () => {
      const f = await fixture('s1');
      const html = await storePageAs(f.admin, f.storeId);
      expect(editButtons(html), 'the store record, and the opening date (its own confirm step)').toEqual(['Edit store', 'Edit opening date']);
      expect(html).not.toMatch(/aria-label="Edit stock model"/);
      const n = names(html);
      for (const want of ['name', 'timezone', 'address', 'contactNumber', 'tinBranchCode', 'stockModel']) expect(n.has(want), `the one form carries ${want}`).toBe(true);
      // Exactly one form posts the combined save, and it carries both the details and the stock model.
      const forms = html.match(/<form\b[\s\S]*?<\/form>/g) ?? [];
      const mine = forms.filter((x) => x.includes('name="tinBranchCode"'));
      expect(mine).toHaveLength(1);
      expect(mine[0]).toContain('name="stockModel"');
      // The About card only reads.
      expect(html).toContain('Stock is kept in');
    },
  );
});

describe('T689-S2 store - all or nothing', () => {
  it(
    'a bad TIN branch code with a good name: the rules judge the WHOLE patch, so it is refused, the name is NOT saved, the TIN control is named by its rule, typed values come back. Mutant: the details rules judge each field alone (a good name alone passes). The rollback itself is proved by the next test, where the refusal comes AFTER a write',
    async () => {
      const f = await fixture('s2a');
      const r = await saveStore(f.admin, { storeId: f.storeId, name: 'Renamed Store', timezone: 'Asia/Manila', address: '', contactNumber: '', tinBranchCode: '1' });
      expect(r.error).toMatch(/branch code/i);
      expect(r.field).toBe('store-tin');
      expect(r.typed?.fields).toMatchObject({ name: 'Renamed Store', tinBranchCode: '1' });
      expect((await storeRow(f.storeId)).name).toBe('Lipa Test');
    },
  );

  it(
    'a LATER refusal rolls back an EARLIER change: name changed (saved first) then the stock model refused -> the name is unchanged too. Mutant: each step in its own transaction',
    async () => {
      const f = await fixture('s2b');
      await sql`update stores set stock_model = 'multi_room' where id = ${f.storeId}`;
      const [lt] = await sql<{ id: string }[]>`insert into location_types (org_id, code, name) values (${f.orgId}, ${uid('LT')}, 'Stockroom') returning id`;
      for (const code of ['ROOM-A', 'ROOM-B']) {
        await sql`insert into stock_locations (org_id, store_id, code, name, type_id, created_by) values (${f.orgId}, ${f.storeId}, ${code}, ${code}, ${lt!.id}, ${f.admin.personId})`;
      }
      const before = await auditCount(f.orgId);
      const r = await saveStore(f.admin, { storeId: f.storeId, name: 'Renamed Store', stockModel: 'single_room' });
      expect(r.error).toMatch(/cannot become single-room/);
      expect(r.field).toBe('store-stock-model');
      const row = await storeRow(f.storeId);
      expect(row.name, 'the name saved earlier in the same save was rolled back').toBe('Lipa Test');
      expect(row.stock_model).toBe('multi_room');
      expect(await auditCount(f.orgId)).toBe(before);
    },
  );

  it('a good save changes both parts at once and says what changed; a second identical save says "Nothing to change."', async () => {
    const f = await fixture('s2c');
    const post = { storeId: f.storeId, name: 'Renamed Store', timezone: 'Asia/Tokyo', address: 'New address', contactNumber: '', tinBranchCode: '', stockModel: 'multi_room' };
    const r = await saveStore(f.admin, post);
    expect(r.error).toBeUndefined();
    expect(r.ok).toMatch(/^Saved: Name, Timezone, Trading address, How this store keeps stock\./);
    const row = await storeRow(f.storeId);
    expect(row).toMatchObject({ name: 'Renamed Store', timezone: 'Asia/Tokyo', address: 'New address', stock_model: 'multi_room' });
    const again = await saveStore(f.admin, post);
    expect(again.ok).toBe('Nothing to change.');
  });
});

describe('T689-S2 store - M1 a stale form never overwrites what someone else changed', () => {
  it(
    'someone changed the address after the form opened: a stale save of the name keeps their address; both changing the name is refused whole. Mutant: every posted field is written back',
    async () => {
      const f = await fixture('s2m1');
      const opened = { o_name: 'Lipa Test', o_timezone: 'Asia/Manila', o_address: '', o_contactNumber: '', o_tinBranchCode: '', o_stockModel: 'single_room' };
      await sql`update stores set address = 'Their new address' where id = ${f.storeId}`;
      const r = await saveStore(f.admin, { ...opened, storeId: f.storeId, name: 'Renamed Store', timezone: 'Asia/Manila', address: '', contactNumber: '', tinBranchCode: '', stockModel: 'single_room' });
      expect(r.error).toBeUndefined();
      expect(r.ok).toMatch(/^Saved: Name\./);
      expect(await storeRow(f.storeId)).toMatchObject({ name: 'Renamed Store', address: 'Their new address' });
      await sql`update stores set name = 'Third name' where id = ${f.storeId}`;
      const both = await saveStore(f.admin, { ...opened, o_name: 'Renamed Store', storeId: f.storeId, name: 'Mine', timezone: 'Asia/Manila', address: '', contactNumber: '', tinBranchCode: '', stockModel: 'single_room' });
      expect(both.error).toBe('Someone else changed this store since you opened it — reopen and try again.');
      expect(both.field).toBe('store-name');
      expect((await storeRow(f.storeId)).name).toBe('Third name');
    },
  );
});

describe('T689-S2 store - separate actions stay separate', () => {
  it(
    'the opening date still saves on its own and touches nothing else; saving the store form does not touch the opening date. Mutant: the opening date folded into saveStore',
    async () => {
      const f = await fixture('s4');
      const r = await run(f.admin, () => storeActions.setStoreOpeningDateAction(fd({ storeId: f.storeId, openingDate: '2019-06-01' })));
      expect(r.error).toBeUndefined();
      const row = await storeRow(f.storeId);
      expect(row.opening_date).toBe('2019-06-01');
      expect(row.name).toBe('Lipa Test');
      // The store form posts no opening date and cannot move it.
      await saveStore(f.admin, { storeId: f.storeId, name: 'Other Name', openingDate: '2000-01-01' });
      const after = await storeRow(f.storeId);
      expect(after.opening_date).toBe('2019-06-01');
      expect(after.name).toBe('Other Name');
      expect(typeof storeActions.setStorePosModeAction, 'the POS mode switch keeps its own action').toBe('function');
    },
  );
});

describe('T689-S2 store - capability enforced on a direct POST', () => {
  it(
    'a manager (no manage_stores) POSTing a changed name, or an UNCHANGED form, is refused and nothing is saved; the admin can. Mutant: no authorize in saveStore',
    async () => {
      const f = await fixture('s5');
      const changed = await saveStore(f.manager, { storeId: f.storeId, name: 'Hacked', stockModel: 'multi_room' });
      expect(changed.error, 'a refusal').toBeTruthy();
      const unchanged = await saveStore(f.manager, { storeId: f.storeId, name: 'Lipa Test' });
      expect(unchanged.error, 'even an unchanged form is refused for a person without the right').toBeTruthy();
      expect(unchanged.ok).toBeUndefined();
      const row = await storeRow(f.storeId);
      expect(row.name).toBe('Lipa Test');
      expect(row.stock_model).toBe('single_room');
      const ok = await saveStore(f.admin, { storeId: f.storeId, name: 'Admin Rename' });
      expect(ok.error).toBeUndefined();
      expect((await storeRow(f.storeId)).name).toBe('Admin Rename');
    },
  );
});

// ---------------------------------------------------------------------------------------------------------------------
// FIXED ASSET
// ---------------------------------------------------------------------------------------------------------------------
async function makeAsset(f: Fixture, opts: { heldStore?: boolean } = {}): Promise<string> {
  const { createAsset } = await import('@shareat/domain');
  const { withOrgPrincipal } = await import('../../src/app/fixed-assets/lib');
  const { id } = await withOrgPrincipal(f.orgId, (tx) =>
    createAsset(tx, f.admin, {
      storeId: f.storeId, name: 'Chest freezer', category: 'equipment', acquiredOn: '2026-01-15', cost: '120000.00', usefulLifeMonths: 36,
      interval: 'monthly', salvageValue: '1000.00', notes: 'Stored notes',
      ...(opts.heldStore ? { inServiceSource: undefined } : {}),
    } as Parameters<typeof createAsset>[2]),
  );
  return id;
}
const assetRow = async (id: string) =>
  (await sql<{ name: string; useful_life_months: number; in_service_on: string | null; in_service_source: string | null; needs_review: boolean }[]>`
    select name, useful_life_months, in_service_on::text as in_service_on, in_service_source, needs_review from fixed_assets where id = ${id}`)[0]!;

const TERMS = { name: 'Chest freezer', category: 'equipment', usefulLifeMonths: '36', interval: 'monthly', salvageValue: '1000.00', notes: 'Stored notes' };

describe('T689-S2 asset - one Edit asset button', () => {
  it(
    'ONE Edit button for the asset; its form carries the terms AND the in-service boxes; no "in-service date" record; Dispose stays its own. Mutants: the in-service EditableRecord comes back; the terms record comes back',
    async () => {
      const f = await fixture('a1');
      const id = await makeAsset(f);
      const html = await assetPageAs(f.admin, id);
      expect(editButtons(html)).toEqual(['Edit asset']);
      expect(html).not.toMatch(/in-service date/);
      const n = names(html);
      for (const want of ['name', 'category', 'usefulLifeMonths', 'interval', 'salvageValue', 'notes', 'mode', 'inServiceOn', 'reason']) {
        expect(n.has(want), `the one form carries ${want}`).toBe(true);
      }
      const forms = (html.match(/<form\b[\s\S]*?<\/form>/g) ?? []).filter((x) => x.includes('name="usefulLifeMonths"'));
      expect(forms).toHaveLength(1);
      expect(forms[0]).toContain('name="mode"');
      expect(html, 'Dispose stays its own section').toMatch(/Dispose/);
    },
  );
});

describe('T689-S2 asset - all or nothing', () => {
  it(
    'good terms + a refused in-service date (mode "a date" with no date): refused, the terms are NOT saved, the date control is named. Mutant: terms saved before the date is judged, in a separate transaction',
    async () => {
      const f = await fixture('a2a');
      const id = await makeAsset(f);
      const r = await saveAsset(f.admin, { assetId: id, ...TERMS, name: 'Renamed freezer', usefulLifeMonths: '48', mode: 'set', inServiceOn: '', reason: 'fix' });
      expect(r.error, 'a refusal').toBeTruthy();
      expect(['asset-in-service-on', 'asset-in-service-mode']).toContain(r.field);
      const row = await assetRow(id);
      expect(row.name, 'the rename is not saved').toBe('Chest freezer');
      expect(row.useful_life_months).toBe(36);
    },
  );

  it(
    'a good in-service date + refused terms (life "0x10"): refused, the date is NOT saved, the life control is named, typed values come back. Mutant: in-service applied first and kept',
    async () => {
      const f = await fixture('a2b');
      const id = await makeAsset(f);
      const before = await assetRow(id);
      const r = await saveAsset(f.admin, { assetId: id, ...TERMS, usefulLifeMonths: '0x10', mode: 'set', inServiceOn: '2026-02-01', reason: 'Corrected date' });
      expect(r.error).toMatch(/whole number/i);
      expect(r.field).toBe('asset-life');
      expect(r.typed?.fields).toMatchObject({ usefulLifeMonths: '0x10', mode: 'set', inServiceOn: '2026-02-01' });
      const row = await assetRow(id);
      expect(row.in_service_on).toBe(before.in_service_on);
      expect(row.in_service_source).toBe(before.in_service_source);
    },
  );

  it('a good save changes terms and the start together; a reason is required only when the start changes', async () => {
    const f = await fixture('a2c');
    const id = await makeAsset(f);
    const noReason = await saveAsset(f.admin, { assetId: id, ...TERMS, mode: 'set', inServiceOn: '2026-02-01', reason: '' });
    expect(noReason.error, 'a changed start needs a reason').toBeTruthy();
    expect(noReason.field).toBe('asset-reason');
    expect((await assetRow(id)).in_service_on).not.toBe('2026-02-01');
    const r = await saveAsset(f.admin, { assetId: id, ...TERMS, name: 'Renamed freezer', usefulLifeMonths: '48', mode: 'set', inServiceOn: '2026-02-01', reason: 'Corrected date' });
    expect(r.error).toBeUndefined();
    expect(r.ok).toBe('Saved: Name, Useful life, In service.');
    const row = await assetRow(id);
    expect(row).toMatchObject({ name: 'Renamed freezer', useful_life_months: 48, in_service_on: '2026-02-01', in_service_source: 'set' });
    // Terms only, start left as it is: no reason needed, the start is not touched.
    const terms = await saveAsset(f.admin, { assetId: id, ...TERMS, name: 'Renamed freezer', usefulLifeMonths: '48', notes: 'New notes', mode: 'set', inServiceOn: '2026-02-01', reason: '' });
    expect(terms.error).toBeUndefined();
    expect(terms.ok).toBe('Saved: Notes.');
    const again = await saveAsset(f.admin, { assetId: id, ...TERMS, name: 'Renamed freezer', usefulLifeMonths: '48', notes: 'New notes', mode: 'set', inServiceOn: '2026-02-01', reason: '' });
    expect(again.ok).toBe('Nothing to change.');
  });

  it(
    'a HELD asset (no start yet) saved with terms only is NOT put into service: the form is drawn with its stored start selected. Mutant: the select defaults to "acquired"',
    async () => {
      const f = await fixture('a2d', { openingDate: null });
      const { createAsset } = await import('@shareat/domain');
      const { withOrgPrincipal } = await import('../../src/app/fixed-assets/lib');
      const { id } = await withOrgPrincipal(f.orgId, (tx) =>
        createAsset(tx, f.admin, {
          storeId: f.storeId, name: 'Held oven', category: 'equipment', acquiredOn: '2026-01-15', cost: '50000.00', usefulLifeMonths: 24,
          interval: 'monthly', inServiceSource: 'store_opening',
        } as Parameters<typeof createAsset>[2]),
      );
      expect((await assetRow(id)).in_service_on, 'precondition: held').toBeNull();
      const html = await assetPageAs(f.admin, id);
      expect(html, 'the stored start (when the store opens) is the selected one').toContain('<option value="store_opening" selected="">');
      const r = await saveAsset(f.admin, { assetId: id, name: 'Held oven', category: 'equipment', usefulLifeMonths: '30', interval: 'monthly', salvageValue: '0.00', notes: '', mode: 'store_opening', inServiceOn: '', reason: '' });
      expect(r.error).toBeUndefined();
      expect(r.ok).toBe('Saved: Useful life.');
      const row = await assetRow(id);
      expect(row.useful_life_months).toBe(30);
      expect(row.in_service_on, 'still held').toBeNull();
    },
  );
});

describe('T689-S2 asset - M2 a refusal AFTER a write rolls the write back; M1 stale form; L4 confirming a needs-review asset', () => {
  it(
    'terms are written (name), THEN the in-service date needs confirming and is refused: the rename is rolled back, the date control is named. Mutant: the refusal is swallowed inside the transaction (the rename commits)',
    async () => {
      const f = await fixture('a2m2');
      const { createAsset, runDepreciationAsSystem } = await import('@shareat/domain');
      const { withOrgPrincipal } = await import('../../src/app/fixed-assets/lib');
      const { id } = await withOrgPrincipal(f.orgId, (tx) =>
        createAsset(tx, f.admin, {
          storeId: f.storeId, name: 'Chest freezer', category: 'equipment', acquiredOn: '2026-03-15', cost: '24000.00', usefulLifeMonths: 24,
          interval: 'monthly', salvageValue: '0',
        } as Parameters<typeof createAsset>[2]),
      );
      await runDepreciationAsSystem(f.orgId, { through: '2026-10' });
      const before = await auditCount(f.orgId);
      const r = await saveAsset(f.admin, {
        assetId: id, name: 'Renamed freezer', category: 'equipment', usefulLifeMonths: '24', interval: 'monthly', salvageValue: '0', notes: '',
        o_name: 'Chest freezer', o_category: 'equipment', o_usefulLifeMonths: '24', o_interval: 'monthly', o_salvageValue: '0', o_notes: '',
        mode: 'set', inServiceOn: '2026-10-01', reason: 'Bought in October', o_mode: 'acquired', o_inServiceOn: '',
      });
      expect(r.error ?? r.confirm, 'a refusal that asks for confirmation').toBeTruthy();
      expect(r.ok).toBeUndefined();
      const row = await assetRow(id);
      expect(row.name, 'the rename written before the refusal was rolled back').toBe('Chest freezer');
      expect(await auditCount(f.orgId)).toBe(before);
    },
    120_000,
  );

  it(
    'a stale form: someone changed the notes after it opened; saving only the name keeps their notes; both changing the name is refused whole. Mutant: every posted field is written back',
    async () => {
      const f = await fixture('a2m1');
      const id = await makeAsset(f);
      const opened = { o_name: 'Chest freezer', o_category: 'equipment', o_usefulLifeMonths: '36', o_interval: 'monthly', o_salvageValue: '1000.00', o_notes: 'Stored notes', o_mode: 'acquired', o_inServiceOn: '' };
      await sql`update fixed_assets set notes = 'Their notes' where id = ${id}`;
      const r = await saveAsset(f.admin, { ...opened, assetId: id, ...TERMS, name: 'Renamed freezer', mode: 'acquired', inServiceOn: '', reason: '' });
      expect(r.error).toBeUndefined();
      expect(r.ok).toBe('Saved: Name.');
      const notes = async () => (await sql<{ notes: string }[]>`select notes from fixed_assets where id = ${id}`)[0]!.notes;
      expect(await notes()).toBe('Their notes');
      await sql`update fixed_assets set name = 'Third name' where id = ${id}`;
      const both = await saveAsset(f.admin, { ...opened, o_name: 'Renamed freezer', assetId: id, ...TERMS, name: 'Mine', usefulLifeMonths: '48', mode: 'acquired', inServiceOn: '', reason: '' });
      expect(both.error).toBe('Someone else changed this asset since you opened it — reopen and try again.');
      expect(both.field).toBe('asset-name');
      const row = await assetRow(id);
      expect(row.name).toBe('Third name');
      expect(row.useful_life_months, 'nothing saved').toBe(36);
    },
  );

  it(
    'L4: an asset marked needs-review, Save with no box changed, writes the confirmation and says "Terms confirmed." - never "Nothing to change." after a write. Mutant: message from the changed list only',
    async () => {
      const f = await fixture('a2l4');
      const id = await makeAsset(f);
      await sql`update fixed_assets set needs_review = true where id = ${id}`;
      const r = await saveAsset(f.admin, { assetId: id, ...TERMS, mode: 'acquired', inServiceOn: '', reason: '', o_name: 'Chest freezer', o_category: 'equipment', o_usefulLifeMonths: '36', o_interval: 'monthly', o_salvageValue: '1000.00', o_notes: 'Stored notes', o_mode: 'acquired', o_inServiceOn: '' });
      expect(r.error).toBeUndefined();
      expect(r.ok).toBe('Saved: Terms confirmed.');
      expect((await assetRow(id)).needs_review).toBe(false);
    },
  );
});

describe('T689-S2 asset - separate actions stay separate, capability on a direct POST', () => {
  it('Dispose keeps its own action (not part of the combined save)', () => {
    expect(typeof assetActions.disposeAssetAction).toBe('function');
    expect((assetActions as Record<string, unknown>)['saveAssetAction']).toBeTypeOf('function');
    expect((assetActions as Record<string, unknown>)['updateTermsAction'], 'the per-block action is gone').toBeUndefined();
    expect((assetActions as Record<string, unknown>)['setAssetInServiceAction'], 'the per-block action is gone').toBeUndefined();
  });

  it(
    'a manager POSTing a changed form, or an unchanged one, is refused and nothing is saved; the admin can. Mutant: no authorize in saveAsset',
    async () => {
      const f = await fixture('a5');
      const id = await makeAsset(f);
      const changed = await saveAsset(f.manager, { assetId: id, ...TERMS, name: 'Hacked', mode: 'set', inServiceOn: '2026-02-01', reason: 'x' });
      expect(changed.error).toBeTruthy();
      const unchanged = await saveAsset(f.manager, { assetId: id, ...TERMS });
      expect(unchanged.error, 'even an unchanged form is refused for a person without the right').toBeTruthy();
      expect(unchanged.ok).toBeUndefined();
      const row = await assetRow(id);
      expect(row.name).toBe('Chest freezer');
      const ok = await saveAsset(f.admin, { assetId: id, ...TERMS, name: 'Admin rename' });
      expect(ok.error).toBeUndefined();
      expect((await assetRow(id)).name).toBe('Admin rename');
    },
  );
});
