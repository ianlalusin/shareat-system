import { beforeEach, describe, expect, it, vi } from 'vitest';
import { newProbe, setSpeedResolver } from '@shareat/core/speed';

/** T-703 audit 7 - both refusal cards in requirePageAccess mark the request `refused`; a granted page stays `ok`. */
const state = vi.hoisted(() => ({ noRule: false, accepted: ['x.read'] as string[], held: new Set<string>() }));
vi.mock('../src/lib/session', () => ({ requireSession: async () => ({ actor: { orgId: 'o', personId: 'p' } }) }));
vi.mock('../src/lib/route-open-lists', () => ({ routeHasNoRule: () => state.noRule }));
vi.mock('../src/lib/route-capability', () => ({ capabilitiesForRoute: () => state.accepted }));
vi.mock('../src/lib/can-read-at-store', () => ({ isOrgWideRole: async () => false }));
vi.mock('../src/lib/request-memo', () => ({ requestMemo: (fn: (...a: never[]) => unknown) => fn }));
vi.mock('../src/app/expenses/lib', () => ({ withOrgPrincipal: async (_o: string, fn: (tx: unknown) => unknown) => fn({}) }));
vi.mock('@shareat/auth', () => ({ CAPABILITY_LABEL: {}, heldCapabilities: async () => state.held }));

async function run() {
  const p = newProbe('page', '/x', null, null);
  setSpeedResolver(() => p);
  const { requirePageAccess } = await import('../src/lib/page-access');
  const r = await requirePageAccess('/x');
  setSpeedResolver(undefined);
  return { p, r };
}

describe('T-703 page refusal outcome', () => {
  beforeEach(() => { state.noRule = false; state.accepted = ['x.read']; state.held = new Set(); });

  it('no access rule for the route: refused', async () => {
    state.noRule = true;
    const { p, r } = await run();
    expect(r.refusal).not.toBeNull();
    expect(p.outcome).toBe('refused');
  });

  it('capability not held: refused', async () => {
    const { p, r } = await run();
    expect(r.refusal).not.toBeNull();
    expect(p.outcome).toBe('refused');
  });

  it('capability held: ok', async () => {
    state.held = new Set(['x.read']);
    const { p, r } = await run();
    expect(r.refusal).toBeNull();
    expect(p.outcome).toBe('ok');
  });
});
