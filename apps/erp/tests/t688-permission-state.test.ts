/**
 * T-688 R7 - `permissionStateFor` / `permissionStateLine`: what ONE permission is for ONE person at ONE store. Pure, no database.
 * Each leg is red if the rule it names is removed: blocked wins over role / hand / position, a store block is scoped to its store, an org block is not, a position-only row is "via",
 * a hand grant is "given to this person", a role-only capability can never be ticked.
 */
import { describe, expect, it } from 'vitest';
import { CAPABILITIES, CAPABILITY_MATRIX, CAPABILITY_SCOPE, grantsConfer, type Capability } from '@shareat/auth';
import { permissionStateFor, permissionStateLine, type GrantWithSource, type PersonBlockView } from '../src/app/admin/users/lib';

const A = 'store-a';
const B = 'store-b';
const STORE_CAP = CAPABILITIES.find((c) => CAPABILITY_SCOPE[c] === 'store' && grantsConfer(c) && !CAPABILITY_MATRIX[c].manager)!;
const ORG_CAP = CAPABILITIES.find((c) => CAPABILITY_SCOPE[c] === 'org' && grantsConfer(c) && !CAPABILITY_MATRIX[c].manager)!;
const ROLE_ONLY = CAPABILITIES.find((c) => !grantsConfer(c))!;
const DATE = (d: Date) => d.toISOString().slice(0, 10);

const grant = (capability: Capability, source: 'position' | 'grant', storeId: string | null): GrantWithSource =>
  ({
    id: `g-${capability}-${source}-${storeId}`,
    personId: 'p',
    grantName: capability,
    grantedBy: null,
    grantedAt: new Date(0),
    revokedAt: null,
    grantSource: source,
    sourceRef: source === 'position' ? 'd1' : null,
    storeId,
    revokeReason: null,
    positionSource: source === 'position' ? { id: 'd1', positionName: 'Cashier', storeName: 'Lipa' } : null,
  }) as unknown as GrantWithSource;

const blockAt = (capability: Capability, storeId: string | null): PersonBlockView => ({
  id: 'b1',
  capability,
  storeId,
  reason: 'Handled the cash badly',
  blockedByName: 'Ana Admin',
  blockedAt: new Date('2026-12-05T10:00:00Z'),
});

const state = (over: Partial<Parameters<typeof permissionStateFor>[0]> & { capability: Capability }) =>
  permissionStateFor({ role: 'staff', storeId: A, grants: [], blocks: [], ...over });

describe('permissionStateFor', () => {
  it('a position grant reads "On via Cashier at Lipa"', () => {
    const s = state({ capability: STORE_CAP, grants: [grant(STORE_CAP, 'position', A)] });
    expect(s.kind).toBe('position');
    expect(permissionStateLine(s, DATE)).toBe('On via Cashier at Lipa');
  });

  it('a store grant for ANOTHER store does not count here', () => {
    expect(state({ capability: STORE_CAP, grants: [grant(STORE_CAP, 'position', B)] }).kind).toBe('off');
  });

  it('a hand grant reads "On, given to this person", naming the position it sits on top of', () => {
    const s = state({ capability: STORE_CAP, grants: [grant(STORE_CAP, 'grant', null), grant(STORE_CAP, 'position', A)] });
    expect(s.kind).toBe('hand');
    expect(permissionStateLine(s, DATE)).toBe('On, given to this person (also via Cashier at Lipa)');
  });

  it('a permission the role holds reads "On from role"', () => {
    const held = CAPABILITIES.find((c) => CAPABILITY_MATRIX[c].manager)!;
    expect(permissionStateLine(state({ capability: held, role: 'manager' }), DATE)).toBe('On from role');
  });

  it('BLOCKED wins over the role, a hand grant and a position, and says who, when and why (red if the block is ignored)', () => {
    const grants = [grant(STORE_CAP, 'grant', null), grant(STORE_CAP, 'position', A)];
    const s = state({ capability: STORE_CAP, grants, blocks: [blockAt(STORE_CAP, A)] });
    expect(s.kind).toBe('blocked');
    expect(permissionStateLine(s, DATE)).toBe('Blocked for this person - by Ana Admin, 2026-12-05, Handled the cash badly');
    const held = CAPABILITIES.find((c) => CAPABILITY_MATRIX[c].manager && CAPABILITY_SCOPE[c] === 'store')!;
    expect(state({ capability: held, role: 'manager', blocks: [blockAt(held, A)] }).kind).toBe('blocked');
  });

  it('a store block shows only at its own store (red if blocks are not store-scoped)', () => {
    const grants = [grant(STORE_CAP, 'position', A), grant(STORE_CAP, 'position', B)];
    expect(state({ capability: STORE_CAP, grants, storeId: A, blocks: [blockAt(STORE_CAP, A)] }).kind).toBe('blocked');
    expect(state({ capability: STORE_CAP, grants, storeId: B, blocks: [blockAt(STORE_CAP, A)] }).kind).toBe('position');
  });

  it('an org-wide block shows for an org-scoped permission whatever store is being looked at', () => {
    const grants = [grant(ORG_CAP, 'position', A)];
    expect(state({ capability: ORG_CAP, grants, storeId: B, blocks: [blockAt(ORG_CAP, null)] }).kind).toBe('blocked');
    expect(state({ capability: ORG_CAP, grants, storeId: null, blocks: [blockAt(ORG_CAP, null)] }).kind).toBe('blocked');
  });

  it('off; and a role-only permission is off AND not grantable (no Tick control)', () => {
    expect(state({ capability: STORE_CAP })).toEqual({ kind: 'off', grantable: true });
    expect(state({ capability: ROLE_ONLY })).toEqual({ kind: 'off', grantable: false });
    expect(permissionStateLine(state({ capability: ROLE_ONLY }), DATE)).toMatch(/Admin role/);
  });
});
