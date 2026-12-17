/**
 * W-11 (17 Dec 2026): `mayCloseBacklog` is the manager-ROLE test the Till page and `closeBacklog` share. A person who only holds the approve_pos_correction grant (role: cashier) is not a
 * backlog closer; a manager is, whatever per-person grants they hold.
 */
import { describe, expect, it, vi } from 'vitest';

const role = vi.hoisted(() => ({ current: 'staff' as string | undefined }));
vi.mock('@shareat/db', async (orig) => ({
  ...(await orig<typeof import('@shareat/db')>()),
  accessRepo: { activeRoleForPerson: async () => (role.current ? { role: role.current } : undefined) },
}));

describe('mayCloseBacklog', () => {
  it('manager roles may; a staff member with a per-person grant may not; no role may not', async () => {
    const { mayCloseBacklog } = await import('@shareat/domain');
    const who = { personId: 'p', orgId: 'o' } as never;
    for (const [r, want] of [['manager', true], ['admin', true], ['staff', false], [undefined, false]] as const) {
      role.current = r;
      expect(await mayCloseBacklog({} as never, who), String(r)).toBe(want);
    }
  });
});
