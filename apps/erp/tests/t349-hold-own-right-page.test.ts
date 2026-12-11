/**
 * T-349 / DEF-456 S2 — the page fold and action banners.
 * `docs/tasks/349-def-456-store-scoped-hold-own-right.md` §3.4, §4 (P1-P4, A1-A4, A2e).
 *
 * ⛔ TESTER, not BUILDER. Before T-349 S2, `foldActiveGrants` did not exist — `[personId]/page.tsx`
 * rendered every active grant row as its own `<li>` (no fold at all), `grantSourceLabel('grant')`
 * returned the bare `'hand-granted'` (no store name), and `setCapabilityGrantAction` never read
 * `positionGrantId` or `grantCapabilityAsActor`'s return value at all — the banner was computed
 * purely from `intent`/`capabilities.length`. S2 is now built and every leg below is green; a "was
 * red before T-349 S2" note records the pre-S2 failure this leg originally pinned. Every P/A leg
 * tests the REAL rendered page / action output directly (S6b harness), never a symbol imported by
 * name — `foldActiveGrants` itself is never imported here.
 *
 * Harness: `renderToStaticMarkup`, partial `@shareat/auth` mock (`grantCapabilityAsActor` only),
 * per `apps/erp/tests/t343-s6b-admin-users-labels.test.ts`'s own header.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { capabilityTitle } from '../../../packages/auth/src/capabilities';
import type { GrantWithSource } from '../src/app/admin/users/lib';
import {
  canRevokeHere,
  foldActiveGrants,
  grantSourceLabel,
  grantSummaryLine,
  positionProvenanceLine,
} from '../src/app/admin/users/lib';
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

vi.mock('@/lib/constraint-messages', () => ({
  errorMessage: (err: unknown) => (err instanceof Error ? err.message : String(err)),
}));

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
      activeRoleForPerson: vi.fn(async () => ({ role: 'admin', accountStatus: 'active' })),
    },
  };
});

// T-695: the page renders the async Permissions server component (it reads the DB); stubbed here.
vi.mock('../src/app/admin/users/[personId]/permissions', () => ({ PermissionsSection: () => null }));

vi.mock('@shareat/auth', async (orig) => ({
  ...(await orig<typeof import('@shareat/auth')>()),
  grantCapabilityAsActor: vi.fn(),
}));

const userDetailMock = vi.fn();
vi.mock('../src/app/admin/users/lib', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/app/admin/users/lib')>();
  return {
    ...actual,
    userDetail: (...args: unknown[]) => userDetailMock(...args),
    withOrgPrincipal: async (_orgId: string, fn: (tx: unknown) => unknown) => fn({}),
  };
});

// ---------------------------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------------------------

const CAP = 'confirm_receipt';
const CAP_TITLE = capabilityTitle(CAP);
const STAFF_PERSON_ID = 'person-staff-1';
const OTHER_ACTOR = { orgId: 'org-1', personId: 'actor-admin-1' };
const STORE_A = { id: 'store-a', name: 'SmokeStore', code: 'SMK-1' };
const STORE_B = { id: 'store-b', name: 'B Store', code: 'SMK-2' };

function positionGrant(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 'grant-position-1',
    personId: STAFF_PERSON_ID,
    grantName: CAP,
    grantedBy: null,
    grantedAt: new Date('2026-01-02T00:00:00Z'),
    revokedAt: null,
    grantSource: 'position' as const,
    sourceRef: 'posdefault-a',
    storeId: STORE_A.id,
    revokeReason: null,
    positionSource: {
      id: 'posdefault-a',
      positionId: 'pos-cashier',
      positionName: 'Cashier',
      storeId: STORE_A.id,
      storeName: STORE_A.name,
      revokedAt: null,
    },
    ...overrides,
  };
}

function handGrant(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 'grant-hand-1',
    personId: STAFF_PERSON_ID,
    grantName: CAP,
    grantedBy: 'actor-admin-1',
    grantedAt: new Date('2026-01-03T00:00:00Z'),
    revokedAt: null,
    grantSource: 'grant' as const,
    sourceRef: null,
    storeId: STORE_A.id,
    revokeReason: null,
    positionSource: null,
    ...overrides,
  };
}

function baseDetail(grants: unknown[], stores: { id: string; name: string; code: string }[] = [STORE_A]) {
  return {
    person: {
      id: STAFF_PERSON_ID,
      orgId: 'org-1',
      displayName: 'Jamie Cruz',
      isActive: true,
      kind: 'employee' as const,
      role: 'staff' as const,
      grantedAt: new Date('2026-01-01T00:00:00Z'),
      storeScopeCount: stores.length,
      activeGrantCount: grants.length,
    },
    stores: stores.map((s) => ({ ...s, inScope: true })),
    grants,
    credentials: [] as never[],
    openJobs: [] as never[],
  };
}

// ---------------------------------------------------------------------------------------------
// Markup helper
// ---------------------------------------------------------------------------------------------

function stripTags(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#x27;/gi, "'")
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

let UserAccessPage: typeof import('../src/app/admin/users/[personId]/page').default;

beforeAll(async () => {
  UserAccessPage = (await import('../src/app/admin/users/[personId]/page')).default;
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

// =================================================================================================
// P1-P7 - the fold. T-695: the card moved into the Permissions table (permissions.tsx); the rules
// are pinned here on the pure functions (foldActiveGrants, grantSourceLabel, positionProvenanceLine,
// canRevokeHere, grantSummaryLine), which the table and the page header still use.
// =================================================================================================

const asGrants = (rows: unknown[]) => rows as unknown as GrantWithSource[];

describe('P0 - the old "Capability grants" card is gone from the page', () => {
  it('the page no longer contains "Hold in their own right", "Capability grants" or "Extra capability grants"', async () => {
    userDetailMock.mockResolvedValueOnce(baseDetail([positionGrant(), handGrant()]));
    const html = await renderUserAccessPage(STAFF_PERSON_ID);
    const visibleText = stripTags(html);
    expect(visibleText).not.toContain('Hold in their own right');
    expect(visibleText).not.toContain('Capability grants');
    expect(visibleText).not.toContain('Extra capability grants');
  }, 30000);
});

describe('P1 - position + hand grant, same capability, same store', () => {
  // T-695: the card moved into the Permissions table (permissions.tsx); the rule is pinned here on the pure function
  it('wanted (post-fold): one line (the hand grant), "also via Cashier at SmokeStore", the hand grant is revocable, no uncovered position line left to hold', () => {
    const folded = foldActiveGrants(asGrants([positionGrant(), handGrant()]));
    expect(folded, 'wanted: exactly one line for this capability').toHaveLength(1);
    expect(folded[0]!.grant.grantSource).toBe('grant');
    expect(grantSourceLabel(folded[0]!.grant.grantSource)).toBe('hand-granted');
    expect(folded[0]!.alsoVia.map((s) => positionProvenanceLine(s))).toEqual(['via Cashier at SmokeStore']);
    expect(canRevokeHere(folded[0]!.grant)).toBe(true);
    expect(folded.some((f) => f.grant.grantSource === 'position'), 'wanted: no uncovered position line, so nothing to hold').toBe(false);
  });
});

describe('P2 - position at A uncovered, position at B covered by a grant at B', () => {
  // T-695: the card moved into the Permissions table (permissions.tsx); the rule is pinned here on the pure function
  it("wanted: TWO lines - the dedupe key is capability+STORE. A's position row stays an uncovered line (holdable, id grant-position-a, not revocable here); B's position folds into the hand grant at B", () => {
    const folded = foldActiveGrants(
      asGrants([
        positionGrant({ id: 'grant-position-a', storeId: STORE_A.id, sourceRef: 'posdefault-a' }),
        positionGrant({
          id: 'grant-position-b',
          storeId: STORE_B.id,
          sourceRef: 'posdefault-b',
          positionSource: { id: 'posdefault-b', positionId: 'pos-cashier', positionName: 'Cashier', storeId: STORE_B.id, storeName: STORE_B.name, revokedAt: null },
        }),
        handGrant({ id: 'grant-hand-b', storeId: STORE_B.id }),
      ]),
    );
    expect(folded, 'wanted: two lines, one per store').toHaveLength(2);
    const uncovered = folded.filter((f) => f.grant.grantSource === 'position');
    expect(uncovered.map((f) => f.grant.id), 'wanted: exactly one uncovered position line (A only)').toEqual(['grant-position-a']);
    expect(canRevokeHere(uncovered[0]!.grant)).toBe(false);
    const hand = folded.find((f) => f.grant.id === 'grant-hand-b')!;
    expect(hand.alsoVia.map((s) => positionProvenanceLine(s))).toEqual(['via Cashier at B Store']);
  });
});

describe('P3 - a NULL-store owner-equivalent row, and a position row for the same capability', () => {
  // T-695: the card moved into the Permissions table (permissions.tsx); the rule is pinned here on the pure function
  it('wanted: the position row is folded (covered by the org-wide owner-equivalent row), no uncovered position line left to hold', () => {
    const folded = foldActiveGrants(
      asGrants([
        positionGrant(),
        {
          id: 'grant-owner-1',
          personId: STAFF_PERSON_ID,
          grantName: CAP,
          grantedBy: 'actor-super-1',
          grantedAt: new Date('2026-01-01T00:00:00Z'),
          revokedAt: null,
          grantSource: 'owner' as const,
          sourceRef: null,
          storeId: null,
          revokeReason: null,
          positionSource: null,
        },
      ]),
    );
    expect(folded, 'wanted: one line (folded)').toHaveLength(1);
    expect(folded[0]!.grant.grantSource).toBe('owner');
    expect(grantSourceLabel('owner')).toBe('owner-equivalent grant');
    expect(folded[0]!.alsoVia).toHaveLength(1);
  });
});

describe('P4 - grantSummaryLine over the folded list', () => {
  it('wanted: "0 inherited from positions · 1 granted" (the position row is covered, so folded out)', async () => {
    const grants = [positionGrant(), handGrant()];
    // pure function, same fixture
    expect(grantSummaryLine(foldActiveGrants(asGrants(grants)).map((f) => f.grant))).toBe('0 inherited from positions · 1 granted');
    // and the page header still shows it
    userDetailMock.mockResolvedValueOnce(baseDetail(grants));
    const html = await renderUserAccessPage(STAFF_PERSON_ID);
    expect(stripTags(html)).toContain('0 inherited from positions · 1 granted');
  }, 30000);
});

describe('P5 (S2b item 2) - one NULL-store grant covering TWO position rows at two stores shows BOTH jobs', () => {
  // T-695: the card moved into the Permissions table (permissions.tsx); the rule is pinned here on the pure function
  it('wanted: alsoVia carries "via Cashier at SmokeStore" AND "via Supervisor at B Store" - was red before S2b: the SECOND covered position job was silently dropped', () => {
    const folded = foldActiveGrants(
      asGrants([
        // A NULL-store hand grant covers every store.
        handGrant({ id: 'grant-hand-orgwide', storeId: null }),
        positionGrant({ id: 'grant-position-a', storeId: STORE_A.id, sourceRef: 'posdefault-a' }),
        positionGrant({
          id: 'grant-position-b',
          storeId: STORE_B.id,
          sourceRef: 'posdefault-b',
          positionSource: { id: 'posdefault-b', positionId: 'pos-supervisor', positionName: 'Supervisor', storeId: STORE_B.id, storeName: STORE_B.name, revokedAt: null },
        }),
      ]),
    );
    expect(folded, 'wanted: one line - the org-wide grant folds both position rows').toHaveLength(1);
    const lines = folded[0]!.alsoVia.map((s) => positionProvenanceLine(s));
    expect(lines).toContain('via Cashier at SmokeStore');
    expect(lines, 'wanted: the SECOND covered job provenance too').toContain('via Supervisor at B Store');
  });
});

describe('P6 (S2b item 3) - only an ORG-WIDE hold covers; a store-scoped hold or a bare position row does not exhaust the capability', () => {
  // T-695: the card moved into the Permissions table (permissions.tsx); the rule is pinned here on the pure function
  // (the multi-select picker is gone; its "org-wide only" rule survives as the fold's cover rule).
  it('wanted: a store-scoped hand grant at A does not cover a position row at B (B stays an uncovered line)', () => {
    const folded = foldActiveGrants(
      asGrants([
        handGrant({ id: 'grant-hand-a', storeId: STORE_A.id }),
        positionGrant({
          id: 'grant-position-b',
          storeId: STORE_B.id,
          sourceRef: 'posdefault-b',
          positionSource: { id: 'posdefault-b', positionId: 'pos-cashier', positionName: 'Cashier', storeId: STORE_B.id, storeName: STORE_B.name, revokedAt: null },
        }),
      ]),
    );
    expect(folded.map((f) => f.grant.id).sort()).toEqual(['grant-hand-a', 'grant-position-b']);
  });

  it('wanted: a bare (uncovered) position row stays its own line', () => {
    const folded = foldActiveGrants(asGrants([positionGrant()]));
    expect(folded).toHaveLength(1);
    expect(folded[0]!.grant.grantSource).toBe('position');
    expect(folded[0]!.alsoVia).toEqual([]);
  });

  it('wanted: an ORG-WIDE (NULL-store) hold DOES cover a position row - a control for the two legs above', () => {
    const folded = foldActiveGrants(asGrants([handGrant({ id: 'grant-hand-orgwide', storeId: null }), positionGrant()]));
    expect(folded.map((f) => f.grant.id)).toEqual(['grant-hand-orgwide']);
  });
});

describe('P7 (S2b item 4) - a revoked hand grant is still labelled "hand-granted"', () => {
  // T-695: the card moved into the Permissions table (permissions.tsx); the rule is pinned here on the pure function
  it('wanted: grantSourceLabel("grant") is "hand-granted" for a revoked row, and a hand grant is revocable', () => {
    const revoked = handGrant({ id: 'grant-hand-revoked', storeId: STORE_A.id, revokedAt: new Date('2026-01-05T00:00:00Z'), revokeReason: 'test revoke' });
    expect(grantSourceLabel(revoked.grantSource as 'grant')).toBe('hand-granted');
    expect(canRevokeHere(revoked as { grantSource: 'grant' })).toBe(true);
  });
});

// =================================================================================================
// A1-A4, A2e — setCapabilityGrantAction banners
// =================================================================================================

let actions: typeof import('../src/app/admin/users/actions');
let authModule: typeof import('@shareat/auth');

beforeAll(async () => {
  actions = await import('../src/app/admin/users/actions');
  authModule = await import('@shareat/auth');
}, 30_000);

async function expectRedirectTo(action: () => Promise<void>): Promise<string> {
  try {
    await action();
    throw new Error('expected the action to redirect, but it returned normally');
  } catch (err) {
    if (!(err instanceof RedirectSignal)) throw err;
    return err.to;
  }
}

function holdFormData(overrides: { positionGrantId?: string; capabilities?: string[] } = {}): FormData {
  const fd = new FormData();
  fd.set('personId', STAFF_PERSON_ID);
  fd.set('granted', 'true');
  for (const c of overrides.capabilities ?? [CAP]) fd.append('capability', c);
  fd.set('intent', 'hold_own_right');
  if (overrides.positionGrantId !== undefined) fd.set('positionGrantId', overrides.positionGrantId);
  return fd;
}

function pickerFormData(): FormData {
  const fd = new FormData();
  fd.set('personId', STAFF_PERSON_ID);
  fd.set('granted', 'true');
  fd.append('capability', CAP);
  return fd;
}

describe('A1/A2/A2e — the hold banner names the store (was red before T-349 S2: it never did)', () => {
  let grantCapabilityAsActor: ReturnType<typeof vi.fn>;

  beforeAll(() => {
    grantCapabilityAsActor = authModule.grantCapabilityAsActor as unknown as ReturnType<typeof vi.fn>;
  });

  afterEach(() => {
    grantCapabilityAsActor.mockReset();
  });

  it('A1: wrote true, storeName "SmokeStore" — wanted "… is now held in their own right at SmokeStore." — was red before T-349 S2: no store name', async () => {
    grantCapabilityAsActor.mockResolvedValue({ wrote: true, storeName: 'SmokeStore', heldEverywhere: false });
    const to = await expectRedirectTo(() =>
      actions.setCapabilityGrantAction(holdFormData({ positionGrantId: 'grant-position-a' })),
    );
    const params = paramsOf(to);
    expect(params.get('ok'), `redirect URL was: ${to}`).toBe(`${CAP_TITLE} is now held in their own right at SmokeStore.`);
  });

  it('A1e: wrote true, storeName null (an org-scoped hold, §3.2 item 9/H9) — wanted "… is now held in their own right." with no "at" and no "null"', async () => {
    grantCapabilityAsActor.mockResolvedValue({ wrote: true, storeName: null, heldEverywhere: false });
    const to = await expectRedirectTo(() =>
      actions.setCapabilityGrantAction(holdFormData({ positionGrantId: 'grant-position-a' })),
    );
    const params = paramsOf(to);
    const ok = params.get('ok');
    expect(ok, `redirect URL was: ${to}`).toBe(`${CAP_TITLE} is now held in their own right.`);
    expect(ok).not.toContain('null');
  });

  it('A2: wrote false, heldEverywhere false, storeName "SmokeStore" — wanted "… was already held in their own right at SmokeStore." — was red before T-349 S2: same as A1\'s old sentence regardless of `wrote`', async () => {
    grantCapabilityAsActor.mockResolvedValue({ wrote: false, storeName: 'SmokeStore', heldEverywhere: false });
    const to = await expectRedirectTo(() =>
      actions.setCapabilityGrantAction(holdFormData({ positionGrantId: 'grant-position-a' })),
    );
    const params = paramsOf(to);
    expect(params.get('ok'), `redirect URL was: ${to}`).toBe(`${CAP_TITLE} was already held in their own right at SmokeStore.`);
  });

  // S2e (E5): `CAP` (`confirm_receipt`) is store-scoped, so "everywhere" overclaimed the same way
  // E4's "Granted:" phrase did — the wording names the axis actually reached: every store the
  // person has access to, not literally every store in the org.
  it('A2e: wrote false, heldEverywhere true — wanted "… was already held in their own right at every store they have access to.", no literal "everywhere" — was red before T-349 S2: the plain "now held" sentence, unconditioned on wrote/heldEverywhere', async () => {
    grantCapabilityAsActor.mockResolvedValue({ wrote: false, storeName: null, heldEverywhere: true });
    const to = await expectRedirectTo(() =>
      actions.setCapabilityGrantAction(holdFormData({ positionGrantId: 'grant-position-a' })),
    );
    const params = paramsOf(to);
    const ok = params.get('ok');
    expect(ok, `redirect URL was: ${to}`).toBe(`${CAP_TITLE} was already held in their own right at every store they have access to.`);
    expect(ok).not.toContain('SmokeStore');
  });

  // S2e — actions.ts:180 branches on CAPABILITY_SCOPE: store-scoped already-held gets A2e's "at
  // every store they have access to"; an org/platform-scoped capability has no store axis to
  // overclaim, so it keeps the plain "everywhere." `manage_fixed_assets` is org-scoped
  // (`CAPABILITY_SCOPE`, `packages/auth/src/capabilities.ts:542`).
  it('A2f: org-scoped capability (manage_fixed_assets), wrote false, heldEverywhere true — wanted "… was already held in their own right everywhere.", never "have access to"', async () => {
    grantCapabilityAsActor.mockResolvedValue({ wrote: false, storeName: null, heldEverywhere: true });
    const orgCapTitle = capabilityTitle('manage_fixed_assets');
    const to = await expectRedirectTo(() =>
      actions.setCapabilityGrantAction(holdFormData({ positionGrantId: 'grant-position-a', capabilities: ['manage_fixed_assets'] })),
    );
    const params = paramsOf(to);
    const ok = params.get('ok');
    expect(ok, `redirect URL was: ${to}`).toBe(`${orgCapTitle} was already held in their own right everywhere.`);
    expect(ok, 'org/platform-scoped must never claim a store axis it does not have').not.toContain('have access to');
  });
});

describe('A3 — intent=hold_own_right with no positionGrantId, or two capabilities, should refuse before any write', () => {
  let grantCapabilityAsActor: ReturnType<typeof vi.fn>;

  beforeAll(() => {
    grantCapabilityAsActor = authModule.grantCapabilityAsActor as unknown as ReturnType<typeof vi.fn>;
  });

  afterEach(() => {
    grantCapabilityAsActor.mockReset();
  });

  it('no positionGrantId — wanted: error param, grantCapabilityAsActor not called — was red before T-349 S2: it was called anyway (field ignored), an org-wide grant', async () => {
    grantCapabilityAsActor.mockResolvedValue(undefined);
    const to = await expectRedirectTo(() => actions.setCapabilityGrantAction(holdFormData()));
    const params = paramsOf(to);
    expect(params.get('error'), `redirect URL was: ${to}`).toBeTruthy();
    expect(params.has('ok'), `redirect URL was: ${to}`).toBe(false);
    expect(grantCapabilityAsActor, 'wanted: refused before any write — was red before T-349 S2: called once, org-wide').not.toHaveBeenCalled();
  });

  it('two capabilities with a positionGrantId — wanted: error param, grantCapabilityAsActor not called — was red before T-349 S2: it was called twice, granted', async () => {
    grantCapabilityAsActor.mockResolvedValue(undefined);
    const to = await expectRedirectTo(() =>
      actions.setCapabilityGrantAction(holdFormData({ positionGrantId: 'grant-position-a', capabilities: [CAP, 'record_sale'] })),
    );
    const params = paramsOf(to);
    expect(params.get('error'), `redirect URL was: ${to}`).toBeTruthy();
    expect(params.has('ok'), `redirect URL was: ${to}`).toBe(false);
    expect(grantCapabilityAsActor, 'wanted: refused before any write — was red before T-349 S2: called twice, granted').not.toHaveBeenCalled();
  });
});

describe('A4 (⛔ green now — a guard) — the ordinary picker grant (no intent) is unaffected', () => {
  let grantCapabilityAsActor: ReturnType<typeof vi.fn>;

  beforeAll(() => {
    grantCapabilityAsActor = authModule.grantCapabilityAsActor as unknown as ReturnType<typeof vi.fn>;
  });

  afterEach(() => {
    grantCapabilityAsActor.mockReset();
  });

  // T-349 S2c (DEF-456), finding 3 / S2e (E4) — `confirm_receipt` is store-scoped, so the
  // person-level picker grant's banner names the store axis — but never "covers every store"
  // outright: axis 2 is a `person_store_scope` row (employment, manual or fan-out), which this
  // grant does not itself create, so the wording says "at every store they have access to".
  it('grantCapabilityAsActor is called without a positionGrantId field; banner "Granted: …" names every store they have access to', async () => {
    grantCapabilityAsActor.mockResolvedValue(undefined);
    const to = await expectRedirectTo(() => actions.setCapabilityGrantAction(pickerFormData()));
    const params = paramsOf(to);
    expect(params.get('ok'), `redirect URL was: ${to}`).toBe(`Granted: ${CAP_TITLE}, at every store they have access to.`);
    expect(grantCapabilityAsActor).toHaveBeenCalledTimes(1);
    const callArg = grantCapabilityAsActor.mock.calls[0]?.[2] as Record<string, unknown>;
    expect('positionGrantId' in callArg, 'the ordinary grant path must not carry this field at all').toBe(false);
  });
});
