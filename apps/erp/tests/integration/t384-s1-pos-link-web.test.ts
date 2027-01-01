import { isTestDatabaseUrl } from '../../../../scripts/lib/test-db-name.mjs';
import { resolveAsyncTree } from '../helpers/resolve-async-tree';
import { redactDbUrl } from '../../../../tests/helpers/redact-db-url';
import { config } from 'dotenv';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import postgres from 'postgres';

/**
 * T-384 S1b (TESTER) - the POS link screen on the lock-and-edit pattern.
 * `docs/tasks/384-pos-link-tenders-and-width.md` Amendment A0 (L1-L7), S1 R2-R9, S1b W1-W8, Invariants I3.
 * Bible rows 288 (full width) and 289 (Edit/Save lock; commands keep their verb). DEF-611, DEF-612, DEF-617.
 *
 * Real Postgres + real domain; session, navigation, cookie jar and the Page shell doubled (harness: t384-s1b-min,
 * t382-s3-unlink-web). Only POS's payment-methods call is stubbed (`h.methods`; null = POS not answering).
 *
 *  W1 add form: "Add a tender", Kind blank + required, ends in "Save", not inside an EditableRecord  (R4, L4)
 *  W2 money-account selects offer only bank / e-wallet accounts, never a cash drawer                  (R6, DEF-611)
 *  W3 refusal / ok render ON the store's card, top banner only when no card matches                   (R7, DEF-612)
 *  W4 ok sentences name the tender                                                                    (R7)
 *  W5 the POS method -> tender -> account mapping table                                               (R9)
 *  W6 every tender is an EditableRecord: locked, one Edit, version outside the fieldset               (A0 L1, L6)
 *  W7 Kind is correctable in place from the form                                                      (R5)
 *  W8 a blank POS name clears the alias and the row then reads "No POS name"                          (R8)
 *  L  layout: no fixed widths, FormGrid used                                                          (rows 288, G3/G4/G7/G8)
 *  X  DEF-617: a refused save keeps the typed values and reopens the record in edit mode, never in the URL
 * Each test names its killing mutant. Several are green on HEAD by design (controls); the red ones say why.
 */
config({ path: '.env.local' });

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. See .env.example.');
if (!isTestDatabaseUrl(url)) {
  throw new Error(`Refusing to run against ${redactDbUrl(url)} - the database name must contain "_test".`);
}

const h = vi.hoisted(() => ({
  actor: null as null | { personId: string; orgId: string },
  /** POS's payment methods for the linked store; null = POS is not answering. */
  methods: null as string[] | null,
  /** Audit fix Y1: when > 0, the Nth and later posV1Repo.getTenderById calls run a failing query on the tx they were given. */
  failReadFrom: 0,
  readCalls: 0,
}));

vi.mock('next/navigation', async () => (await import('../helpers/flash-jar-core')).nextNavigationMock());
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('../../src/lib/session', () => ({
  requireActor: vi.fn(async () => h.actor),
  requireSession: vi.fn(async () => ({
    actor: h.actor, sessionId: 'session-1', credentialKind: 'pin' as const, storeId: null, expiresAt: new Date('2099-01-01'),
  })),
}));
vi.mock('@/lib/constraint-messages', async () => await import('../../src/lib/constraint-messages'));
vi.mock('@/components/shell/Page', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), Page: ({ children }: { children: unknown }) => children }));
// T-389 S1: a pass-through that records the props every EditableRecord is rendered with, so a test can see what the
// page handed it as `typed` (the server never draws typed values; the browser applies them, R3).
const seen = vi.hoisted(() => ({ records: [] as Array<Record<string, unknown>> }));
vi.mock('@/components/forms', async (orig) => {
  const real = await orig<typeof import('@/components/forms')>();
  const { createElement } = await import('react');
  return {
    ...real,
    EditableRecord: (p: Record<string, unknown>) => {
      seen.records.push(p);
      return createElement(real.EditableRecord as never, p as never);
    },
  };
});
vi.mock('@shareat/db', async (orig) => {
  const real = await orig<typeof import('@shareat/db')>();
  return {
    ...real,
    posV1Repo: {
      ...real.posV1Repo,
      getTenderById: async (...a: Parameters<typeof real.posV1Repo.getTenderById>) => {
        h.readCalls += 1;
        if (h.failReadFrom > 0 && h.readCalls >= h.failReadFrom) {
          // A failed statement on the caller's transaction: Postgres aborts it, whatever the caller then does with the error.
          await (a[0] as { execute: (q: unknown) => Promise<unknown> }).execute((await import('drizzle-orm')).sql`select 1/0`);
        }
        return real.posV1Repo.getTenderById(...a);
      },
    },
  };
});
vi.mock('@shareat/domain', async (orig) => {
  const real = await orig<typeof import('@shareat/domain')>();
  return {
    ...real,
    fetchPosV1PaymentMethods: async () => {
      if (h.methods === null) throw new Error('POS is not answering');
      return h.methods;
    },
  };
});

import * as D from '@shareat/domain';
import { closeDb, transaction, APP_ROLE, type Tx } from '@shareat/db';
import { sql as dsql } from 'drizzle-orm';
import { s6Fixture } from '../../../../packages/domain/tests/integration/_fixtures/pos-s6';
import PosLinkSettingsPage from '../../src/app/settings/pos-link/page';
import { FLASH_COOKIE, captureRedirect, currentJar, outcomeOf, pageParamsOf, resetJar, seedSearch } from '../helpers/flash-jar';
import { insertTenderRaw } from '../../../../packages/db/tests/integration/_fixtures/t629-tender';
import { uniqueStamp } from '../../../../tests/helpers/unique-id';

const sql = postgres(url, { max: 6 });
afterAll(async () => {
  await closeDb();
  await sql.end({ timeout: 5 });
});

const STALE = 'This tender was changed after this page was opened. The page now shows what is saved. Check it and save again.';
const NEED_ACCOUNT = 'QRPH needs the money account it pays into at this store.';
const POS_METHODS = ['Bank Transfer', 'Cash', 'Gcash', 'QRPH'];

async function asOrg<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return transaction(async (tx) => {
    await tx.execute(dsql.raw(`set local role ${APP_ROLE}`));
    await tx.execute(dsql`select set_config('app.principal_kind', 'staff', true)`);
    await tx.execute(dsql`select set_config('app.org_id', ${orgId}, true)`);
    return fn(tx);
  });
}

let seq = 0;
const code = (p: string) => `${p}-${uniqueStamp()}-${++seq}`;

/**
 * Org with THREE stores:
 *  - Lipa   (s6Fixture): LINKED. Cash (cash), GCash (wallet -> "GCash - Lipa", alias GCash) + a cash drawer account,
 *           BPI (bank), and two more wallets: Bank Transfer and QRPH, both -> BPI (D4: BPI shared by two).
 *  - Other  : NOT linked, with the same four tenders on its own accounts.
 *  - Bare   : NOT linked, only a cash drawer account (no bank or e-wallet account at all).
 */
async function fixture(hint: string) {
  const base = await s6Fixture(sql, `t384s1w-${hint}`);
  const [p] = await sql<{ id: string }[]>`insert into persons (org_id, display_name) values (${base.orgId}, 'Super') returning id`;
  await sql`insert into person_roles (person_id, org_id, role) values (${p!.id}, ${base.orgId}, 'super_admin')`;
  await sql`insert into person_store_scope (person_id, store_id) values (${p!.id}, ${base.storeId})`;
  const superAdmin = { personId: p!.id, orgId: base.orgId };

  const acct = async (storeId: string, name: string, instrument: 'cash' | 'bank' | 'ewallet', custodian: 'cashier' | 'office' | 'staff', gl: string) =>
    (await sql<{ id: string }[]>`
      insert into money_accounts (org_id, store_id, name, instrument, gl_account_code, custodian)
      values (${base.orgId}, ${storeId}, ${name}, ${instrument}, ${gl}, ${custodian}) returning id`)[0]!.id;
  const tender = (storeId: string, name: string, kind: 'cash' | 'wallet', accountId: string | null, alias: string | null) =>
    insertTenderRaw(sql, { orgId: base.orgId, storeId, name, kind, moneyAccountId: accountId, posV1Alias: alias });

  const drawer = await acct(base.storeId, 'Cashier drawer', 'cash', 'cashier', '1110');
  const bpi = await acct(base.storeId, 'BPI', 'bank', 'office', '1120');
  const bankTender = await tender(base.storeId, 'Bank Transfer', 'wallet', bpi, 'Bank Transfer');
  const qrTender = await tender(base.storeId, 'QRPH', 'wallet', bpi, 'QRPH');

  const mkStore = async (name: string) =>
    (await sql<{ id: string }[]>`insert into stores (org_id, code, name) values (${base.orgId}, ${code('st')}, ${name}) returning id`)[0]!.id;
  const otherId = await mkStore('Other');
  const otherBpi = await acct(otherId, 'BPI Other', 'bank', 'office', '1120');
  const otherGcash = await acct(otherId, 'GCash Other', 'ewallet', 'cashier', '1140');
  await tender(otherId, 'Cash', 'cash', null, 'Cash');
  await tender(otherId, 'Gcash', 'wallet', otherGcash, 'Gcash');
  await tender(otherId, 'Bank Transfer', 'wallet', otherBpi, 'Bank Transfer');
  await tender(otherId, 'QRPH', 'wallet', otherBpi, 'QRPH');
  const bareId = await mkStore('Bare');
  await acct(bareId, 'Bare drawer', 'cash', 'cashier', '1110');
  // Creating a store seeds "Cashier online" / "Office online" (ewallet): retire them (through the domain) so Bare has no
  // bank or e-wallet account and the empty state is reachable.
  const seeded = await sql<{ id: string }[]>`select id from money_accounts where store_id = ${bareId} and instrument <> 'cash' and is_active`;
  // The domain refuses to retire a foundation account while the store trades, so the store is paused around the retire.
  await sql`update stores set is_active = false where id = ${bareId}`;
  for (const a of seeded) await asOrg(base.orgId, (tx) => D.retireMoneyAccount(tx, superAdmin, { moneyAccountId: a.id }));
  await sql`update stores set is_active = true where id = ${bareId}`;

  return { ...base, superAdmin, drawer, bpi, bankTender, qrTender, otherId, bareId };
}
type F = Awaited<ReturnType<typeof fixture>>;

async function repoVersion(tenderId: string): Promise<string> {
  const [r] = await sql<{ v: string }[]>`select (extract(epoch from coalesce(updated_at, created_at)) * 1000000)::bigint::text as v from tenders where id = ${tenderId}`;
  return r!.v;
}
const tenderRow = async (id: string) =>
  (await sql<{ name: string; kind: string; money_account_id: string | null; pos_v1_alias: string | null; is_active: boolean }[]>`
    select name, kind, money_account_id, pos_v1_alias, is_active from tenders where id = ${id}`)[0]!;
const optionIdOf = async (orgId: string, name: string) =>
  (await sql<{ id: string }[]>`select id from payment_options where org_id = ${orgId} and name = ${name}`)[0]!.id;
const tenderCount = async (storeId: string) =>
  Number((await sql<{ n: string }[]>`select count(*)::text as n from tenders where store_id = ${storeId}`)[0]!.n);

const plain = (html: string): string =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, "'").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&gt;/g, '>').replace(/&lt;/g, '<')
    .replace(/\s+/g, ' ')
    .trim();

async function render(f: F, params: Record<string, string> = {}, methods: string[] | null = null): Promise<string> {
  h.actor = f.superAdmin;
  h.methods = methods;
  seen.records = [];
  const el = await PosLinkSettingsPage({ searchParams: Promise.resolve(params) });
  return renderToStaticMarkup((await resolveAsyncTree(el as never)) as never);
}

/** The markup of one store's card: from its <details id="store-ID"> to the next card (or the end). */
function cardOf(html: string, storeId: string): string {
  const start = html.indexOf(`<details id="store-${storeId}"`);
  if (start < 0) return '';
  const next = html.indexOf('<details id="store-', start + 10);
  return html.slice(start, next < 0 ? undefined : next);
}
const hiddenValue = (body: string, n: string): string | undefined => {
  for (const m of body.matchAll(/<input\b[^>]*>/g)) {
    const tag = m[0];
    if (!/type="hidden"/.test(tag) || !new RegExp(`name="${n}"`).test(tag)) continue;
    return /value="([^"]*)"/.exec(tag)?.[1];
  }
  return undefined;
};
/** The tender's own record form: the <form> carrying its tenderId and no isActive (not the Retire / Restore form). */
function recordForm(card: string, tenderId: string): string | undefined {
  for (const chunk of card.split('<form').slice(1)) {
    const body = chunk.split('</form>')[0]!;
    if (hiddenValue(body, 'tenderId') === tenderId && hiddenValue(body, 'isActive') === undefined) return body;
  }
  return undefined;
}
/** T-629: a store's OFF row for one option: its "Switch on" dialog form (carries the option id), or undefined. */
function switchOnForm(card: string, paymentOptionId: string): string | undefined {
  for (const chunk of card.split('<form').slice(1)) {
    const body = chunk.split('</form>')[0]!;
    if (hiddenValue(body, 'paymentOptionId') === paymentOptionId && !/Retire payment option/.test(body)) return body;
  }
  return undefined;
}
const selectOf = (markup: string, name: string): string | null =>
  new RegExp(`<select\\b[^>]*\\bname="${name}"[^>]*>[\\s\\S]*?</select>`).exec(markup)?.[0] ?? null;
const formWith = (card: string, fieldName: string): string | undefined =>
  card.split('<form').slice(1).map((c) => c.split('</form>')[0]!).find((b) => new RegExp(`name="${fieldName}"`).test(b));

type ActionFn = (fd: FormData) => Promise<void>;
type Acts = Record<'switchOnPaymentOptionAction' | 'updateTenderAction' | 'setTenderActiveAction' | 'createPaymentOptionAction' | 'updatePaymentOptionAction' | 'setPaymentOptionStatusAction', ActionFn>;
async function act(name: keyof Acts, who: F['superAdmin'], fields: Record<string, string>) {
  resetJar();
  h.actor = who;
  const mod = (await import('../../src/app/settings/pos-link/actions')) as unknown as Acts;
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  const signal = await captureRedirect(() => mod[name](fd));
  return { signal, outcome: outcomeOf(signal) };
}

const PAGE_SRC = readFileSync(resolve(__dirname, '..', '..', 'src', 'app', 'settings', 'pos-link', 'page.tsx'), 'utf8');

beforeAll(async () => {
  await import('../../src/app/settings/pos-link/actions');
}, 120_000);

// ---------------------------------------------------------------------------------------------------------------
describe('W1 - a store switches the master options on (T-629)', () => {
  it('W1a: there is no free-typed "Add a tender" form; every active option is a row, ON as a record or OFF with a Switch on button', async () => {
    const f = await fixture('w1a');
    const card = cardOf(await render(f), f.bareId);
    expect(plain(card)).not.toMatch(/Add a tender|Add tender/);
    expect(plain(card)).toContain('Payment options at this store');
    for (const name of ['Cash', 'GCash', 'Bank Transfer', 'QRPH']) {
      expect(plain(card), `${name} is an OFF row at the bare store`).toMatch(new RegExp(`${name}\\s+(?:Cash|Paid to an account)\\s+Off(?![A-Za-z])`));
      expect(switchOnForm(card, await optionIdOf(f.orgId, name)), `${name} has a Switch on form`).toBeDefined();
    }
    // the Lipa store has them ON: records, no Switch on form for an ON option
    const lipa = cardOf(await render(f), f.storeId);
    expect(switchOnForm(lipa, await optionIdOf(f.orgId, 'QRPH'))).toBeUndefined();
    expect(lipa).toMatch(/aria-label="Edit QRPH"/);
    // Mutant: keep the old add form in TendersSection -> "Add a tender" shows, red.
  });

  it('W1b: the master list is above the stores, with + Add payment option: Kind starts blank, is required, and offers Cash and Paid to an account (an org may hold several cash options)', async () => {
    const f = await fixture('w1b');
    const html = await render(f);
    expect(html.indexOf('id="payment-options"'), 'the master section comes before the first store card').toBeGreaterThanOrEqual(0);
    expect(html.indexOf('id="payment-options"')).toBeLessThan(html.indexOf('<details id="store-'));
    const master = html.slice(html.indexOf('id="payment-options"'), html.indexOf('<details id="store-'));
    expect(plain(master)).toContain('Payment option');
    const sel = selectOf(master, 'kind')!;
    expect(sel, 'a kind select').not.toBeNull();
    expect(sel).toMatch(/<select\b[^>]*\brequired/);
    expect(/<option\b[^>]*>/.exec(sel)![0]).toMatch(/value=""/);
    expect(sel, 'Cash is offered even though a cash option exists (Cash and Collected)').toMatch(/value="cash"/);
    expect(plain(master)).toMatch(/Bank Transfer\s*Paid to an account\s*2(?!\d)/);
    expect(plain(master), 'the badge counts the options a store has switched on, not every option').toMatch(/\d+ of \d+ used at a store/);
    // Mutant: drop the Cash option from the add form -> no value="cash", red.
  });

  it('W1c: switching on a WALLET asks for the money account (a blank is refused by the domain, bank and e-wallet accounts only); a CASH option asks only for the POS name', async () => {
    const f = await fixture('w1c');
    const card = cardOf(await render(f), f.bareId);
    const wallet = switchOnForm(card, await optionIdOf(f.orgId, 'QRPH'))!;
    expect(wallet).toMatch(/<select\b[^>]*\bname="moneyAccountId"/);
    expect(wallet, 'the placeholder is the selected, disabled option').toMatch(/<option value="" disabled="" selected="">Choose the account it pays into/);
    expect(wallet, 'an add dialog ends in Save (L4)').toMatch(/<button[^>]*type="submit"[^>]*(?:aria-label="Save"[^>]*>|>(?:\s*<[^>]+>)*\s*Save\s*(?:<[^>]+>\s*)*<\/button>)/); // T-589 B4a / T-691: a primary Save carries its word, a secondary one is an icon named by aria-label
    const cash = switchOnForm(card, await optionIdOf(f.orgId, 'Cash'))!;
    expect(cash).not.toMatch(/name="moneyAccountId"/);
    expect(cash).toMatch(/name="posV1Alias"/);
    const lipa = cardOf(await render(f), f.storeId);
    // an OFF wallet at a store with accounts offers BPI, never the drawer
    await sql`update tenders set is_active = false, updated_at = now() where id = ${f.qrTender}`;
    const off = switchOnForm(cardOf(await render(f), f.storeId), await optionIdOf(f.orgId, 'QRPH'))!;
    expect(plain(selectOf(off, 'moneyAccountId') ?? '')).toContain('BPI');
    expect(plain(selectOf(off, 'moneyAccountId') ?? '')).not.toContain('Cashier drawer');
    expect(lipa).toBeTruthy();
  });

  it('W1d (control): switchOnPaymentOptionAction for a wallet with no account is refused with the domain sentence, creates no row, and lands on the store card', async () => {
    const f = await fixture('w1d');
    const before = await tenderCount(f.bareId);
    const r = await act('switchOnPaymentOptionAction', f.superAdmin, { storeId: f.bareId, paymentOptionId: await optionIdOf(f.orgId, 'QRPH'), moneyAccountId: '', posV1Alias: 'QRPH' });
    expect(r.outcome.flash.error).toBe(NEED_ACCOUNT);
    expect(r.outcome.flash.ok).toBeUndefined();
    expect(await tenderCount(f.bareId)).toBe(before);
    expect(r.signal.url, 'the refusal lands on the store card (R7)').toMatch(new RegExp(`#store-${f.bareId}$`));
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('W2 - only accounts a wallet can use (R6, DEF-611)', () => {
  it('W2a: every money-account select on the card lists BPI and never the cash drawer', async () => {
    const f = await fixture('w2a');
    const card = cardOf(await render(f), f.storeId);
    const selects = [...card.matchAll(/<select\b[^>]*\bname="moneyAccountId"[^>]*>[\s\S]*?<\/select>/g)].map((m) => m[0]);
    expect(selects.length, 'the card has money-account selects (its records at least)').toBeGreaterThan(0);
    for (const s of selects) {
      expect(plain(s), 'a cash drawer is not a wallet account').not.toContain('Cashier drawer');
    }
    expect(plain(selects.join(' ')), 'the records offer the bank account').toContain('BPI');
    // Red on HEAD: `listMoneyAccounts` is unfiltered, so "Cashier drawer" is offered. Mutant: drop the instrument filter -> red.
  });

  it('W2b: the label reads "Money account" with the sharing hint', async () => {
    const f = await fixture('w2b');
    const lipa = cardOf(await render(f), f.storeId);
    const text = plain(recordForm(lipa, f.qrTender)!);
    expect(text).toContain('Money account');
    expect(text).toContain('Two options may pay into the same account');
    expect(plain(recordForm(lipa, f.cashTenderId)!), 'a cash record has no money account field').not.toContain('Money account');
  });

  it('W2c: a store with no bank or e-wallet account says so and links to /money-accounts', async () => {
    const f = await fixture('w2c');
    const card = cardOf(await render(f), f.bareId);
    expect(plain(card)).toContain('Bare has no bank or e-wallet account yet. Add one under Money accounts first.');
    expect(card).toMatch(/<a\b[^>]*href="\/money-accounts"/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('W3 - feedback lands on the store card (R7, DEF-612)', () => {
  const head = (html: string) => plain(html.slice(0, html.indexOf('<details id="store-')));

  it("W3a: an error for store A renders inside A's card with role=alert, not at the top and not on another card", async () => {
    const f = await fixture('w3a');
    const sentence = 'A wallet tender needs the money account it pays into.';
    const params = await seedSearch({ store: f.storeId, error: sentence });
    const html = await render(f, params);
    const card = cardOf(html, f.storeId);
    expect(plain(card)).toContain(sentence);
    expect(card).toMatch(/role="alert"/);
    expect(plain(cardOf(html, f.otherId)), "not on another store's card").not.toContain(sentence);
    expect(head(html), 'no top banner when a card matches').not.toContain(sentence);
    // Red on HEAD: the sentence is in the top banner only. Mutant: render it in both places -> the head leg is red.
  });

  it("W3b: an ok for store A renders inside A's card with role=status", async () => {
    const f = await fixture('w3b');
    const params = await seedSearch({ store: f.storeId, ok: 'Gcash saved.' });
    const html = await render(f, params);
    const card = cardOf(html, f.storeId);
    expect(plain(card)).toContain('Gcash saved.');
    expect(card).toMatch(/role="status"/);
    expect(head(html)).not.toContain('Gcash saved.');
  });

  it('W3c (control, green on HEAD): an error with no matching store still shows in the top banner', async () => {
    const f = await fixture('w3c');
    const sentence = 'Something general went wrong.';
    const html = await render(f, await seedSearch({ error: sentence }));
    expect(head(html)).toContain(sentence);
    expect(plain(cardOf(html, f.storeId))).not.toContain(sentence);
  });

  it('W3d (control, green on HEAD): a refused create redirects to #store-<that store>, with no typed value in the URL', async () => {
    const f = await fixture('w3d');
    const r = await act('switchOnPaymentOptionAction', f.superAdmin, { storeId: f.bareId, paymentOptionId: await optionIdOf(f.orgId, 'QRPH'), posV1Alias: 'TypedQrAlias' });
    expect(r.signal.url.endsWith(`#store-${f.bareId}`)).toBe(true);
    expect(r.signal.url, 'I3: no typed value in the URL').not.toContain('TypedQrAlias');
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('W4 - every ok sentence names the tender (R7)', () => {
  it('W4: "Maya switched on.", "<name> saved.", "<name> switched off.", "<name> switched on." (the name is the option\'s, read back from the saved row)', async () => {
    const f = await fixture('w4');
    await sql`insert into payment_options (org_id, name, kind, sort_order) values (${f.orgId}, 'Maya', 'wallet', 90)`;
    const add = await act('switchOnPaymentOptionAction', f.superAdmin, {
      storeId: f.storeId, paymentOptionId: await optionIdOf(f.orgId, 'Maya'), moneyAccountId: f.bpi, posV1Alias: 'Maya',
    });
    expect(add.outcome.flash.error).toBeUndefined();
    expect(add.outcome.flash.ok).toBe('Maya switched on.');

    const v0 = await repoVersion(f.bankTender);
    const saved = await act('updateTenderAction', f.superAdmin, {
      storeId: f.storeId, tenderId: f.bankTender, version: v0, name: 'Hacked', kind: 'cash', moneyAccountId: f.bpi, posV1Alias: 'Bank Xfer',
    });
    expect(saved.outcome.flash.ok, 'the name is read back from the saved row (the option\'s), not trusted from the form').toBe('Bank Transfer saved.');
    expect((await tenderRow(f.bankTender)).name).toBe('Bank Transfer');

    const v1 = await repoVersion(f.bankTender);
    // T-412: switching a tender off asks for its name; switching on needs none.
    const ret = await act('setTenderActiveAction', f.superAdmin, { storeId: f.storeId, tenderId: f.bankTender, version: v1, isActive: 'false', confirmName: 'Bank Transfer' });
    expect(ret.outcome.flash.ok).toBe('Bank Transfer switched off.');
    const v2 = await repoVersion(f.bankTender);
    const res = await act('setTenderActiveAction', f.superAdmin, { storeId: f.storeId, tenderId: f.bankTender, version: v2, isActive: 'true' });
    expect(res.outcome.flash.ok).toBe('Bank Transfer switched on.');
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe("W5 - how POS's payment methods land (R9)", () => {
  const rowsOf = (card: string): string[][] => {
    const table = /<table\b[\s\S]*?<\/table>/.exec(card)?.[0] ?? '';
    return table
      .split('<tr')
      .slice(1)
      .filter((r) => /<td/.test(r))
      .map((r) => [...r.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map((m) => plain(m[1]!)));
  };

  it('W5a: linked, POS lists Bank Transfer, Cash, Gcash, QRPH -> 4 rows, each Mapped, with tender and account (BPI twice)', async () => {
    const f = await fixture('w5a');
    const card = cardOf(await render(f, {}, POS_METHODS), f.storeId);
    expect(plain(card)).toContain('POS method');
    const rows = rowsOf(card).map((r) => r.join(' | '));
    expect(rows).toHaveLength(4);
    for (const r of rows) {
      expect(r).toMatch(/\bMapped\b/);
      expect(r, 'no row is Not mapped').not.toMatch(/Not mapped/);
    }
    expect(rows.find((r) => r.startsWith('Gcash')), 'matched regardless of case: POS "Gcash" -> tender "GCash"').toMatch(/GCash.*GCash - Lipa/);
    expect(rows.filter((r) => r.includes('BPI')), 'BPI shared by Bank Transfer and QRPH').toHaveLength(2);
    // Red on HEAD: no table.
  });

  it("W5b: QRPH's POS name blank -> the QRPH row reads Not mapped and says days cannot be imported", async () => {
    const f = await fixture('w5b');
    await sql`update tenders set pos_v1_alias = null where id = ${f.qrTender}`;
    const rows = rowsOf(cardOf(await render(f, {}, POS_METHODS), f.storeId)).map((r) => r.join(' | '));
    const qr = rows.find((r) => r.startsWith('QRPH'));
    expect(qr, 'POS still lists QRPH, so it still has a row').toBeDefined();
    expect(qr!).toContain('Not mapped');
    expect(qr!).toContain('days that use it cannot be imported');
    expect(rows.filter((r) => /\bMapped\b/.test(r) && !/Not mapped/.test(r))).toHaveLength(3);
  });

  it('W5c: not linked -> one row per active tender, plus the note', async () => {
    const f = await fixture('w5c');
    const card = cardOf(await render(f, {}, POS_METHODS), f.otherId);
    expect(rowsOf(card)).toHaveLength(4);
    expect(plain(card)).toContain("POS's payment methods are listed here once Other is linked.");
    // WO-36: the how-to sits in the (!) circle beside the heading.
    expect(plain(card)).toContain("Make each tender's POS name exactly what POS shows.");
  });

  it('W5d: the old amber "POS methods not mapped yet" box is gone (the status column replaces it)', async () => {
    const f = await fixture('w5d');
    await sql`update tenders set pos_v1_alias = null where id = ${f.qrTender}`;
    expect(plain(cardOf(await render(f, {}, POS_METHODS), f.storeId))).not.toContain('POS methods not mapped yet');
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('W6 - every tender is an EditableRecord (A0 L1, L2, L6)', () => {
  it('W6a: each active tender: fieldset disabled around its fields, one Edit button, no visible Save, no Retire while locked', async () => {
    const f = await fixture('w6a');
    const card = cardOf(await render(f), f.storeId);
    for (const [id, label] of [[f.cashTenderId, 'Cash'], [f.walletTenderId, 'GCash'], [f.bankTender, 'Bank Transfer'], [f.qrTender, 'QRPH']] as const) {
      const form = recordForm(card, id);
      expect(form, `${label} has its own record form`).toBeDefined();
      expect(form!, `${label}: truly disabled, not just styled`).toContain('<fieldset disabled');
      // T-448: the Edit icon button sits beside the record's form (which is inside a closed dialog), so count it in the card.
      expect(card.match(new RegExp(`<button[^>]*aria-label="Edit ${label}"`, 'g')) ?? [], `${label}: exactly one Edit button`).toHaveLength(1);
      expect(form!, `${label}: no Save while locked`).not.toMatch(/<button[^>]*type="submit"/);
      expect(plain(form!)).not.toContain('Retire');
    }
    // Red on HEAD: no fieldset, a live Save button, no Edit. Mutant: render the tender form bare -> red.
  });

  it("W6b: the hidden version equals the repo's and sits OUTSIDE the fieldset (a disabled input would not post)", async () => {
    const f = await fixture('w6b');
    const card = cardOf(await render(f), f.storeId);
    for (const id of [f.cashTenderId, f.walletTenderId, f.bankTender, f.qrTender]) {
      const form = recordForm(card, id)!;
      expect(form).toBeDefined();
      const field = form.indexOf('<fieldset');
      const ver = form.search(/<input[^>]*name="version"/);
      expect(field, 'the record is in a fieldset').toBeGreaterThanOrEqual(0);
      expect(ver, 'a version input').toBeGreaterThanOrEqual(0);
      expect(ver, 'the version input comes before the fieldset').toBeLessThan(field);
      expect(form.slice(field), 'and not inside it').not.toMatch(/name="version"/);
      expect(hiddenValue(form, 'version')).toBe(await repoVersion(id));
      expect(hiddenValue(form, 'storeId')).toBe(f.storeId);
    }
  });

  it('W6c: the page wires updateTenderAction through EditableRecord with Retire as its `extra` (source)', () => {
    expect(PAGE_SRC).toMatch(/from ['"]@\/components\/forms['"]|from ['"]@\/components\/forms\/EditableRecord['"]/);
    expect(PAGE_SRC).toMatch(/<EditableRecord[\s\S]{0,600}action=\{updateTenderAction\}/);
    expect(PAGE_SRC, 'Retire is an extra of the record (shown only while editing)').toMatch(/extra=\{[\s\S]{0,900}setTenderActiveAction/);
    expect(PAGE_SRC).toMatch(/Retire/);
    expect(PAGE_SRC, 'the version rides in `hidden` (L6)').toMatch(/hidden=\{\{[^}]*version/);
    expect(PAGE_SRC, 'keyed id:version so a changed row remounts from the database (R2)').toMatch(/key=\{`\$\{[a-zA-Z.]*id\}:\$\{[a-zA-Z.]*version\}`\}/);
  });

  it("W6d: the store's link form is an EditableRecord once linked; an unlinked store's is an add form ending in Save", async () => {
    const f = await fixture('w6d');
    const html = await render(f);
    const linkForm = formWith(cardOf(html, f.storeId), 'posTaxType');
    expect(linkForm, 'the link form is present').toBeDefined();
    expect(linkForm!, 'linked: locked').toContain('<fieldset disabled');
    // T-448: the Edit icon button is beside the form, labelled with the store's name.
    expect(cardOf(html, f.storeId)).toMatch(/<button[^>]*aria-label="Edit Lipa"/);
    const addLink = formWith(cardOf(html, f.otherId), 'posTaxType');
    expect(addLink, 'the unlinked store still shows its link form').toBeDefined();
    expect(addLink!).not.toContain('<fieldset disabled');
    expect(addLink!, 'L4: ends in Save').toMatch(/<button[^>]*type="submit"[^>]*(?:aria-label="Save"[^>]*>|>(?:\s*<[^>]+>)*\s*Save\s*(?:<[^>]+>\s*)*<\/button>)/);
    expect(plain(addLink!)).not.toMatch(/Link store|Save link/);
  });

  it('W6e (T-629): a switched-off tender is an OFF row with Switch on (no "Retired tenders" block); the dialog keeps its money account', async () => {
    const f = await fixture('w6e');
    await sql`update tenders set is_active = false, updated_at = now() where id = ${f.qrTender}`;
    const card = cardOf(await render(f), f.storeId);
    expect(plain(card)).not.toMatch(/Retired tenders/);
    expect(plain(card)).toMatch(/QRPH\s+Paid to an account\s+Off(?![A-Za-z])/);
    const form = switchOnForm(card, await optionIdOf(f.orgId, 'QRPH'))!;
    expect(form).toBeDefined();
    expect(selectOf(form, 'moneyAccountId')!, 'the old account is preselected').toMatch(new RegExp(`<option[^>]*value="${f.bpi}"[^>]*selected`));
    expect(card, 'the off one has no Edit, only Switch on').not.toContain('aria-label="Edit QRPH"');
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('W7 - a store edits only its own side of a tender (T-629: name and kind are the option\'s)', () => {
  it('W7a: the record form shows Money account (wallets) and POS name inside the fieldset, and no Name or Kind', async () => {
    const f = await fixture('w7a');
    const card = cardOf(await render(f), f.storeId);
    const wallet = recordForm(card, f.qrTender)!;
    const inside = wallet.slice(wallet.indexOf('<fieldset'));
    expect(wallet.indexOf('<fieldset'), 'the fields are in a fieldset').toBeGreaterThanOrEqual(0);
    for (const n of ['moneyAccountId', 'posV1Alias']) expect(inside, `${n} is in the fieldset`).toMatch(new RegExp(`name="${n}"`));
    for (const n of ['name', 'kind']) expect(inside, `${n} is not editable here`).not.toMatch(new RegExp(`name="${n}"`));
    const accts = plain(selectOf(inside, 'moneyAccountId') ?? '');
    expect(accts).toContain('BPI');
    expect(accts).not.toContain('Cashier drawer');
    const cash = recordForm(card, f.cashTenderId)!;
    expect(cash.slice(cash.indexOf('<fieldset'))).not.toMatch(/name="moneyAccountId"/);
  });

  it('W7b (control): a money account sent for a CASH tender is refused in words; the row is unchanged', async () => {
    const f = await fixture('w7b');
    const r = await act('updateTenderAction', f.superAdmin, {
      storeId: f.storeId, tenderId: f.cashTenderId, version: await repoVersion(f.cashTenderId), moneyAccountId: f.bpi, posV1Alias: 'Cash',
    });
    expect(r.outcome.flash.error).toBe('A cash tender has no money account.');
    const row = await tenderRow(f.cashTenderId);
    expect(row.kind).toBe('cash');
    expect(row.money_account_id).toBeNull();
  });

  it('W7c (control): a name or kind posted with the form is ignored; the wallet moves to the new account and stays a wallet with the option\'s name', async () => {
    const f = await fixture('w7c');
    const before = await tenderRow(f.bankTender);
    const r = await act('updateTenderAction', f.superAdmin, {
      storeId: f.storeId, tenderId: f.walletTenderId, version: await repoVersion(f.walletTenderId), name: 'Hacked', kind: 'cash', moneyAccountId: f.bpi, posV1Alias: 'GCash',
    });
    expect(r.outcome.flash.error).toBeUndefined();
    const row = await tenderRow(f.walletTenderId);
    expect(row).toMatchObject({ name: 'GCash', kind: 'wallet', money_account_id: f.bpi });
    expect(before.name).toBe('Bank Transfer');
  });

  it("W7d (control): a stale version is refused in the domain's words and the row is unchanged", async () => {
    const f = await fixture('w7d');
    const v = await repoVersion(f.cashTenderId);
    await act('updateTenderAction', f.superAdmin, { storeId: f.storeId, tenderId: f.cashTenderId, version: v, posV1Alias: 'Cash A' });
    const stale = await act('updateTenderAction', f.superAdmin, { storeId: f.storeId, tenderId: f.cashTenderId, version: v, posV1Alias: 'Cash B' });
    expect(stale.outcome.flash.error).toBe(STALE);
    expect((await tenderRow(f.cashTenderId)).pos_v1_alias).toBe('Cash A');
    // Mutant: the action omits expectedVersion -> the second save lands, red.
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('W8 - a blank POS name clears the alias (R8)', () => {
  it('W8: Save with a blank POS name clears it, and the mapping row then reads "No POS name"; the field says so', async () => {
    const f = await fixture('w8');
    const r = await act('updateTenderAction', f.superAdmin, {
      storeId: f.storeId, tenderId: f.qrTender, version: await repoVersion(f.qrTender), moneyAccountId: f.bpi, posV1Alias: '',
    });
    expect(r.outcome.flash.error).toBeUndefined();
    expect((await tenderRow(f.qrTender)).pos_v1_alias).toBeNull();
    const card = cardOf(await render(f, {}, ['Bank Transfer', 'Cash', 'Gcash']), f.storeId);
    expect(plain(card)).toContain('No POS name');
    expect(plain(recordForm(card, f.qrTender)!), "the field's hint explains blank").toMatch(/blank/i);
    // Red on HEAD: no mapping table, so "No POS name" is nowhere.
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('L - full width, FormGrid (bible row 288; guards G3 / G4 / G7 / G8)', () => {
  it('L1: no fixed width on a control, no max-w cap, FormGrid and Field used (source)', () => {
    expect(PAGE_SRC, 'fixed widths (w-40, max-w-sm, max-w-md ...)').not.toMatch(/\b(?:w-(?:\d+|\[[^\]]+\])|max-w-(?:xs|sm|md|lg|xl|\d?xl|\[[^\]]+\]))\b/);
    expect(PAGE_SRC).toMatch(/\bFormGrid\b/);
    expect(PAGE_SRC).toMatch(/<Field\b/);
  });
  it('L2: the page asks for no narrow density', () => {
    expect(PAGE_SRC).not.toMatch(/density="form"/);
  });
  it('L3: no submit label G8 flags (Add tender, Link store, Save link, Create)', () => {
    expect(PAGE_SRC).not.toMatch(/>\s*(?:Add tender|Link store|Save link|Create)\s*</);
    expect(PAGE_SRC).not.toMatch(/'Save link'|'Link store'/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('X - DEF-617: a refused save keeps what was typed and reopens in edit mode, never via the URL', () => {
  // SPEC GAP: A0 / R-rules / DEF-617 name the goal ("e.g. in the signed flash, never the URL - T-380; S3b") but not the
  // mechanism: lib/flash.ts KEEP_KEYS has no tender field, and EditableRecord has no initial-mode prop. These tests are
  // BEHAVIOURAL: they say only what the user must see, however it is built.
  async function refused(f: F) {
    const v = await repoVersion(f.cashTenderId);
    await act('updateTenderAction', f.superAdmin, { storeId: f.storeId, tenderId: f.cashTenderId, version: v, posV1Alias: 'Cash A' });
    return act('updateTenderAction', f.superAdmin, {
      storeId: f.storeId, tenderId: f.cashTenderId, version: v, posV1Alias: 'TypedAliasQ',
    });
  }

  it('X1 (control, green on HEAD): a stale save with typed values -> the redirect URL carries none of them (I3 / T-380)', async () => {
    const f = await fixture('x1');
    const r = await refused(f);
    expect(r.outcome.flash.error).toBe(STALE);
    expect(decodeURIComponent(r.signal.url)).not.toMatch(/Typed|Zed/);
  });

  /** A refusal that is NOT a stale version: a wallet pointed at the cash drawer (R6), with the CURRENT version. */
  async function refusedNonStale(f: F) {
    return act('updateTenderAction', f.superAdmin, {
      storeId: f.storeId, tenderId: f.walletTenderId, version: await repoVersion(f.walletTenderId),
      moneyAccountId: f.drawer, posV1Alias: 'TypedAliasQ',
    });
  }

  type TypedCookie = { form: string; record: string; fields: Record<string, string | string[]> };
  /** The decoded flash cookie the last action wrote: banner (msg), the closed keep keys, and T-389's typed slot (t / td). */
  async function cookiePayload(): Promise<{ msg: Record<string, string>; keep: Record<string, string>; t?: TypedCookie; td?: { form: string; record: string } }> {
    const { decodeFlash } = await import('../../src/lib/flash');
    return decodeFlash(currentJar().get(FLASH_COOKIE)!.value) as never;
  }
  /** The props the page rendered the tender's EditableRecord with (the Retire form in `extra` is not one). */
  const tenderRecordProps = (tenderId: string) =>
    seen.records.find((r) => (r.hidden as Record<string, string> | undefined)?.tenderId === tenderId) as { typed?: unknown; hidden: Record<string, string> } | undefined;

  it('X2 (T-389: re-pointed from the five keep keys to the typed slot): after a NON-stale refusal the cookie carries the typing as `typed`, and the page reopens THAT record in edit mode while every other tender stays locked', async () => {
    const f = await fixture('x2');
    const stored = await tenderRow(f.walletTenderId);
    const r = await refusedNonStale(f);
    expect(r.outcome.flash.error, 'a real refusal, not a save').toBeTruthy();
    expect(r.outcome.flash.error).not.toBe(STALE);
    // What rides: ONE signed slot, only this form's user-editable fields (not storeId / tenderId / version), none of the five old keep keys.
    const p = await cookiePayload();
    expect(p.t).toMatchObject({
      form: 'tender.edit',
      record: f.walletTenderId,
      fields: { moneyAccountId: f.drawer, posV1Alias: 'TypedAliasQ' },
    });
    expect(Object.keys(p.keep), 'the tender keep keys are gone').toEqual([]);
    expect(decodeURIComponent(r.signal.url), 'and nothing typed is in the address').not.toMatch(/Typed|Zed/);
    // The page.
    const card = cardOf(await render(f, pageParamsOf(r.signal.url)), f.storeId);
    expect(plain(card), 'the refusal shows on the card').toContain(r.outcome.flash.error!);
    const form = recordForm(card, f.walletTenderId)!;
    expect(form).toBeDefined();
    expect(form, 'reopened: not disabled').not.toContain('<fieldset disabled');
    expect(form, 'Save is showing').toMatch(/<button[^>]*type="submit"[^>]*(?:aria-label="Save"[^>]*>|>(?:\s*<[^>]+>)*\s*Save\s*(?:<[^>]+>\s*)*<\/button>)/);
    expect(form).toMatch(/<button[^>]*type="button"[^>]*><svg[^>]*>.*?<\/svg>Cancel<\/button>/); // WO-34: Cancel shows its icon + word
    expect(form, 'the page draws the STORED value (so Cancel restores it) ...').toContain(`value="${stored.pos_v1_alias}"`);
    expect(form, '... and never a typed one: the browser applies the typing (R3)').not.toContain('TypedAliasQ');
    expect(form).not.toContain('TypedAliasQ');
    expect(tenderRecordProps(f.walletTenderId)?.typed, 'the record is handed the typing').toEqual({ kind: 'typed', fields: p.t!.fields });
    // Other tenders: handed nothing, rendered locked.
    for (const id of [f.cashTenderId, f.bankTender, f.qrTender]) {
      expect(tenderRecordProps(id)?.typed ?? null, `tender ${id} gets no typing`).toBeNull();
      expect(recordForm(card, id)!, `tender ${id} stays locked`).toContain('<fieldset disabled');
    }
    // Red on HEAD: the cookie has the five keep keys and no `t`; the page draws the typed value as the field default.
    // Mutant: typedFor compares the form only (not the record) -> every tender reopens, the loop above is red.
  });

  it('X4 (T-389 R1): typing too long to keep -> the cookie says so (td, no t), and the record stays LOCKED with the explaining sentence', async () => {
    const f = await fixture('x4');
    const stored = await tenderRow(f.walletTenderId);
    const r = await act('updateTenderAction', f.superAdmin, {
      storeId: f.storeId, tenderId: f.walletTenderId, version: await repoVersion(f.walletTenderId),
      moneyAccountId: f.drawer, posV1Alias: 'N'.repeat(5000),
    });
    expect(r.outcome.flash.error, 'a real refusal').toBeTruthy();
    const p = await cookiePayload();
    expect(p.t, 'dropped whole, never shortened').toBeUndefined();
    expect(p.td).toEqual({ form: 'tender.edit', record: f.walletTenderId, actor: f.superAdmin.personId });
    const card = cardOf(await render(f, pageParamsOf(r.signal.url)), f.storeId);
    const form = recordForm(card, f.walletTenderId)!;
    expect(form).toContain('<fieldset disabled');
    expect(form).toContain(`value="${stored.pos_v1_alias}"`);
    // T-448: the locked record's sentence sits beside the Edit button, outside the form (which is in a closed dialog).
    expect(plain(card)).toContain('What you typed was too long to keep. This shows what is saved. Press Edit and enter your change again.');
    expect(tenderRecordProps(f.walletTenderId)?.typed).toEqual({ kind: 'dropped' });
    expect(tenderRecordProps(f.cashTenderId)?.typed ?? null).toBeNull();
    // Mutant: the page ignores sp.typedDropped -> no sentence, red.
  });

  it('Z1 (T-389): a refused LINK form (store already linked: a locked record) reopens in edit mode with the typed fields; the tenders under it stay locked', async () => {
    const f = await fixture('z1');
    h.actor = f.superAdmin;
    resetJar();
    const mod = (await import('../../src/app/settings/pos-link/actions')) as unknown as Record<string, (fd: FormData) => Promise<void>>;
    const fd = new FormData();
    for (const [k, v] of Object.entries({
      storeId: f.storeId, storeName: 'Lipa', posStoreId: f.posStoreId, posStoreName: 'Typed POS Name', salesChannelId: f.foodpandaId, posTaxType: 'non_vat',
    })) fd.set(k, v);
    const signal = await captureRedirect(() => mod['linkStoreToPosAction']!(fd));
    const outcome = outcomeOf(signal);
    expect(outcome.flash.ok, 'a refusal (Foodpanda is not remitted daily), not a save').toBeUndefined();
    expect(outcome.flash.error).toBeTruthy();
    const p = await cookiePayload();
    expect(p.t?.form, 'a form key in the <area>.<form> shape').toMatch(/^[a-z][a-zA-Z0-9]*\.[a-zA-Z0-9.]+$/);
    expect(p.t?.form).not.toBe('tender.edit');
    expect(p.t?.record).toBe(f.storeId);
    expect(p.t?.fields).toMatchObject({ salesChannelId: f.foodpandaId, posTaxType: 'non_vat' });
    expect(Object.keys(p.t!.fields), 'ids are not user-editable fields').not.toContain('storeId');
    expect(Object.keys(p.t!.fields)).not.toContain('storeName');
    expect(decodeURIComponent(signal.url)).not.toMatch(/Typed POS|foodpanda/i);

    const card = cardOf(await render(f, pageParamsOf(signal.url)), f.storeId);
    const linkForm = formWith(card, 'salesChannelId')!;
    expect(linkForm).toBeDefined();
    expect(linkForm, 'reopened').not.toContain('<fieldset disabled');
    expect(linkForm, 'Save is showing').toMatch(/<button[^>]*type="submit"[^>]*(?:aria-label="Save"[^>]*>|>(?:\s*<[^>]+>)*\s*Save\s*(?:<[^>]+>\s*)*<\/button>)/);
    const rec = seen.records.find((r) => (r.hidden as Record<string, string> | undefined)?.storeName === 'Lipa' && !(r.hidden as Record<string, string>).tenderId) as { typed?: { kind: string } } | undefined;
    expect(rec?.typed?.kind).toBe('typed');
    for (const id of [f.cashTenderId, f.walletTenderId]) {
      expect(tenderRecordProps(id)?.typed ?? null, `tender ${id} gets no typing from the link form's flash`).toBeNull();
      expect(recordForm(card, id)!).toContain('<fieldset disabled');
    }
    // Red on HEAD: the link form is never reopened (no typed slot, EditableRecord has no typed prop).
    // Mutant: typedFor ignores the form key -> the tenders reopen too, red.
  });

  it('Z2 (T-389 audit): a refused SWITCH ON (a dialog form, not an EditableRecord) and a refused LINK of an unlinked store set no typed slot', async () => {
    const f = await fixture('z2');
    const c = await act('switchOnPaymentOptionAction', f.superAdmin, { storeId: f.bareId, paymentOptionId: await optionIdOf(f.orgId, 'QRPH'), moneyAccountId: '', posV1Alias: 'QRPH' });
    expect(c.outcome.flash.error, 'a refusal').toBe(NEED_ACCOUNT);
    let p = await cookiePayload();
    expect(p.t, 'create sets no t').toBeUndefined();
    expect(p.td).toBeUndefined();
    h.actor = f.superAdmin;
    resetJar();
    const mod = (await import('../../src/app/settings/pos-link/actions')) as unknown as Record<string, (fd: FormData) => Promise<void>>;
    const fd = new FormData();
    for (const [k, v] of Object.entries({ storeId: f.otherId, storeName: 'Other', posStoreId: 'zzz', posStoreName: 'Typed', salesChannelId: f.foodpandaId, posTaxType: 'non_vat' })) fd.set(k, v);
    const sig = await captureRedirect(() => mod['linkStoreToPosAction']!(fd));
    expect(outcomeOf(sig).flash.error, 'a refusal').toBeTruthy();
    p = await cookiePayload();
    expect(p.t, 'linking an unlinked store (an add form) sets no t').toBeUndefined();
    expect(p.td).toBeUndefined();
    // Mutant: wire keepTyping into switchOnPaymentOptionAction / the unlinked link -> t present, red.
  });

  it('Y3 (audit fix, DEF-617 vs stale): after a STALE refusal the tender renders LOCKED with the stored values (the other user change) - no typed values, no new version for a blind second Save', async () => {
    const f = await fixture('y3');
    const r = await refused(f); // first save 'Cash A' lands (the other user), the second, with the old version, is refused as stale
    expect(r.outcome.flash.error).toBe(STALE);
    const card = cardOf(await render(f, pageParamsOf(r.signal.url)), f.storeId);
    expect(plain(card), 'the stale sentence still shows on the card').toContain(STALE);
    const form = recordForm(card, f.cashTenderId)!;
    expect(form).toBeDefined();
    expect(form, 'locked: the user must look at what was saved before editing again').toContain('<fieldset disabled');
    expect(form, 'the other user change is what is shown').toContain('value="Cash A"');
    expect(form, 'the typed POS name is dropped').not.toContain('TypedAliasQ');
    expect(form, 'no Save showing').not.toMatch(/<button[^>]*type="submit"/);
    // Red on HEAD: the record reopens in edit mode holding the typed values (initialMode=editing), carrying the fresh version.
  });

  it('X3 (control; red on HEAD only because nothing is locked yet): with no flash the record renders locked with the stored values', async () => {
    const f = await fixture('x3');
    const form = recordForm(cardOf(await render(f), f.storeId), f.cashTenderId)!;
    expect(form).toContain('<fieldset disabled');
    expect(form).not.toContain('Typed');
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('Y - audit fix: the ok-sentence name lookup must never undo the write', () => {
  it('Y1: a failing name read-back (a failed statement) does not roll the save back: the row is changed AND the user is told "saved", not an error', async () => {
    const f = await fixture('y1');
    const v = await repoVersion(f.cashTenderId);
    h.readCalls = 0;
    h.failReadFrom = 2; // call 1 is the domain's own peek; every later read (the action's name lookup) fails
    try {
      const r = await act('updateTenderAction', f.superAdmin, { storeId: f.storeId, tenderId: f.cashTenderId, version: v, posV1Alias: 'Cash Renamed' });
      expect(r.outcome.flash.error, 'no refusal: the write was valid (HEAD: the aborted transaction fails at COMMIT, a bogus database error)').toBeUndefined();
      expect(r.outcome.flash.ok ?? '', 'the user is told it saved').toMatch(/saved\.$/);
      expect((await tenderRow(f.cashTenderId)).pos_v1_alias, 'and it really is saved (HEAD: the aborted transaction rolled it back)').toBe('Cash Renamed');
    } finally {
      h.failReadFrom = 0;
    }
    // Mutant: lookup inside the write transaction with a swallowed error -> COMMIT of an aborted transaction is a ROLLBACK, red.
  });

  it('Y2 (same hazard on the switch-on path): a failing read-back after switchOnPaymentOption still leaves the tender switched on', async () => {
    const f = await fixture('y2');
    await sql`update tenders set is_active = false, updated_at = now() where id = ${f.qrTender}`;
    h.readCalls = 0;
    h.failReadFrom = 1;
    try {
      const r = await act('switchOnPaymentOptionAction', f.superAdmin, { storeId: f.storeId, paymentOptionId: await optionIdOf(f.orgId, 'QRPH'), moneyAccountId: f.bpi, posV1Alias: 'QRPH' });
      expect(r.outcome.flash.error).toBeUndefined();
      expect((await tenderRow(f.qrTender)).is_active, 'the tender is on').toBe(true);
    } finally {
      h.failReadFrom = 0;
    }
  });
});
