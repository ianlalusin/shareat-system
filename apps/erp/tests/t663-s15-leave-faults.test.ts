import { describe, expect, it, vi } from 'vitest';
import { AuthorizationError } from '@shareat/auth';

const h = vi.hoisted(() => ({ next: (async () => null) as () => Promise<unknown>, exported: 0 }));
vi.mock('@shareat/core/logger', () => ({ logger: { warn: () => undefined, error: () => undefined }, errorFields: () => ({ errName: 'Error', errMessage: '' }) }));
vi.mock('../src/app/expenses/lib', () => ({ withOrgPrincipal: () => h.next(), listStores: async () => [] }));
// Staff page switches: every page is on for everyone in this test (the switches have their own tests).
vi.mock('../src/lib/staff-page-visibility', () => ({ hiddenRoutesForViewer: async () => new Set<string>(), canSeeStaffRoute: async () => true, canActOnStaffRoute: async () => true, limitedAudienceForAdmin: async () => null }));
vi.mock('../src/lib/session', () => ({ requireActor: async () => ({ orgId: 'o', personId: 'p' }) }));
vi.mock('@shareat/domain', async (orig) => ({
  ...(await orig<typeof import('@shareat/domain')>()),
  exportLeaveCsv: async () => {
    h.exported++;
    return 'a,b';
  },
}));
import { loadProofFileId } from '../src/app/attendance/leave/lib';
import { GET } from '../src/app/attendance/leave/export/route';

const actor = { orgId: 'o', personId: 'p' } as never;

/** T-663 S-15 - a certificate lookup that hits a database fault is NOT "no certificate": it throws (so the page can say it could not check). MUTANT: the old `return null`. */
describe('loadProofFileId', () => {
  it('not allowed -> null', async () => {
    h.next = async () => {
      throw new AuthorizationError('no', 'manage_attendance' as never);
    };
    expect(await loadProofFileId(actor, 'r1')).toBeNull();
  });
  it('a database fault -> throws', async () => {
    h.next = async () => {
      throw new Error('connection terminated');
    };
    await expect(loadProofFileId(actor, 'r1')).rejects.toThrow('connection terminated');
  });
  it('not found (no certificate) -> null', async () => {
    h.next = async () => null;
    expect(await loadProofFileId(actor, 'r1')).toBeNull();
  });
});

/** T-663 - the leave export validates `store` as a uuid: a junk value is the caller's 400, never a database cast error (500), and never reaches the domain. */
describe('leave export store param', () => {
  it('invalid uuid -> 400, domain not called', async () => {
    h.exported = 0;
    const res = await GET(new Request('http://x/attendance/leave/export?store=not-a-uuid&from=2026-01-01&to=2026-01-31'));
    expect(res.status).toBe(400);
    expect(h.exported).toBe(0);
  });
  it('a real uuid goes through', async () => {
    h.next = async () => 'a,b';
    const res = await GET(new Request('http://x/attendance/leave/export?store=0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b&from=2026-01-01&to=2026-01-31'));
    expect(res.status).toBe(200);
  });
});
