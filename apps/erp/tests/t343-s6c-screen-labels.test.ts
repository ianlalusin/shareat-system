/**
 * T-343 S6c — the other screens show labels (access defaults, items, usage, discrepancies, order
 * wastage). docs/tasks/343-def-417-human-readable-refusals.md §S6c (design rules §S6, :1082-1146).
 *
 * ⛔ TESTER, not BUILDER. Every page below still shows the raw key (`.replace(/_/g, ' ')`,
 * `{cell.capability}` in `font-mono`, `{row.disposition}`, `{w.disposition}`). S6a and S6b are
 * both already built. Every red here is a genuine, S6c-only assertion — none of it is an S6a/S6b
 * artifact.
 *
 * Harness: the grid legs (G1/G3) reuse `t337-access-defaults-grid-render.test.ts`'s fixture
 * approach (actions mocked, `gridCapabilityGroups()` called live). Every other leg renders
 * `await <Page>({ params?, searchParams })` with the page's own data functions mocked at their
 * import specifiers (session, the page's `./lib`, and `withOrgPrincipal` returning the fixture
 * without calling its callback — the same posture `t337-access-defaults-actions.test.ts` uses).
 * Expected labels are imported from `packages/auth/src/capabilities.ts` directly. Visible text is
 * defined as in S6b (tags stripped, entities decoded).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { capabilityTitle } from '../../../packages/auth/src/capabilities';
import { ITEM_KINDS, ITEM_KIND_LABEL } from '../../../packages/db/schema/items';
import { DISCREPANCY_DISPOSITIONS, DISCREPANCY_DISPOSITION_LABEL } from '../../../packages/db/schema/trade-discrepancies';
import { ORDER_WASTAGE_DISPOSITION_LABEL } from '../../../packages/db/schema/order-wastage';
import { WASTAGE_REASONS, WASTAGE_REASON_LABEL } from '../../../packages/domain/src/stock/wastage-reasons';
import { OFFERABLE_TO_POSITIONS } from '@shareat/domain';

// ---------------------------------------------------------------------------------------------
// Shared mocks — session, the two `@/` leaves the root vitest config never aliases, and the one
// shared data helper (`expenses/lib.ts`) every page below reaches `listStores`/`withOrgPrincipal`
// through, directly or via a re-export (items/usage/inventory/discrepancies all funnel here).
// ---------------------------------------------------------------------------------------------

const ACTOR = { orgId: 'org-1', personId: 'actor-1' };

// T-603: usage/[id] asks the route gate now; the session is stubbed here, so the gate is stubbed open (every other export stays real).
vi.mock('../src/lib/page-access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/page-access')>()),
  requirePageAccess: async () => ({ actor: ACTOR, refusal: null }),
}));
// T-603: the pages ask `storePageScope` (route gate + the viewer's stores); this harness stubs the session, so the scope is stubbed to its one store.
vi.mock('../src/lib/store-scope', () => ({
  storePageScope: async (_route: string, requested?: string) => ({
    actor: ACTOR,
    stores: [{ id: 'store-1', name: 'SmokeStore', code: 'SMK-1' }],
    storeId: requested ?? 'store-1',
  }),
  recordInScope: async () => true,
  listStoreIds: async () => undefined,
}));
vi.mock('../src/lib/session', () => ({
  requireSession: vi.fn(async () => ({ actor: ACTOR })),
}));

// T-448: the shared Dialog (inside EditableRecord) reads the address with usePathname/useSearchParams, so the mock must supply them.
vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} }),
  notFound: () => {
    throw new Error('notFound() called unexpectedly — every render fixture in this file resolves');
  },
}));

vi.mock('@/components/shell/Page', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  Page: ({ children }: { children: unknown }) => children,
}));

vi.mock('@/components/FilterRow', () => ({
  FilterRow: ({ children }: { children: unknown }) => children,
}));

const STORES_FIXTURE = [{ id: 'store-1', name: 'SmokeStore', code: 'SMK-1' }];
const withOrgPrincipalMock = vi.fn(async (_orgId: string, fn: (tx: unknown) => unknown) => fn({}));

vi.mock('../src/app/expenses/lib', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/app/expenses/lib')>();
  return {
    ...actual,
    listStores: vi.fn(async () => STORES_FIXTURE),
    withOrgPrincipal: (...args: [string, (tx: unknown) => unknown]) => withOrgPrincipalMock(...args),
  };
});

afterEach(() => {
  withOrgPrincipalMock.mockClear();
  withOrgPrincipalMock.mockImplementation(async (_orgId: string, fn: (tx: unknown) => unknown) => fn({}));
});

// ---------------------------------------------------------------------------------------------
// Markup helpers — same posture as t337/S6b: parse the real rendered HTML.
// ---------------------------------------------------------------------------------------------

const MUTED_TOKENS = 'block font-mono text-xs text-neutral-500 dark:text-neutral-400'.split(/\s+/);
const SNAKE_CASE_RE = /\b[a-z]+(?:_[a-z]+)+\b/g;

function stripTags(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x22;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&rsquo;/g, '’')
    .replace(/&ldquo;/g, '“')
    .replace(/&rdquo;/g, '”')
    .replace(/\s+/g, ' ')
    .trim();
}

function mutedSecondaryOccurrences(html: string): { text: string; index: number }[] {
  const re = /<(\w+)\s+class="([^"]*)">([^<]*)<\/\1>/g;
  const out: { text: string; index: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const classes = m[2]!.split(/\s+/);
    if (MUTED_TOKENS.every((t) => classes.includes(t))) out.push({ text: m[3]!.trim(), index: m.index });
  }
  return out;
}

/** Does `label` appear in the tag-stripped text just BEFORE `beforeIndex` in the raw html? */
function labelPrecedes(html: string, label: string, beforeIndex: number, window = 500): boolean {
  const start = Math.max(0, beforeIndex - window);
  return stripTags(html.slice(start, beforeIndex)).includes(label);
}

// =================================================================================================
// G1/G3 — admin/access-defaults grid (t337 fixture approach)
// =================================================================================================

vi.mock('../src/app/admin/access-defaults/actions', () => ({
  toggleDefaultAction: vi.fn(),
  retireStorePositionAction: vi.fn(),
  sameForEveryStoreAction: vi.fn(),
  copyDefaultsAction: vi.fn(),
}));

describe('G1 — every offerable capability shows its label; the raw key lives only in its muted secondary element, directly after the label', () => {
  it('DesktopGrid', async () => {
    const { DesktopGrid } = await import('../src/app/admin/access-defaults/grid');
    const { gridCapabilityGroups } = await import('../src/app/admin/access-defaults/lib');
    const positions = [{ id: 'pos-cashier', name: 'Cashier', isCanonical: true, holderCount: 2 }];
    const html = renderToStaticMarkup(
      DesktopGrid({
        storeId: 'store-1',
        positions,
        groups: gridCapabilityGroups(),
        activeDefaults: new Map(),
        overlapCounts: new Map(),
      }),
    );
    assertG1(html);
  });

  it('MobileSections', async () => {
    const { MobileSections } = await import('../src/app/admin/access-defaults/grid');
    const { gridCapabilityGroups } = await import('../src/app/admin/access-defaults/lib');
    const positions = [{ id: 'pos-cashier', name: 'Cashier', isCanonical: true, holderCount: 2 }];
    const html = renderToStaticMarkup(
      MobileSections({
        storeId: 'store-1',
        positions,
        groups: gridCapabilityGroups(),
        activeDefaults: new Map(),
        overlapCounts: new Map(),
      }),
    );
    assertG1(html);
  });
});

function assertG1(html: string): void {
  const visibleText = stripTags(html);
  for (const c of OFFERABLE_TO_POSITIONS) {
    expect(visibleText, `expected capabilityTitle("${c}") in visible text`).toContain(capabilityTitle(c));
  }

  const occurrences = mutedSecondaryOccurrences(html);
  // T-343 S6d — strengthened from set membership (S6b U1's own finding): a raw key rendered as
  // BOTH primary text AND inside a muted element passed the old "does some muted element have this
  // text" check regardless of the primary-text leak. Strip every muted-secondary element out of the
  // html first, then sweep what remains for a stray raw key — the same "strip-then-sweep" shape
  // `t343-s6b-admin-users-labels.test.ts`'s U1 uses.
  const withoutMutedElements = html.replace(/<(\w+)\s+class="([^"]*)">([^<]*)<\/\1>/g, (match, _tag, classAttr) => {
    const classes = (classAttr as string).split(/\s+/);
    return MUTED_TOKENS.every((t) => classes.includes(t)) ? '' : match;
  });
  const strayKeys = [...stripTags(withoutMutedElements).matchAll(SNAKE_CASE_RE)].map((m) => m[0]);
  expect(strayKeys, `raw key(s) found outside any muted secondary element: ${strayKeys.join(', ')}`).toEqual([]);

  // Spot-check ordering (label precedes its muted key) on a sample: the first, a middle, and the
  // last offerable capability — full coverage is proven by the "only inside a muted element" check
  // above; this proves the ONE relationship spec names explicitly ("directly after").
  const sample = [
    OFFERABLE_TO_POSITIONS[0]!,
    OFFERABLE_TO_POSITIONS[Math.floor(OFFERABLE_TO_POSITIONS.length / 2)]!,
    OFFERABLE_TO_POSITIONS[OFFERABLE_TO_POSITIONS.length - 1]!,
  ];
  for (const c of sample) {
    const occ = occurrences.find((o) => o.text === c);
    expect(occ, `expected a muted element for "${c}"`).toBeTruthy();
    expect(labelPrecedes(html, capabilityTitle(c), occ!.index), `label for "${c}" must precede its raw key`).toBe(true);
  }
}

describe('G3 — hidden capability values still equal the full offerable set (⛔ green now)', () => {
  it('DesktopGrid', async () => {
    const { DesktopGrid } = await import('../src/app/admin/access-defaults/grid');
    const { gridCapabilityGroups } = await import('../src/app/admin/access-defaults/lib');
    const positions = [{ id: 'pos-cashier', name: 'Cashier', isCanonical: true, holderCount: 2 }];
    const html = renderToStaticMarkup(
      DesktopGrid({
        storeId: 'store-1',
        positions,
        groups: gridCapabilityGroups(),
        activeDefaults: new Map(),
        overlapCounts: new Map(),
      }),
    );
    const values = new Set(
      [...html.matchAll(/<input type="hidden" name="capability" value="([^"]*)"/g)].map((m) => m[1]!),
    );
    expect(values).toEqual(new Set(OFFERABLE_TO_POSITIONS));
  });
});

// =================================================================================================
// I1/I2 — items pages
// =================================================================================================

const itemsListMock = vi.fn();
const pendingRequestsMock = vi.fn();
const duplicateCandidatesMock = vi.fn();
const getItemMock = vi.fn();
const itemPricesMock = vi.fn();
const sellabilityByStoreMock = vi.fn();
const unitHistoryExistsMock = vi.fn();

vi.mock('../src/app/items/lib', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/app/items/lib')>();
  return {
    ...actual,
    // T-737: the page asks for one page of the catalogue and the scanner exact-match; the rows still come from itemsListMock.
    listItemsPage: async (...a: unknown[]) => {
      const rows = ((await itemsListMock(...a)) ?? []) as unknown[];
      return { rows, total: rows.length, page: 1, pageSize: 50 };
    },
    lookupExactItem: async () => undefined,
    pendingRequests: (...a: unknown[]) => pendingRequestsMock(...a),
    // T-386 S4: the page asks for each pending request's render-time code; I1/I2 prove labels only, so an empty answer.
    pendingRequestCodes: async () => new Map(),
    duplicateCandidates: (...a: unknown[]) => duplicateCandidatesMock(...a),
    // T-443: the list page also reads the dismissed pairs, the kind counts and the variation parents; the item page its variations.
    dismissedPairs: async () => [],
    itemKindCounts: async () => ({}),
    variationsOf: async () => [],
    // T-502: the pages also read the expense-category options, an item's other names, and the admin gate for keeping them.
    expenseCategoryOptions: async () => [],
    expenseSubcategoryOptions: async () => [],
    aliasesOf: async () => [],
    mayDecideItemRequests: async () => true,
    getItem: (...a: unknown[]) => getItemMock(...a),
    itemPrices: (...a: unknown[]) => itemPricesMock(...a),
    sellabilityByStore: (...a: unknown[]) => sellabilityByStoreMock(...a),
    unitHistoryExists: (...a: unknown[]) => unitHistoryExistsMock(...a),
    // T-383 S2a: the Retire section's readout; I2 proves labels only, so an empty answer.
    retireReadout: async () => ({ onHand: [], activePosMaps: 0, activeRecipes: 0 }),
    // T-638: the price-to-stores block; I2 proves labels only (the item is not sold wholesale), so an empty answer.
    itemPriceToStores: async () => ({ base: { price: null, rule: null }, basis: null, viaManual: [] }),
    // T-378 S4 (DEF-600): the item page now asks the approve_item gate (withOrgPrincipal + authorize).
    // I2 proves only a label, so the gate is stubbed to allow.
    withOrgPrincipal: async (_orgId: string, fn: (tx: unknown) => unknown) => fn({}),
  };
});

vi.mock('@shareat/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shareat/auth')>();
  return { ...actual, authorize: vi.fn(async () => undefined), can: vi.fn(async () => true) };
});

vi.mock('../src/app/items/actions', () => ({
  approveItemRequestAction: vi.fn(),
  createItemAction: vi.fn(),
  mergeItemsAction: vi.fn(),
  rejectItemRequestAction: vi.fn(),
  requestItemAction: vi.fn(),
  clearStoreSellabilityAction: vi.fn(),
  setStoreSellabilityAction: vi.fn(),
  saveItemAction: vi.fn(),
  setItemStatusAction: vi.fn(),
  suggestItemCodeAction: vi.fn(),
  searchVariationParentsAction: vi.fn(async () => ({ options: [], more: false })),
  // T-443
  dismissDuplicatePairAction: vi.fn(),
  undoDuplicateDismissalAction: vi.fn(),
  // T-638: the price-to-stores form's live preview (imported by ItemPricingFields; the save is setBranchPriceAction, T-701 S2).
  previewItemPricingAction: vi.fn(),
}));

const whoSellsMock = vi.fn();
vi.mock('../src/app/ap/lib', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/app/ap/lib')>();
  return { ...actual, whoSells: (...a: unknown[]) => whoSellsMock(...a) };
});

describe('I1 — items list: meat_slab / meat_sliced show their label; the kind <select> is ITEM_KINDS', () => {
  it('renders labels, no "meat slab", no snake-case token', async () => {
    itemsListMock.mockResolvedValueOnce([
      {
        id: 'item-1',
        name: 'Pork belly (slab)',
        code: 'PORK-SLAB',
        kind: 'meat_slab',
        baseUnit: 'kg',
        status: 'active',
        isPurchasable: true,
        sellableRetail: false,
        sellableWholesale: true,
      },
    ]);
    pendingRequestsMock.mockResolvedValueOnce([
      {
        id: 'req-1',
        name: 'Pork belly (sliced)',
        code: 'PORK-SLICED',
        kind: 'meat_sliced',
        baseUnit: 'kg',
        reason: null,
        status: 'requested',
        similarWarning: null,
        requestedBy: 'actor-1',
        requestedAt: new Date('2026-01-01T00:00:00Z'),
        decidedBy: null,
        decidedAt: null,
        decisionNote: null,
        createdItemId: null,
      },
    ]);
    duplicateCandidatesMock.mockResolvedValueOnce([]);

    const { default: ItemsPage } = await import('../src/app/items/page');
    const html = renderToStaticMarkup(
      await ItemsPage({ searchParams: Promise.resolve({}) }),
    );
    const visibleText = stripTags(html);

    expect(visibleText).toContain(ITEM_KIND_LABEL.meat_slab);
    expect(visibleText).toContain(ITEM_KIND_LABEL.meat_sliced);
    expect(visibleText).not.toContain('meat slab');
    expect([...visibleText.matchAll(SNAKE_CASE_RE)]).toEqual([]);

    const selectBlock = /<select\s+name="kind"[^>]*>([\s\S]*?)<\/select>/.exec(html)?.[1];
    expect(selectBlock, 'expected the kind <select>').toBeTruthy();
    const optionValues = [...selectBlock!.matchAll(/<option[^>]*value="([^"]*)"/g)].map((m) => m[1]!);
    // T-446: concise placeholder, still blank and required: a kind is never silently chosen.
    expect(optionValues).toEqual(['', ...ITEM_KINDS]);
    const identityStart = html.indexOf('<div class="erp-form-tracks erp-item-identity">');
    expect(identityStart).toBeGreaterThanOrEqual(0);
    // FieldCheck adds per-field div wrappers; match the complete identity container, including those descendants.
    let depth = 0;
    let identityEnd = identityStart;
    for (const tag of html.slice(identityStart).matchAll(/<div\b[^>]*>|<\/div>/g)) {
      depth += tag[0].startsWith('</') ? -1 : 1;
      if (depth === 0) { identityEnd = identityStart + (tag.index ?? 0) + tag[0].length; break; }
    }
    const identity = html.slice(identityStart, identityEnd);
    for (const name of ['name', 'kind', 'baseUnit']) expect(identity).toContain(`name="${name}"`);
    const selling = /<div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">([\s\S]*?)<\/div>/.exec(html)?.[1] ?? '';
    for (const name of ['isPurchasable', 'sellableRetail', 'sellableWholesale']) expect(selling).toContain(`name="${name}"`);
    expect(/<option[^>]*value=""[^>]*>([^<]*)<\/option>/.exec(selectBlock!)?.[1]).toBe('Kind…');
  });
});

describe('I2 — item detail: a raw_material item shows "Raw material" (exact case)', () => {
  it('renders the label, not "raw material"', async () => {
    getItemMock.mockResolvedValueOnce({
      id: 'item-1',
      orgId: 'org-1',
      code: 'RAW-1',
      name: 'White onion',
      kind: 'raw_material',
      baseUnit: 'kg',
      status: 'active',
      costBasisItemId: null,
      isPurchasable: true,
      sellableRetail: false,
      sellableWholesale: false,
      notes: null,
      createdBy: 'actor-1',
      createdAt: new Date('2026-01-01T00:00:00Z'),
    });
    itemPricesMock.mockResolvedValueOnce({ history: [], movement: [], bySupplier: [] });
    whoSellsMock.mockResolvedValueOnce([]);
    sellabilityByStoreMock.mockResolvedValueOnce([]);
    unitHistoryExistsMock.mockResolvedValueOnce(false);

    const { default: ItemDetailPage } = await import('../src/app/items/[id]/page');
    const html = renderToStaticMarkup(
      await ItemDetailPage({ params: Promise.resolve({ id: 'item-1' }), searchParams: Promise.resolve({}) }),
    );
    const visibleText = stripTags(html);
    expect(visibleText).toContain('Raw material');
    expect(visibleText).not.toContain('raw material');
  });
});

// T-378 S4 G5 (DEF-600): the item page's gate must not swallow a non-authorization error. A DB fault
// while asking approve_item must fail the render, not show "Only a super-admin can change an item's unit."
// Killing mutant: the gate's catch returns false for every error (instead of rethrowing a non-AuthorizationError).
describe('G5 — item detail: a non-authorization error from the unit gate rejects the render', () => {
  it('rejects with the original error and never renders the super-admin sentence', async () => {
    getItemMock.mockResolvedValueOnce({
      id: 'item-1', orgId: 'org-1', code: 'RAW-1', name: 'White onion', kind: 'raw_material', baseUnit: 'kg',
      status: 'active', costBasisItemId: null, isPurchasable: true, sellableRetail: false, sellableWholesale: false,
      notes: null, createdBy: 'actor-1', createdAt: new Date('2026-01-01T00:00:00Z'),
    });
    itemPricesMock.mockResolvedValueOnce({ history: [], movement: [], bySupplier: [] });
    whoSellsMock.mockResolvedValueOnce([]);
    sellabilityByStoreMock.mockResolvedValueOnce([]);
    unitHistoryExistsMock.mockResolvedValueOnce(false);
    const { can } = await import('@shareat/auth');
    vi.mocked(can).mockRejectedValueOnce(new Error('boom'));

    const { default: ItemDetailPage } = await import('../src/app/items/[id]/page');
    await expect(
      ItemDetailPage({ params: Promise.resolve({ id: 'item-1' }), searchParams: Promise.resolve({}) }),
    ).rejects.toThrow('boom');
  });
});

// =================================================================================================
// R1/R2/R3 — inventory/usage pages
// =================================================================================================

const usageScreenDataMock = vi.fn();
const usageRecordDetailMock = vi.fn();

vi.mock('../src/app/inventory/usage/lib', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/app/inventory/usage/lib')>();
  return {
    ...actual,
    usageScreenData: (...a: unknown[]) => usageScreenDataMock(...a),
    // T-673 S1: the page asks whether the store lowers stock at each sale; these cases are about something else.
    saleStockNotice: async () => false,
    // T-401 S6 (release 2026-10-16): the page also reads the usage queue; an empty one (no variances, no drafts).
    usageQueueData: async (_orgId: string, _actor: unknown, _storeId: string, date: string) => ({ date, variances: [], drafts: [], cooked: [] }),
    usageRecordDetail: (...a: unknown[]) => usageRecordDetailMock(...a),
  };
});

vi.mock('../src/app/inventory/usage/actions', () => ({
  saveUsageDraftAction: vi.fn(),
  deleteUsageDraftAction: vi.fn(),
  postUsageAction: vi.fn(),
  voidUsageAction: vi.fn(),
}));

let capturedNewUsageFormProps: { reasons?: readonly { value: string; label: string }[] } | null = null;
vi.mock('../src/app/inventory/usage/NewUsageForm', () => ({
  NewUsageForm: (props: { reasons?: readonly { value: string; label: string }[] }) => {
    capturedNewUsageFormProps = props;
    return null;
  },
}));

describe('R1 — usage list: a damage_storage row shows its label; NewUsageForm gets {value,label} reasons; the form file imports nothing from @shareat/', () => {
  it('renders the label, captures reasons prop, and the source has no @shareat/ import', async () => {
    capturedNewUsageFormProps = null;
    usageScreenDataMock.mockResolvedValueOnce({
      locations: [{ id: 'loc-1', code: 'MAIN', name: 'Main room' }],
      departments: [],
      items: [{ id: 'item-1', code: 'PORK', name: 'Pork', baseUnit: 'kg' }],
      records: { total: 2, page: 1, pageSize: 50, counts: { all: 2, draft: 0, posted: 2, void: 0 }, rows: [
        {
          id: 'rec-1',
          kind: 'wastage',
          status: 'posted',
          usedOn: '2026-01-01',
          locationName: 'Main room',
          reasonCode: 'damage_storage',
          lineCount: 1,
        },
        // T-343 S6d — a null reasonCode (a plain usage record, not wastage — reasonCode is
        // wastage-only) renders the em dash the source already falls back to, pinned exactly
        // rather than left unexercised.
        {
          id: 'rec-2',
          kind: 'usage',
          status: 'posted',
          usedOn: '2026-01-02',
          locationName: 'Main room',
          reasonCode: null,
          lineCount: 1,
        },
      ] },
    });

    const { default: UsagePage } = await import('../src/app/inventory/usage/page');
    const html = renderToStaticMarkup(await UsagePage({ searchParams: Promise.resolve({}) }));
    const visibleText = stripTags(html);
    expect(visibleText).toContain(WASTAGE_REASON_LABEL.damage_storage);
    expect(visibleText).not.toContain('damage storage');

    // T-674 b2: the kit DataTable cell holds a muted <span>; the Reason column is the only muted span in this table.
    const reasonCells = [...html.matchAll(/<span class="text-muted">([\s\S]*?)<\/span>/g)].map(
      (m) => stripTags(m[1]!),
    ).filter((c) => c !== 'From' && c !== 'To'); // T-737 S4: the range fields' labels are muted spans too
    expect(reasonCells, 'expected one Reason cell per record').toHaveLength(2);
    expect(reasonCells[0]).toBe(WASTAGE_REASON_LABEL.damage_storage);
    expect(reasonCells[1]).toBe('—');

    expect(capturedNewUsageFormProps).toBeTruthy();
    const reasons = capturedNewUsageFormProps!.reasons ?? [];
    expect(reasons.map((r) => r.value)).toEqual([...WASTAGE_REASONS]);
    for (const r of reasons) expect(r.label).toBe(WASTAGE_REASON_LABEL[r.value as keyof typeof WASTAGE_REASON_LABEL]);

    const formPath = join(dirname(fileURLToPath(new URL(import.meta.url))), '..', 'src', 'app', 'inventory', 'usage', 'NewUsageForm.tsx');
    const source = readFileSync(formPath, 'utf8');
    expect(source).not.toMatch(/from ['"]@shareat\//);
  });
});

describe('R2/R3 — usage detail: prep_loss shows its label; an out-of-enum reasonCode humanises rather than blank/raw', () => {
  it('R2: prep_loss', async () => {
    usageRecordDetailMock.mockResolvedValueOnce({
      record: {
        id: 'rec-1',
        orgId: 'org-1',
        storeId: 'store-1',
        locationId: 'loc-1',
        kind: 'wastage',
        status: 'draft',
        usedOn: '2026-01-01',
        departmentId: null,
        reasonCode: 'prep_loss',
        adjustmentReason: null,
        chargePersonId: null,
        postedAt: null,
        postedBy: null,
        voidedAt: null,
        voidedBy: null,
        voidReason: null,
        createdBy: 'actor-1',
        createdAt: new Date('2026-01-01T00:00:00Z'),
      },
      locationName: 'Main room',
      lines: [],
    });
    const { default: UsageRecordPage } = await import('../src/app/inventory/usage/[id]/page');
    const html = renderToStaticMarkup(
      await UsageRecordPage({ params: Promise.resolve({ id: 'rec-1' }), searchParams: Promise.resolve({}) }),
    );
    const visibleText = stripTags(html);
    expect(visibleText).toContain(WASTAGE_REASON_LABEL.prep_loss);
    expect(visibleText).not.toContain('prep loss');
  });

  it('R3 (⛔): an out-of-enum reasonCode ("legacy_code") humanises to "Legacy code", not blank and not the raw key', async () => {
    usageRecordDetailMock.mockResolvedValueOnce({
      record: {
        id: 'rec-2',
        orgId: 'org-1',
        storeId: 'store-1',
        locationId: 'loc-1',
        kind: 'wastage',
        status: 'draft',
        usedOn: '2026-01-01',
        departmentId: null,
        reasonCode: 'legacy_code',
        adjustmentReason: null,
        chargePersonId: null,
        postedAt: null,
        postedBy: null,
        voidedAt: null,
        voidedBy: null,
        voidReason: null,
        createdBy: 'actor-1',
        createdAt: new Date('2026-01-01T00:00:00Z'),
      },
      locationName: 'Main room',
      lines: [],
    });
    const { default: UsageRecordPage } = await import('../src/app/inventory/usage/[id]/page');
    const html = renderToStaticMarkup(
      await UsageRecordPage({ params: Promise.resolve({ id: 'rec-2' }), searchParams: Promise.resolve({}) }),
    );
    const visibleText = stripTags(html);
    expect(visibleText).toContain('Legacy code');
    expect(visibleText).not.toContain('legacy code');
    expect(visibleText).not.toContain('legacy_code');
  });
});

// =================================================================================================
// D1 — commissary/discrepancies
// =================================================================================================

vi.mock('../src/app/commissary/discrepancies/actions', () => ({
  deferDiscrepancyAction: vi.fn(),
  resolveDiscrepancyAction: vi.fn(),
}));

/** The Nth record block (0-indexed), matching `rows[N]`'s render order: one `<tbody>` per discrepancy. */
function articleAt(html: string, n: number): string {
  const parts = html.split('<tbody');
  const part = parts[n + 1];
  expect(part, `expected a record <tbody> at index ${n}`).toBeTruthy();
  return '<tbody' + part!;
}

/** The record's own status cell (the 4th cell of its first row): the Badge word plus any disposition suffix. */
function statusSpanOf(articleHtml: string): string {
  const cells = [...articleHtml.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)];
  expect(cells.length, 'expected the status cell').toBeGreaterThanOrEqual(4);
  return stripTags(cells[3]![1]!).trim();
}

describe('D1 — a resolved late_receipt row shows "Late receipt" in the status line and the resolved sentence; an open, undecided row offers every disposition and shows no disposition suffix', () => {
  it('renders the label in both places, the select carries every DISCREPANCY_DISPOSITIONS value, and null stays empty', async () => {
    withOrgPrincipalMock.mockResolvedValueOnce({
      // T-737 S4: the page reads { open, resolved } (open ones always, resolved ones one page); order on screen = open first, then resolved.
      resolved: { total: 1, page: 1, pageSize: 50, rows: [
        {
          id: 'disc-1',
          status: 'resolved',
          disposition: 'late_receipt',
          quantity: '5',
          value: '100.00',
          deferredTo: null,
          itemName: 'Pork belly',
          unit: 'kg',
          orderId: 'order-1',
          orderDate: '2026-01-01',
          branchName: 'SmokeStore Two',
          note: null,
        },
      ] },
      open: [
        // T-343 S6d — an OPEN, undecided row: makes the disposition <select> render at all (D1
        // used to fixture only a resolved row, where the select never appears), and its own
        // status line is :137's null arm — no " · …" suffix.
        {
          id: 'disc-2',
          direction: 'short',
          status: 'open',
          disposition: null,
          quantity: '2',
          value: '40.00',
          deferredTo: null,
          itemName: 'Pork belly',
          unit: 'kg',
          orderId: 'order-2',
          orderDate: '2026-01-02',
          branchName: 'SmokeStore Two',
          note: null,
        },
        // T-372 S6 — an OPEN, undecided OVER row: the screen offers it its own set (direction filter).
        {
          id: 'disc-3',
          direction: 'over',
          status: 'open',
          disposition: null,
          quantity: '2',
          value: '40.00',
          deferredTo: null,
          itemName: 'Pork belly',
          unit: 'kg',
          orderId: 'order-3',
          orderDate: '2026-01-03',
          branchName: 'SmokeStore Two',
          note: null,
        },
      ],
      people: [],
      canResolve: true,
      canChargeStaff: true,
    });

    const { default: DiscrepanciesPage } = await import('../src/app/commissary/discrepancies/page');
    const html = renderToStaticMarkup(await DiscrepanciesPage({ searchParams: Promise.resolve({}) }));
    const visibleText = stripTags(html);
    const label = DISCREPANCY_DISPOSITION_LABEL.late_receipt;
    const occurrences = visibleText.split(label).length - 1;
    expect(occurrences, 'expected the label in both the status line and the resolved sentence').toBeGreaterThanOrEqual(2);
    expect(visibleText).not.toContain('late_receipt');

    // :137's null arm — disc-2 (open, no disposition): the status span is exactly "Open", no
    // " · …" suffix leaking a raw key or an empty separator.
    expect(statusSpanOf(articleAt(html, 0))).toBe('Open');

    // T-343 S5.5n audit — a RESOLVED row with a NULL disposition is unreachable in practice
    // (`trade_discrepancies_resolved_shape_check`, `packages/db/schema/trade-discrepancies.ts:117`
    // requires a resolved row to carry one), so :151's null-disposition arm was pinning a state
    // the real domain can never produce. Dropped rather than fixtured against an impossible state.

    // The select now renders (disc-2 is open) — its option set is exactly DISCREPANCY_DISPOSITIONS,
    // as a SET: the screen orders them by frequency of use (loss, charge, audit, late_receipt),
    // not the const's own declaration order, and this pins membership, not that ordering.
    // T-372 S6 — the set is now PER DIRECTION (the screen filters by `row.direction`): a SHORT row offers
    // audit/loss/charge/late_receipt only, an OVER row offers extra_dispatch/return/audit only. Both are
    // asserted, so the filter is pinned and cannot be loosened to "every disposition" without a red.
    const selectBlocks = [...html.matchAll(/<select\s+name="disposition"[^>]*>([\s\S]*?)<\/select>/g)].map((m) => m[1]!);
    expect(selectBlocks, 'expected one disposition <select> per open row (disc-2 short, disc-3 over)').toHaveLength(2);
    const optionsOf = (block: string) => [...block.matchAll(/<option[^>]*value="([^"]*)"/g)].map((m) => m[1]!).filter((v) => v !== '');
    expect(new Set(optionsOf(selectBlocks[0]!)), 'a SHORT row').toEqual(new Set(['audit', 'loss', 'charge', 'late_receipt']));
    expect(new Set(optionsOf(selectBlocks[1]!)), 'an OVER row').toEqual(new Set(['extra_dispatch', 'return', 'audit']));
    // every offered value is a real disposition
    for (const v of [...optionsOf(selectBlocks[0]!), ...optionsOf(selectBlocks[1]!)]) {
      expect(DISCREPANCY_DISPOSITIONS as readonly string[]).toContain(v);
    }
  });
});

// =================================================================================================
// OW1 — wastage
// =================================================================================================

vi.mock('../src/app/wastage/actions', () => ({
  recordOrderWastageAction: vi.fn(),
}));

describe('OW1 — a recent platform_paid row shows "Platform paid"; a null-disposition row renders no disposition text', () => {
  it('renders the label; null stays blank', async () => {
    withOrgPrincipalMock
      .mockResolvedValueOnce({
        open: [],
        channels: [],
        monitor: null,
        recent: [
          {
            id: 'ow-1',
            orgId: 'org-1',
            storeId: 'store-1',
            salesDayId: 'sd-1',
            channelId: 'ch-1',
            channel: 'Foodpanda',
            orderRef: 'FP-100',
            typeMode: 'instant' as const,
            amount: '150.00',
            reason: 'Remade order',
            status: 'resolved' as const,
            disposition: 'platform_paid' as const,
            autoCharged: false,
            settlementId: null,
            journalEntryId: null,
            openedAt: new Date('2026-01-01T00:00:00Z'),
            resolvedAt: new Date('2026-01-02T00:00:00Z'),
            resolvedBy: 'actor-1',
            createdBy: 'actor-1',
          },
          {
            id: 'ow-2',
            orgId: 'org-1',
            storeId: 'store-1',
            salesDayId: 'sd-1',
            channelId: 'ch-1',
            channel: 'Foodpanda',
            orderRef: 'FP-101',
            typeMode: 'instant' as const,
            amount: '80.00',
            reason: 'Remade order',
            status: 'resolved' as const,
            disposition: null,
            autoCharged: false,
            settlementId: null,
            journalEntryId: null,
            openedAt: new Date('2026-01-01T00:00:00Z'),
            resolvedAt: new Date('2026-01-02T00:00:00Z'),
            resolvedBy: 'actor-1',
            createdBy: 'actor-1',
          },
        ],
      })
      .mockResolvedValueOnce({ businessDates: new Map(), settlements: [], canRecord: true });

    const { default: WastagePage } = await import('../src/app/wastage/page');
    const html = renderToStaticMarkup(await WastagePage({ searchParams: Promise.resolve({}) }));
    const visibleText = stripTags(html);
    expect(visibleText).toContain(ORDER_WASTAGE_DISPOSITION_LABEL.platform_paid);
    expect(visibleText).not.toContain('platform_paid');

    // T-343 S6d — pin the exact cell, not just "the word null is absent": "not.toContain('null')"
    // alone cannot tell an empty cell apart from a stray leaked character. Both `recent` rows are
    // resolved, so both land in "Recent history" — its Disposition <td> is the only column on this
    // page sharing this exact class string (the OPEN table's Order-ref column shares it too, but
    // this fixture's `open: []` keeps that table off the page).
    const dispositionCells = [...html.matchAll(/<td class="border-t border-surface-border px-4 py-2 text-neutral-600 dark:text-neutral-400">([\s\S]*?)<\/td>/g)].map(
      (m) => stripTags(m[1]!),
    );
    expect(dispositionCells, 'expected one Disposition cell per recent row').toHaveLength(2);
    expect(dispositionCells[0]).toBe(ORDER_WASTAGE_DISPOSITION_LABEL.platform_paid);
    expect(dispositionCells[1]).toBe('');

    // T-343 S6d — the "Record a wastage" form's own disposition <select> deliberately excludes
    // `charged` (the comment above it: charging a person needs an allocation, offered only on the
    // detail page) and adds a blank "leave blank" option, so this is an exact array, not a
    // DISCREPANCY_DISPOSITIONS-style set-of-the-full-enum check.
    const recordSelectBlock = /<select name="disposition"[^>]*>([\s\S]*?)<\/select>/.exec(html)?.[1];
    expect(recordSelectBlock, 'expected the "Record a wastage" disposition <select>').toBeTruthy();
    const recordOptionValues = [...recordSelectBlock!.matchAll(/<option[^>]*value="([^"]*)"/g)].map((m) => m[1]!);
    expect(recordOptionValues).toEqual(['', 'absorbed']); // T-716: platform_paid is never offered
  });
});
