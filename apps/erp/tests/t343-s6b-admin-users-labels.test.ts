/**
 * T-343 S6b — `/admin/users` shows labels, and says "now held in their own right" only after it
 * is (DEF-431). docs/tasks/343-def-417-human-readable-refusals.md §S6b (design rules §S6, :1082-1146).
 *
 * ⛔ TESTER, not BUILDER. `admin/users/page.tsx`, `[personId]/page.tsx` and `actions.ts` still show
 * raw keys (`role.replace(/_/g, ' ')`, `{g.grantName}` in `font-mono`), the pre-click "now held"
 * sentence is still there, and `actions.ts` never reads `intent`. Every U/A leg below is expected
 * red until the builder lands S6b. **S6a is already built** (`capabilityTitle`/`ROLE_LABEL` exist
 * on `packages/auth/src/capabilities.ts` and are exported from its barrel) — none of this file's
 * red is an S6a artifact; every red here is a genuine, S6b-only assertion.
 *
 * Harness: `renderToStaticMarkup(await UserAccessPage({ params, searchParams }))`, per
 * `t337-access-defaults-grid-render.test.ts`'s header, for U1-U5; the t337-actions harness
 * (RedirectSignal, mocked `next/navigation`, session, `withOrgPrincipal`), per
 * `t337-access-defaults-actions.test.ts`, for A1-A6. **Expected labels are imported from
 * `packages/auth/src/capabilities.ts` and `errors.ts` directly** — never typed in, and never read
 * through the `@shareat/auth` BARREL this file also mocks (partially) for the real page/actions
 * code, so a test bug in the expectation can never share the same wrong value as a bug under test.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  ROLES,
  ROLE_LABEL,
  capabilityTitle,
  type Capability,
  type Role,
} from '../../../packages/auth/src/capabilities';
import { AuthorizationError } from '../../../packages/auth/src/errors';
import { paramsOf } from './helpers/flash-jar';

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
    throw new Error('notFound() called unexpectedly — every render fixture in this file resolves a detail');
  },
}));

const ACTOR = { orgId: 'org-1', personId: 'actor-admin-1' };

vi.mock('../src/lib/session', () => ({
  requireActor: vi.fn(async () => ACTOR),
  clearSessionCookie: vi.fn(async () => {}),
}));

const requirePageAccessMock = vi.fn();
requirePageAccessMock.mockResolvedValue({ actor: ACTOR, refusal: null });
vi.mock('../src/lib/page-access', () => ({
  requirePageAccess: (...args: unknown[]) => requirePageAccessMock(...args),
}));

// `actions.ts` imports `@/lib/constraint-messages` via `apps/erp`'s own tsconfig path, which the
// ROOT `vitest.config.mts` never registers as a resolve alias (t337-access-defaults-actions.test.ts's
// own header note). Mocking the bare specifier sidesteps the gap.
vi.mock('@/lib/constraint-messages', () => ({
  errorMessage: (err: unknown) => (err instanceof Error ? err.message : String(err)),
}));

// Same gap, for the `Page` shell every route under `admin/users` renders through.
// T-771 S5: the page reads the top-bar store through this helper (it pulls in the DB layer); here it answers the first store.
vi.mock('../src/lib/viewing-store-page', () => ({ viewingStoreFor: async (_a: unknown, _r: unknown, stores: readonly { id: string }[]) => ({ storeId: stores[0]!.id }) }));
vi.mock('@/components/shell/Page', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  Page: ({ children }: { children: unknown }) => children,
}));

vi.mock('@shareat/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shareat/db')>();
  return {
    ...actual,
    accessRepo: {
      ...actual.accessRepo,
      revokeGrantById: vi.fn(async () => {}),
      storeBelongsToOrg: vi.fn(async () => true),
      // A6's revoke branch calls the REAL authorize() (grantCapabilityAsActor is the only
      // @shareat/auth override) — 'grant_capability' is org-scoped and CAPABILITY_MATRIX grants it
      // to 'admin', so this is the only DB lookup authorize()'s success path needs here.
      activeRoleForPerson: vi.fn(async () => ({ role: 'admin', accountStatus: 'active' })),
    },
    // T-688: authorize() now also reads the person's blocks (one lookup, after the role); nobody is blocked in this fixture.
    personCapabilityBlocksRepo: { ...actual.personCapabilityBlocksRepo, hasActiveBlock: vi.fn(async () => false) },
    // T-412: revoking a grant asks for its title to be retyped; the server loads the grant's name (stubbed here: 'void_expense').
    destructiveTargetsRepo: { targetOf: vi.fn(async () => ({ storeId: null, name: 'void_expense', status: null })) },
  };
});

// Exactly the spec's own mock (S6b TESTER-paths note) — everything else real, including
// `capabilityTitle`/`ROLE_LABEL`/`CAPABILITY_SCOPE` the page itself renders with.
// T-695: the page renders the async Permissions server component (it reads the DB); stubbed here.
vi.mock('../src/app/admin/users/[personId]/permissions', () => ({ PermissionsSection: () => null }));

vi.mock('@shareat/auth', async (orig) => ({
  ...(await orig<typeof import('@shareat/auth')>()),
  grantCapabilityAsActor: vi.fn(),
}));

const userDetailMock = vi.fn();
const listUsersMock = vi.fn();
vi.mock('../src/app/admin/users/lib', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/app/admin/users/lib')>();
  return {
    ...actual,
    userDetail: (...args: unknown[]) => userDetailMock(...args),
    listUsers: (...args: unknown[]) => listUsersMock(...args),
    // Same passthrough t337-access-defaults-actions.test.ts uses — no real transaction, no real DB.
    withOrgPrincipal: async (_orgId: string, fn: (tx: unknown) => unknown) => fn({}),
  };
});

// ---------------------------------------------------------------------------------------------
// Fixtures — two targets, per spec's own TESTER-paths note.
// ---------------------------------------------------------------------------------------------

const STAFF_PERSON_ID = 'person-staff-1';
const OTHER_ACTOR = { orgId: 'org-1', personId: 'actor-admin-1' };

function staffDetail() {
  return {
    person: {
      id: STAFF_PERSON_ID,
      orgId: 'org-1',
      displayName: 'Jamie Cruz',
      isActive: true,
      kind: 'employee' as const,
      role: 'staff' as Role,
      grantedAt: new Date('2026-01-01T00:00:00Z'),
      storeScopeCount: 1,
      activeGrantCount: 2,
    },
    stores: [{ id: 'store-1', name: 'SmokeStore', code: 'SMK-1', inScope: true }],
    grants: [
      {
        id: 'grant-1',
        personId: STAFF_PERSON_ID,
        grantName: 'record_sale',
        grantedBy: 'actor-admin-1',
        grantedAt: new Date('2026-01-02T00:00:00Z'),
        revokedAt: null,
        grantSource: 'grant' as const,
        sourceRef: null,
        storeId: null,
        revokeReason: null,
        positionSource: null,
      },
      {
        id: 'grant-2',
        personId: STAFF_PERSON_ID,
        grantName: 'submit_sales_day',
        grantedBy: null,
        grantedAt: new Date('2026-01-02T00:00:00Z'),
        revokedAt: null,
        grantSource: 'position' as const,
        sourceRef: 'posdefault-1',
        storeId: 'store-1',
        revokeReason: null,
        positionSource: {
          id: 'posdefault-1',
          positionId: 'pos-cashier',
          positionName: 'Cashier',
          storeId: 'store-1',
          storeName: 'SmokeStore',
          revokedAt: null,
        },
      },
      {
        id: 'grant-3',
        personId: STAFF_PERSON_ID,
        grantName: 'void_sales_day',
        grantedBy: 'actor-admin-1',
        grantedAt: new Date('2026-01-01T00:00:00Z'),
        revokedAt: new Date('2026-01-05T00:00:00Z'),
        grantSource: 'grant' as const,
        sourceRef: null,
        storeId: null,
        revokeReason: 'no longer needed',
        positionSource: null,
      },
    ],
    credentials: [] as never[],
    openJobs: [] as never[],
  };
}

const SUPER_PERSON_ID = 'person-super-1';

function superAdminDetail() {
  return {
    person: {
      id: SUPER_PERSON_ID,
      orgId: 'org-1',
      displayName: 'Alex Ramirez',
      isActive: true,
      kind: 'employee' as const,
      role: 'super_admin' as Role,
      grantedAt: new Date('2026-01-01T00:00:00Z'),
      storeScopeCount: 0,
      activeGrantCount: 0,
    },
    stores: [] as never[],
    grants: [] as never[],
    credentials: [] as never[],
    openJobs: [] as never[],
  };
}

// ---------------------------------------------------------------------------------------------
// Markup helpers — same posture as t337-access-defaults-grid-render.test.ts: parse the real
// rendered HTML, never re-derive what the page "should" produce.
// ---------------------------------------------------------------------------------------------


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

const SNAKE_CASE_RE = /\b[a-z]+(?:_[a-z]+)+\b/g;

// Audit note (t337-access-defaults-actions.test.ts precedent): the FIRST dynamic import of a
// module this size (drags in schema/domain/auth/drizzle for a fresh transform under load)
// routinely exceeds vitest's 5000ms default test timeout even though the assertions are correct.
// Hoisted to `beforeAll` with a generous timeout so every `it` reuses the same cached import.
let UserAccessPage: typeof import('../src/app/admin/users/[personId]/page').default;
let UsersPage: typeof import('../src/app/admin/users/page').default;
let lib: typeof import('../src/app/admin/users/lib');
let actions: typeof import('../src/app/admin/users/actions');
let authModule: typeof import('@shareat/auth');

beforeAll(async () => {
  UserAccessPage = (await import('../src/app/admin/users/[personId]/page')).default;
  UsersPage = (await import('../src/app/admin/users/page')).default;
  lib = await import('../src/app/admin/users/lib');
  actions = await import('../src/app/admin/users/actions');
  authModule = await import('@shareat/auth');
}, 30_000);

async function renderUserAccessPage(
  personId: string,
  actor: { orgId: string; personId: string } = OTHER_ACTOR,
): Promise<string> {
  requirePageAccessMock.mockResolvedValueOnce({ actor, refusal: null });
  const element = await UserAccessPage({
    params: Promise.resolve({ personId }),
    searchParams: Promise.resolve({}),
  });
  return renderToStaticMarkup(element);
}

async function renderUsersListPage(): Promise<string> {
  requirePageAccessMock.mockResolvedValueOnce({ actor: OTHER_ACTOR, refusal: null });
  const element = await UsersPage({ searchParams: Promise.resolve({}) });
  return renderToStaticMarkup(element);
}

// =================================================================================================
// U1-U5 — render legs
// =================================================================================================

describe('U1 — held/revoked capabilities show the label; the raw key appears only in value=/name= attributes, never in visible text', () => {
  // T-695: the card moved into the Permissions table (permissions.tsx); the rule is pinned here on the pure functions
  // (capabilityTitle, grantableCapabilitiesFor, foldActiveGrants) plus a sweep of the rendered page text.
  it('staff target', async () => {
    userDetailMock.mockResolvedValueOnce(staffDetail());
    const html = await renderUserAccessPage(STAFF_PERSON_ID);

    // T-589 B5 (BOSS ruling): the raw key is not shown at all. Strip every attribute value out of the markup, then sweep what
    // is LEFT for snake_case tokens: the key is hidden from the reader iff this is empty.
    const visibleOnly = stripTags(html.replace(/<[^>]*>/g, (tag) => tag.replace(/\s[\w:-]+="[^"]*"/g, '')));
    const strayKeys = [...visibleOnly.matchAll(SNAKE_CASE_RE)].map((m) => m[0]);
    expect(strayKeys, `raw key(s) shown in visible text: ${strayKeys.join(', ')}`).toEqual([]);

    // Every capability the person could be given has a label, and the label is never the raw key.
    const keys = new Set<string>(['record_sale', 'submit_sales_day', 'void_sales_day', ...lib.grantableCapabilitiesFor('staff' as Role)]);
    for (const key of keys) {
      expect(capabilityTitle(key), `${key}: label`).not.toMatch(/_/);
      expect(capabilityTitle(key), `${key}: label is not the key`).not.toBe(key);
    }

    // The folded active list keeps the raw key on the grant (what a form posts) and the label is a separate thing.
    const active = staffDetail().grants.filter((g) => g.revokedAt === null);
    const folded = lib.foldActiveGrants(active as never);
    expect(folded.map((f) => f.grant.grantName).sort()).toEqual(['record_sale', 'submit_sales_day']);
  });
});

describe('U2 — the position-sourced grant is an uncovered position line (the one that could be held in their own right) and shows no pre-click "now held" sentence', () => {
  // T-695: the card moved into the Permissions table (permissions.tsx); the rule is pinned here on the pure function
  it('staff target', async () => {
    userDetailMock.mockResolvedValueOnce(staffDetail());
    const html = await renderUserAccessPage(STAFF_PERSON_ID);
    expect(stripTags(html)).not.toContain('now held in their own right');

    // T-349 S2 (DEF-456): the store is taken from the position row's OWN grant (`staffDetail()`'s `submit_sales_day` row is `grant-2`).
    const active = staffDetail().grants.filter((g) => g.revokedAt === null);
    const folded = lib.foldActiveGrants(active as never);
    const line = folded.find((f) => f.grant.grantName === 'submit_sales_day');
    expect(line, 'expected an uncovered position line for submit_sales_day').toBeTruthy();
    expect(line!.grant.id).toBe('grant-2');
    expect(line!.grant.grantSource).toBe('position');
    expect(lib.canRevokeHere(line!.grant)).toBe(false);
    expect(lib.positionProvenanceLine(line!.grant.positionSource)).toBe('via Cashier at SmokeStore');
    expect(lib.grantSourceLabel('grant')).toBe('hand-granted');
    // record_sale is a hand grant (grant-1): revocable.
    expect(lib.canRevokeHere(folded.find((f) => f.grant.id === 'grant-1')!.grant)).toBe(true);
    // header: one inherited (the position row), one granted
    expect(lib.grantSummaryLine(folded.map((f) => f.grant))).toBe('1 inherited from positions · 1 granted');
  });
});

describe('U3 — no "Hold in their own right" control on the page, self or not (the card moved into the Permissions table)', () => {
  // T-695: the card moved into the Permissions table (permissions.tsx); the rule is pinned here on the page text
  it('staff target, actor = person', async () => {
    userDetailMock.mockResolvedValueOnce(staffDetail());
    const html = await renderUserAccessPage(STAFF_PERSON_ID, { orgId: 'org-1', personId: STAFF_PERSON_ID });
    expect(stripTags(html)).not.toContain('Hold in their own right');
  });

  it('floor: a non-self render of the SAME fixture no longer shows the old card either', async () => {
    userDetailMock.mockResolvedValueOnce(staffDetail());
    const html = await renderUserAccessPage(STAFF_PERSON_ID, OTHER_ACTOR);
    const visibleText = stripTags(html);
    expect(visibleText).not.toContain('Hold in their own right');
    expect(visibleText).not.toContain('Capability grants');
    expect(visibleText).not.toContain('Extra capability grants');
  });
});

describe('U4 — form contract: capability keys the grant list carries are raw keys (Invariant 18)', () => {
  // T-695: the card moved into the Permissions table (permissions.tsx); the rule is pinned here on the pure functions
  it('staff target', () => {
    const offerable = lib.grantableCapabilitiesFor('staff' as Role);
    expect(offerable.length).toBeGreaterThan(0);
    // Every offered capability is a raw key (snake_case or a single word), never a label.
    for (const c of offerable) expect(c, `${c} is a raw key`).toBe(c.toLowerCase().replace(/\s+/g, '_'));
    // The held grants keep their raw key (what a form posts), with a label derived separately.
    const active = staffDetail().grants.filter((g) => g.revokedAt === null);
    const folded = lib.foldActiveGrants(active as never);
    for (const f of folded) expect(capabilityTitle(f.grant.grantName)).not.toBe(f.grant.grantName);
    expect(folded.map((f) => f.grant.grantName)).toEqual(expect.arrayContaining(['record_sale', 'submit_sales_day']));
  });
});

describe('U5 — role labels: detail page text + role <select>, and the list page', () => {
  it('super_admin target: detail page shows "Super admin" (exact case), and the role <select> is ROLES/ROLE_LABEL', async () => {
    userDetailMock.mockResolvedValueOnce(superAdminDetail());
    const html = await renderUserAccessPage(SUPER_PERSON_ID);
    const visibleText = stripTags(html);
    expect(visibleText).toContain('Super admin');
    expect(visibleText).not.toContain('super admin');

    const selectBlock = /<select\b[^>]*name="role"[^>]*>([\s\S]*?)<\/select>/.exec(html)?.[1];
    expect(selectBlock, 'expected the role <select>').toBeTruthy();
    const options = [...selectBlock!.matchAll(/<option\s+value="([^"]*)"[^>]*>([^<]*)<\/option>/g)]
      .map(([, value, text]) => ({ value: value!, text: text!.trim() }))
      .filter((o) => o.value !== '');
    expect(options.map((o) => o.value).sort()).toEqual([...ROLES].sort());
    for (const o of options) {
      expect(o.text).toBe(ROLE_LABEL[o.value as Role]);
    }
  });

  it('list page: a super-admin row shows "Super admin", not "super admin"', async () => {
    listUsersMock.mockResolvedValueOnce({ total: 1, page: 1, pageSize: 50, rolelessTotal: 0, rows: [
      {
        id: SUPER_PERSON_ID,
        displayName: 'Alex Ramirez',
        isActive: true,
        role: 'super_admin' as Role,
        storeScopeCount: 0,
        activeGrantCount: 0,
      },
    ] });
    const html = await renderUsersListPage();
    const visibleText = stripTags(html);
    expect(visibleText).toContain('Super admin');
    expect(visibleText).not.toContain('super admin');
  });
});

// =================================================================================================
// A1-A6 — action legs (t337-actions harness)
// =================================================================================================

async function expectRedirectTo(action: () => Promise<void>): Promise<string> {
  try {
    await action();
    throw new Error('expected the action to redirect, but it returned normally');
  } catch (err) {
    if (!(err instanceof RedirectSignal)) throw err;
    return err.to;
  }
}

function grantFormData(overrides: {
  personId?: string;
  capabilities?: string[];
  intent?: string;
  positionGrantId?: string;
}): FormData {
  const fd = new FormData();
  fd.set('personId', overrides.personId ?? 'person-1');
  fd.set('granted', 'true');
  for (const c of overrides.capabilities ?? ['record_sale']) fd.append('capability', c);
  if (overrides.intent) fd.set('intent', overrides.intent);
  // T-349 S2 (DEF-456) ruled edit — the hidden field the hold form now carries.
  if (overrides.positionGrantId) fd.set('positionGrantId', overrides.positionGrantId);
  return fd;
}

function revokeFormData(overrides: { personId?: string; grantId?: string; reason?: string }): FormData {
  const fd = new FormData();
  fd.set('personId', overrides.personId ?? 'person-1');
  fd.set('granted', 'false');
  fd.set('grantId', overrides.grantId ?? 'grant-1');
  fd.set('reason', overrides.reason ?? 'no longer needed');
  fd.set('confirmName', capabilityTitle('void_expense'));
  return fd;
}
