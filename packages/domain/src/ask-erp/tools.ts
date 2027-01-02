/**
 * T-641 - the tools Ask ERP's model may call. Every one is a THIN WRAPPER over a report or read the screens already use, run AS THE PERSON WHO ASKED.
 *
 * What makes that true, and what a test pins:
 *   1. The organisation and the person are never tool arguments. They are the asker's own (`actor`), and nothing the model sends can replace them: a tool reads only the argument names it
 *      declares, and ignores every other key (an `orgId`, a `personId`, a `storeId` of another company are simply never read).
 *   2. A store the model names is looked up ONLY among the stores the asker may see (scope.ts), then `authorize()` runs for the tool's own capability at that store. Another company's store,
 *      or a store the asker is not assigned to, is "not one of yours".
 *   3. Which tools the model is OFFERED follows what the asker may do, but offering is a courtesy, not the lock: every call authorizes again, so a tool the model was never offered and calls
 *      anyway is refused the same way.
 *   4. A refusal is a plain sentence returned AS the tool result ("refused": true, "message"). The model passes it on; it does not get a way round it.
 *   5. No tool writes. No tool writes SQL: each calls an existing report function or repo read, and shapes its answer with a narrow projection (shape.ts).
 */
import { AuthorizationError, authorize, can, isAdministrative, CAPABILITY_SCOPE, type Actor, type Capability } from '@shareat/auth';
import { accessRepo, aiHubRepo, aiKnowledgeRepo, apRepo, budgetsRepo, lowStockRepo, storesRepo, type Tx } from '@shareat/db';
import type { KnowledgeAudienceName } from '@shareat/db/schema';
import type { ToolCall, ToolDef } from '@shareat/ai';
import { RefusalError, refuse } from '../shared/refusal';
import { getIncomeStatement } from '../reports/income-statement';
import { getSalesRollup } from '../reports/sales-rollup';
import { getStorePLComparison } from '../reports/store-comparison';
import { expenseItemsReport } from '../reports/expense-items';
import { getUnpaidLiabilities } from '../reports/unpaid-liabilities';
import { getBalanceSheet } from '../reports/balance-sheet';
import { getTrialBalance } from '../reports/trial-balance';
import { getCashFlow } from '../reports/cash-flow';
import { getApAgingReport } from '../reports/ap-aging';
import { getArAgingReport } from '../reports/ar-aging';
import { listFindings } from '../findings';
import { lastCompletedPeriod } from '../scheduler';
import type { TxRunner } from '../ai/shared';
import { chunkDocument } from './chunk-document';
import { searchKnowledge } from './knowledge';
import { budgetPeriodKey, resolvePeriod, type ResolvedPeriod } from './period';
import { findStore, type Picked, type StoreRef, type Visible } from './scope';
import { periodOut, shapeApAging, shapeArAging, shapeBalanceSheet, shapeBudgets, shapeCashFlow, shapeCostDrivers, shapeFindings, shapeIncomeStatement, shapeKnowledge, shapeLowStock, shapeSalesRollup, shapeStoreComparison, shapeTrialBalance, shapeUnpaid, storesOut } from './shape';

export interface AskSource {
  label: string;
  /** The screen the figures came from. Absent for a private document (T-752), which is named by its title and has no screen. */
  href?: string;
}

export interface AskKit {
  defs: ToolDef[];
  run: (call: ToolCall) => Promise<string>;
  /** The screens the answers came from, in the order the tools ran, without repeats. */
  sources: () => AskSource[];
  /** The names of the stores the asker may ask about, for the prompt. */
  storeNames: string[];
}

interface Ctx {
  actor: Actor;
  v: Visible;
  today: string;
  manager: boolean;
  /** T-752: holds `manage_ai_hub` with an admin role: the people who can open a private document on the screen. */
  owner: boolean;
}
interface Out {
  data: Record<string, unknown>;
  source?: AskSource;
  /** Several sources at once (the private documents a knowledge search drew on). */
  sources?: AskSource[];
}

/** The audiences of the private documents one asker may be read to, from what they hold on THIS question: everyone always, manager when held OR when the asker is an owner (who can open every manager document in the AI hub anyway), owner only when held. */
export function knowledgeAudiences(c: { manager: boolean; owner: boolean }): KnowledgeAudienceName[] {
  return ['everyone', ...(c.manager || c.owner ? (['manager'] as const) : []), ...(c.owner ? (['owner'] as const) : [])];
}
interface Tool {
  def: ToolDef;
  /** The capability that decides whether the tool is OFFERED (and which `pickStores` enforces on every call). null = open to anyone who may ask. */
  cap: Capability | null;
  exec: (tx: Tx, ctx: Ctx, args: Readonly<Record<string, unknown>>) => Promise<Out>;
}

const VIEW_REPORTS: Capability = 'view_financial_reports';
const TRIAL_BALANCE: Capability = 'view_trial_balance';
const COLLECT_AR: Capability = 'record_ar_collection';
const MANAGE_BUDGETS: Capability = 'manage_expense_budgets';
const STOCK: Capability = 'record_stock_movement';
/** Most stores one answer fans out over (each is a report run). A technical ceiling on one tool's work. */
const MAX_FAN_OUT = 8;
const GROUPINGS = ['day', 'month', 'store'] as const;
type Grouping = (typeof GROUPINGS)[number];

const text = (v: unknown, max = 120): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v.trim().slice(0, max) : undefined);
const name = (s: StoreRef): string => `${s.name} (${s.code})`;
const storeNameOf = (v: Visible) => (id: string): string | null => {
  const s = v.stores.find((x) => x.id === id);
  return s ? name(s) : null;
};
const link = (label: string, path: string, params: Record<string, string | undefined> = {}): AskSource => {
  const q = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => e[1] !== undefined)).toString();
  return { label, href: q ? `${path}?${q}` : path };
};

// ---- which stores a question may touch (scope.ts has the types and the store lookup) ----

async function visibleStores(tx: Tx, actor: Actor): Promise<Visible> {
  const all = await storesRepo.listForOrg(tx, actor.orgId);
  const covers = await accessRepo.personCoversWholeOrg(tx, actor.personId, actor.orgId);
  const held = new Set(await accessRepo.storeIdsForPerson(tx, actor.personId));
  const off = new Set((await aiHubRepo.listStoreSwitches(tx, actor.orgId)).filter((s) => !s.enabled).map((s) => s.storeId));
  const role = (await accessRepo.activeRoleForPerson(tx, actor.personId, actor.orgId))?.role;
  const stores = all
    .filter((s) => !off.has(s.id) && (s.isActive ? covers || held.has(s.id) : held.has(s.id)))
    .map(({ id, name, code }) => ({ id, name, code }));
  const activeIds = new Set(all.filter((s) => s.isActive).map((s) => s.id));
  return { stores, orgWide: isAdministrative(role) || covers, activeCount: activeIds.size, activeShown: stores.filter((s) => activeIds.has(s.id)).length };
}

/**
 * The stores a tool reads for `capability`, as the asker. Throws the capability's own refusal (an `AuthorizationError`, with its plain sentence) when the person may not use it at the
 * named store, or at any store when none is named. `authorize` is the logging check, so a refused ask is recorded like any other refusal.
 */
async function pickStores(tx: Tx, actor: Actor, v: Visible, capability: Capability, raw: unknown): Promise<Picked> {
  const storeScoped = CAPABILITY_SCOPE[capability] === 'store';
  const given = typeof raw === 'string' && raw.trim() !== '' ? raw : null;
  if (given) {
    const s = findStore(v, given);
    await authorize(tx, actor, capability, storeScoped ? { storeId: s.id } : {});
    return { stores: [s], named: true, wholeOrg: false, note: null };
  }
  if (v.stores.length === 0) throw refuse('ask erp: the asker has no store in scope', 'You are not assigned to any store that AI is switched on for, so there is nothing I can show.');
  const allowed: StoreRef[] = [];
  for (const s of v.stores) if (await can(tx, actor, capability, storeScoped ? { storeId: s.id } : {})) allowed.push(s);
  if (allowed.length === 0) {
    // the logging check, once, so the person gets the capability's own sentence and the refusal is recorded
    await authorize(tx, actor, capability, storeScoped ? { storeId: (v.stores[0] as StoreRef).id } : {});
    throw refuse(`ask erp: ${capability} not held at any store`, 'You do not have access to that information.');
  }
  const wholeOrg = v.orgWide && allowed.length === v.stores.length && v.activeShown === v.activeCount;
  const note = allowed.length < v.stores.length ? `Only the ${allowed.length} of your ${v.stores.length} stores where you may see this are included.` : null;
  return { stores: allowed, named: false, wholeOrg, note };
}

// ---- the shared pieces of the definitions ------------------------------------------------------------------------------------------------------------
const STORE_PARAM = { type: 'string', description: 'A store code or name, as listed by listMyStores. Leave it out for every store the person may see.' };
const PERIOD_PARAMS = {
  period: { type: 'string', enum: ['today', 'yesterday', 'this_week', 'this_month', 'last_month', 'this_year'], description: 'A named period. Default this_month. Ignored when from and to are given.' },
  from: { type: 'string', description: 'First day, YYYY-MM-DD. Give together with to.' },
  to: { type: 'string', description: 'Last day, YYYY-MM-DD. Give together with from.' },
};
const def = (n: string, description: string, properties: Record<string, unknown>, required: string[] = []): ToolDef => ({
  name: n,
  description,
  parameters: { type: 'object', properties, ...(required.length > 0 ? { required } : {}) },
});

/** Runs `one` for the whole organisation, for the single store, or for each allowed store (at most MAX_FAN_OUT). Each store's result is its own, never a sum the screen would not show. */
async function scoped<T>(picked: Picked, one: (storeId: string | null) => Promise<T>): Promise<{ whole: T } | { each: { store: string; data: T }[]; leftOut: number }> {
  if (picked.wholeOrg) return { whole: await one(null) };
  const only = picked.stores[0];
  if (picked.stores.length === 1 && only) return { whole: await one(only.id) };
  const each: { store: string; data: T }[] = [];
  for (const s of picked.stores.slice(0, MAX_FAN_OUT)) each.push({ store: name(s), data: await one(s.id) });
  return { each, leftOut: Math.max(0, picked.stores.length - MAX_FAN_OUT) };
}

function frame(picked: Picked, period: ResolvedPeriod | null): Record<string, unknown> {
  return { ...(period ? { period: periodOut(period) } : {}), stores: storesOut(picked.stores, picked.wholeOrg), ...(picked.note ? { note: picked.note } : {}) };
}

function shapedScope<T>(picked: Picked, period: ResolvedPeriod | null, r: { whole: T } | { each: { store: string; data: T }[]; leftOut: number }, shape: (t: T) => Record<string, unknown>): Record<string, unknown> {
  if ('whole' in r) return { ...frame(picked, period), ...shape(r.whole) };
  return {
    ...frame(picked, period),
    perStore: r.each.map((e) => ({ store: e.store, ...shape(e.data) })),
    ...(r.leftOut > 0 ? { storesNotShown: r.leftOut } : {}),
  };
}

/** The day a balance is read on: the one the model named (a real calendar date, or a plain refusal), else today. */
const asOfDate = (args: Readonly<Record<string, unknown>>, today: string): string => {
  const d = text(args.asOf) ?? today;
  return resolvePeriod({ from: d, to: d }, today).from;
};
const AS_OF_PARAM = { type: 'string', description: 'The date, YYYY-MM-DD. Default today.' };

const singleStoreId = (picked: Picked): string | undefined => (picked.stores.length === 1 && !picked.wholeOrg ? picked.stores[0]?.id : undefined);

// ---- the tools --------------------------------------------------------------------------------------------------------------------------------------
const TOOLS: readonly Tool[] = [
  {
    cap: null,
    def: def(
      'searchKnowledge',
      "Search the company's approved documents: how the ERP works, what the words mean, the decisions made and how each kind of entry is booked. Use it for any 'how do I' or 'what does X mean' question, before answering from memory.",
      { query: { type: 'string', description: 'A few key words from the question.' } },
      ['query'],
    ),
    exec: async (tx, ctx, args) => {
      const query = text(args.query, 300);
      if (!query) throw refuse('ask erp: empty knowledge query', 'Give a few words to search for.');
      // T-752: the private documents this asker may be read to. The audience list is worked out from THIS question's capabilities, and the repo returns approved rows of those audiences only.
      // shortcut: reads and chunks the approved documents on every search; cache per org when there are more than a few dozen
      const docs = await aiKnowledgeRepo.listApprovedKnowledge(tx, ctx.actor.orgId, knowledgeAudiences(ctx));
      const extra = docs.flatMap((d) => chunkDocument(d));
      const hits = await searchKnowledge(query, { manager: ctx.manager, owner: ctx.owner }, extra);
      // a document that contributed is named by its title (the built-in sources have no screen to link to, and neither does a private document)
      const sources = [...new Set(hits.filter((h) => h.id.startsWith('doc:')).map((h) => h.source))].map((label): AskSource => ({ label }));
      return { data: shapeKnowledge(hits), sources };
    },
  },
  {
    cap: null,
    def: def('listMyStores', 'List the stores this person may ask about, by name and code. Call it when a store is named loosely or when you are unsure which stores exist.', {}),
    exec: async (_tx, ctx) => ({ data: { stores: ctx.v.stores.map((s) => ({ name: s.name, code: s.code })) } }),
  },
  {
    cap: VIEW_REPORTS,
    def: def(
      'costDrivers',
      'Where the expense money went in a period: the biggest expense categories and items with their totals and share. Use it for "what is our cost driver", "what do we spend most on".',
      { ...PERIOD_PARAMS, store: STORE_PARAM },
    ),
    exec: async (tx, ctx, args) => {
      const period = resolvePeriod(args, ctx.today);
      const picked = await pickStores(tx, ctx.actor, ctx.v, VIEW_REPORTS, args.store);
      const r = await scoped(picked, (storeId) => expenseItemsReport(tx, ctx.actor, { from: period.from, to: period.to, storeId }));
      return {
        data: shapedScope(picked, period, r, shapeCostDrivers),
        source: link('Spending by item', '/reports/expense-items', { from: period.from, to: period.to, store: singleStoreId(picked) }),
      };
    },
  },
  {
    cap: VIEW_REPORTS,
    def: def('incomeStatement', 'Sales, cost of sales, expenses and profit for a period, with the biggest expense accounts. Use it for profit, margin, "how did we do".', { ...PERIOD_PARAMS, store: STORE_PARAM }),
    exec: async (tx, ctx, args) => {
      const period = resolvePeriod(args, ctx.today);
      const picked = await pickStores(tx, ctx.actor, ctx.v, VIEW_REPORTS, args.store);
      const r = await scoped(picked, (storeId) => getIncomeStatement(tx, { orgId: ctx.actor.orgId, storeId, fromDate: period.from, toDate: period.to, includeYearClose: false }));
      return {
        data: shapedScope(picked, period, r, shapeIncomeStatement),
        source: link('Income statement', '/reports/income-statement', { from: period.from, to: period.to, store: singleStoreId(picked) }),
      };
    },
  },
  {
    cap: VIEW_REPORTS,
    def: def('storeComparison', 'The income statement figures of each store side by side for a period. Use it to compare stores.', { ...PERIOD_PARAMS }),
    exec: async (tx, ctx, args) => {
      const period = resolvePeriod(args, ctx.today);
      const picked = await pickStores(tx, ctx.actor, ctx.v, VIEW_REPORTS, undefined);
      const result = await getStorePLComparison(tx, { orgId: ctx.actor.orgId, storeIds: picked.stores.slice(0, 12).map((s) => s.id), fromDate: period.from, toDate: period.to, includeYearClose: false });
      const byId = storeNameOf(ctx.v);
      return {
        data: { ...frame(picked, period), ...shapeStoreComparison(result.stores.map((row) => ({ store: byId(row.storeId) ?? 'a store', statement: row.statement }))) },
        source: link('Store comparison', '/reports/store-comparison', { from: period.from, to: period.to }),
      };
    },
  },
  {
    cap: VIEW_REPORTS,
    def: def('salesRollup', 'Total sales for a period, by day, month or store, and by channel (walk-in, Grab, Foodpanda) and package type. Use it for "how much did we sell".', {
      ...PERIOD_PARAMS,
      store: STORE_PARAM,
      groupBy: { type: 'string', enum: ['day', 'month', 'store'], description: 'How to break the total down. Default day for a short period, month for a long one.' },
    }),
    exec: async (tx, ctx, args) => {
      const period = resolvePeriod(args, ctx.today);
      const given = text(args.groupBy);
      const asked = GROUPINGS.find((g) => g === given);
      if (given !== undefined && asked === undefined) throw refuse('ask erp: unknown grouping', 'Group by day, month or store.');
      const groupBy: Grouping = asked ?? (period.from.slice(0, 7) === period.to.slice(0, 7) ? 'day' : 'month');
      const picked = await pickStores(tx, ctx.actor, ctx.v, VIEW_REPORTS, args.store);
      const byId = storeNameOf(ctx.v);
      const r = await scoped(picked, (storeId) => getSalesRollup(tx, { orgId: ctx.actor.orgId, storeId, fromDate: period.from, toDate: period.to, groupBy }));
      return {
        data: shapedScope(picked, period, r, (rollup) => shapeSalesRollup(rollup, byId, groupBy)),
        source: link('Sales rollup', '/reports/sales-rollup', { from: period.from, to: period.to, store: singleStoreId(picked), groupBy }),
      };
    },
  },
  {
    cap: MANAGE_BUDGETS,
    def: def('budgetVsActual', 'For each expense category, the budget cap against what was spent, for a month, and whether the cap blocks an expense that goes over it. Use it for "are we over budget".', {
      period: { type: 'string', enum: ['this_month', 'last_month'], description: 'Default this_month.' },
      store: STORE_PARAM,
    }),
    exec: async (tx, ctx, args) => {
      const asked = text(args.period);
      if (asked !== undefined && asked !== 'this_month' && asked !== 'last_month') throw refuse('ask erp: budget period', 'Budgets are kept by month: use this_month or last_month.');
      const period = resolvePeriod({ period: asked ?? 'this_month' }, ctx.today);
      const picked = await pickStores(tx, ctx.actor, ctx.v, MANAGE_BUDGETS, args.store);
      const each: { store: string; data: Record<string, unknown> }[] = [];
      for (const s of picked.stores.slice(0, MAX_FAN_OUT)) each.push({ store: name(s), data: shapeBudgets(await budgetsRepo.listForStorePeriod(tx, ctx.actor.orgId, s.id, budgetPeriodKey(period))) });
      const only = each[0];
      return {
        data:
          each.length === 1 && only
            ? { ...frame(picked, period), ...only.data }
            : { ...frame(picked, period), perStore: each.map((e) => ({ store: e.store, ...e.data })), ...(picked.stores.length > MAX_FAN_OUT ? { storesNotShown: picked.stores.length - MAX_FAN_OUT } : {}) },
        source: link('Budgets', '/budgets', { store: singleStoreId(picked), period: budgetPeriodKey(period) }),
      };
    },
  },
  {
    cap: VIEW_REPORTS,
    def: def(
      'openFindings',
      'What the system has flagged: unusual spending (a category far above its usual week, an expense far above its usual, a possible duplicate, spending over a budget cap), cash not remitted, books that do not tie and more. Use it for "anything unusual", "what needs attention".',
      { store: STORE_PARAM },
    ),
    exec: async (tx, ctx, args) => {
      const picked = await pickStores(tx, ctx.actor, ctx.v, VIEW_REPORTS, args.store);
      const feed = await listFindings(tx, ctx.actor.orgId, { period: lastCompletedPeriod() });
      const ids = new Set(picked.stores.map((s) => s.id));
      // company-wide findings (no store) only for an org-wide person looking at everything; otherwise only the findings of the stores in scope
      const mine = feed.findings.filter((f) => (f.storeId === null ? picked.wholeOrg : ids.has(f.storeId)));
      return { data: { ...frame(picked, null), ...shapeFindings(mine, storeNameOf(ctx.v)) }, source: link('Findings', '/findings') };
    },
  },
  {
    cap: STOCK,
    def: def('lowStock', 'Items at or below their reorder threshold, worst shortage first. Use it for "what are we running out of".', { store: STORE_PARAM }),
    exec: async (tx, ctx, args) => {
      const picked = await pickStores(tx, ctx.actor, ctx.v, STOCK, args.store);
      const rows = await lowStockRepo.lowStockForStores(tx, ctx.actor.orgId, picked.stores.map((s) => s.id));
      return {
        data: { ...frame(picked, null), ...shapeLowStock(rows, storeNameOf(ctx.v)) },
        source: link('Low stock', '/inventory/low-stock', { store: singleStoreId(picked) }),
      };
    },
  },
  {
    cap: VIEW_REPORTS,
    def: def('unpaidLiabilities', 'What the company still owes: supplier bills, recurring bills not yet recorded, loans and other obligations, with what is due when. Wages are never included.', { store: STORE_PARAM }),
    exec: async (tx, ctx, args) => {
      const picked = await pickStores(tx, ctx.actor, ctx.v, VIEW_REPORTS, args.store);
      const r = await scoped(picked, (storeId) => getUnpaidLiabilities(tx, ctx.actor, { storeId }));
      return { data: shapedScope(picked, null, r, shapeUnpaid), source: link('Everything unpaid', '/liabilities/unpaid') };
    },
  },
  {
    cap: TRIAL_BALANCE,
    def: def(
      'balanceSheet',
      'What the business owns and owes on one date: total assets, liabilities and equity, whether assets equal liabilities plus equity, and the difference if not, with the biggest lines. Use it for "does the balance sheet tie".',
      {
        asOf: AS_OF_PARAM,
        store: STORE_PARAM,
      },
    ),
    exec: async (tx, ctx, args) => {
      const asOf = asOfDate(args, ctx.today);
      const picked = await pickStores(tx, ctx.actor, ctx.v, TRIAL_BALANCE, args.store);
      const r = await scoped(picked, (storeId) => getBalanceSheet(tx, { orgId: ctx.actor.orgId, storeId, asOfDate: asOf }));
      return {
        data: shapedScope(picked, null, r, (sheet) => shapeBalanceSheet(sheet, asOf)),
        source: link('Balance sheet', '/reports/balance-sheet', { asOf, store: singleStoreId(picked) }),
      };
    },
  },
  {
    cap: TRIAL_BALANCE,
    def: def('trialBalance', 'The debit and credit total of every account for a period, whether total debit equals total credit, and the accounts with the largest balances. Use it for "does the trial balance tie".', {
      ...PERIOD_PARAMS,
      store: STORE_PARAM,
    }),
    exec: async (tx, ctx, args) => {
      const period = resolvePeriod(args, ctx.today);
      const picked = await pickStores(tx, ctx.actor, ctx.v, TRIAL_BALANCE, args.store);
      const r = await scoped(picked, (storeId) => getTrialBalance(tx, { orgId: ctx.actor.orgId, storeId, fromDate: period.from, toDate: period.to }));
      return {
        data: shapedScope(picked, period, r, shapeTrialBalance),
        source: link('Trial balance', '/reports/trial-balance', { from: period.from, to: period.to, store: singleStoreId(picked) }),
      };
    },
  },
  {
    cap: VIEW_REPORTS,
    def: def('cashFlow', 'Where cash came from and went in a period: operating, investing and financing, the net change in cash, and whether it agrees with the cash balances. Use it for "what happened to our cash".', { ...PERIOD_PARAMS, store: STORE_PARAM }),
    exec: async (tx, ctx, args) => {
      const period = resolvePeriod(args, ctx.today);
      const picked = await pickStores(tx, ctx.actor, ctx.v, VIEW_REPORTS, args.store);
      const r = await scoped(picked, (storeId) => getCashFlow(tx, { orgId: ctx.actor.orgId, storeId, fromDate: period.from, toDate: period.to }));
      return {
        data: shapedScope(picked, period, r, shapeCashFlow),
        source: link('Cash flow', '/reports/cash-flow', { from: period.from, to: period.to, store: singleStoreId(picked) }),
      };
    },
  },
  {
    cap: VIEW_REPORTS,
    def: def('apAging', 'What is owed to suppliers, by how overdue it is, with the biggest suppliers and whether the total agrees with the books. Use it for "which supplier bills are overdue".', { asOf: AS_OF_PARAM, store: STORE_PARAM }),
    exec: async (tx, ctx, args) => {
      const asOf = asOfDate(args, ctx.today);
      const picked = await pickStores(tx, ctx.actor, ctx.v, VIEW_REPORTS, args.store);
      const names = new Map((await apRepo.listSuppliers(tx, ctx.actor.orgId, { includeInactive: true })).map((s) => [s.id, s.name] as const));
      const r = await scoped(picked, (storeId) => getApAgingReport(tx, { orgId: ctx.actor.orgId, storeId, asOfDate: asOf }));
      return {
        data: { asOf, ...shapedScope(picked, null, r, (a) => shapeApAging(a, (id) => names.get(id) ?? null)) },
        source: link('AP aging', '/reports/ap-aging', { asOf, store: singleStoreId(picked) }),
      };
    },
  },
  {
    cap: VIEW_REPORTS,
    def: def('arAging', 'What customers and delivery platforms (Grab, Foodpanda) still owe, by how overdue it is, and whether the totals agree with the books. Customers are counted, not named.', { asOf: AS_OF_PARAM, store: STORE_PARAM }),
    exec: async (tx, ctx, args) => {
      const asOf = asOfDate(args, ctx.today);
      const picked = await pickStores(tx, ctx.actor, ctx.v, VIEW_REPORTS, args.store);
      // the screen's second gate (T-435): customer balances need record_ar_collection at every store reported on
      for (const s of picked.stores) await authorize(tx, ctx.actor, COLLECT_AR, { storeId: s.id });
      const r = await scoped(picked, (storeId) => getArAgingReport(tx, { orgId: ctx.actor.orgId, storeId, asOfDate: asOf }));
      return {
        data: { asOf, ...shapedScope(picked, null, r, shapeArAging) },
        source: link('AR aging', '/reports/ar-aging', { asOf, store: singleStoreId(picked) }),
      };
    },
  },
];

/** Each tool's name and the capability that gates it, for the guard test that ties every tool to the page it mirrors (T-706 R4). */
export const toolCapabilities = (): { name: string; cap: Capability | null }[] => TOOLS.map((t) => ({ name: t.def.name, cap: t.cap }));

/** Every capability a tool may name: the kit looks each up once per question. A tool whose cap is missing here would never be offered (a test fails on that). */
// every capability a tool is gated on, plus VIEW_REPORTS (ctx.manager), so no tool can be silently never offered
const HELD_CAPS: readonly Capability[] = [...new Set<Capability>([VIEW_REPORTS, ...toolCapabilities().flatMap((t) => (t.cap ? [t.cap] : []))])];

/** Does the asker hold `cap` at any store they may see? (non-logging) */
async function holdsAnywhere(tx: Tx, actor: Actor, v: Visible, cap: Capability): Promise<boolean> {
  for (const s of v.stores) if (await can(tx, actor, cap, { storeId: s.id })) return true;
  return false;
}

/**
 * T-752: does the asker hold `manage_ai_hub` (an organisation-level capability, so no store is asked about) WITH the admin role the hub screen itself requires (`authorizeHub`)? Then they may be
 * read the "owner" documents: exactly the people who can open them on the screen. Non-logging, and worked out again on every question: never kept in the session.
 */
async function holdsOwnerAudience(tx: Tx, actor: Actor): Promise<boolean> {
  if (!(await can(tx, actor, 'manage_ai_hub', {}))) return false;
  return isAdministrative((await accessRepo.activeRoleForPerson(tx, actor.personId, actor.orgId))?.role);
}

/**
 * Everything one question needs, built in ONE transaction as the asker: the stores they may see, which of the report capabilities they hold, and from those the tools to offer.
 * The returned `run` authorizes again on every call (see the file header, point 3).
 */
export async function buildKit(run: TxRunner, actor: Actor, today: string): Promise<AskKit> {
  const { v, held, owner } = await run(async (tx) => {
    const visible = await visibleStores(tx, actor);
    const held = new Map<Capability, boolean>();
    for (const cap of HELD_CAPS) held.set(cap, await holdsAnywhere(tx, actor, visible, cap));
    return { v: visible, held, owner: await holdsOwnerAudience(tx, actor) };
  });
  const ctx: Ctx = { actor, v, today, manager: held.get(VIEW_REPORTS) === true, owner };
  const offered = TOOLS.filter((t) => t.cap === null || held.get(t.cap) === true);
  const byName = new Map<string, Tool>(TOOLS.map((t) => [t.def.name, t] as const));
  const sources: AskSource[] = [];

  return {
    defs: offered.map((t) => t.def),
    storeNames: v.stores.map(name),
    sources: () => sources,
    run: async (call) => {
      const tool = byName.get(call.name);
      if (!tool) return JSON.stringify({ refused: true, message: 'That tool does not exist.' });
      try {
        const out = await run((tx) => tool.exec(tx, ctx, call.args));
        for (const s of [...(out.source ? [out.source] : []), ...(out.sources ?? [])]) if (!sources.some((x) => x.href === s.href && x.label === s.label)) sources.push(s);
        return JSON.stringify(out.data);
      } catch (e) {
        // a refusal is an answer, in the person's own words; anything else is a fault and goes up (the loop tells the model the lookup failed, never why)
        if (e instanceof AuthorizationError || e instanceof RefusalError) return JSON.stringify({ refused: true, message: e.userMessage ?? 'You do not have access to that information.' });
        throw e;
      }
    },
  };
}
