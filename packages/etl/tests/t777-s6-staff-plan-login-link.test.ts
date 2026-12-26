/**
 * T-777 S6 - a v1 login uid linked to a person (scripts/replay-requesters.ts) sits next to the staff ids in the `person` links. The staff load must plan exactly the
 * same with it as without it. Made-up names only.
 */
import { describe, expect, it } from 'vitest';
import { planStaff } from '../src/master-data/staff-plan';
import { parseStoreMap } from '../src/master-data/store-map';

const L = 'V1STORE';
const MAP = parseStoreMap(['v1_store_id,name,role,org_code,store_code', `${L},Lipa,own,SE,LIPA`].join('\r\n'));
const CANON = [{ id: 'p0', name: 'Kitchen Staff', storeCode: null }];
const snapshot = {
  staff: [{ id: 'st1', store: L, fullName: 'Test Anna', positions: ['Cook'], employmentStatus: 'regular', dateHired: '2025-01-05', isActive: true }],
  staffIdentities: [{ id: 'grp1', staffRefs: [] }],
};
const plan = (links: { entity: string; v1StoreId: string; v1Id: string; v2Id: string }[]) =>
  planStaff({
    snapshot: snapshot as never,
    map: MAP,
    orgCode: 'SE',
    existingPositions: CANON,
    existingPersons: [{ id: 'person-anna', displayName: 'Test Anna' }],
    links,
    answers: {},
  } as never);

describe('T-777 S6: a login uid link does not change the staff load', () => {
  it('plans the same writes and questions with and without it', () => {
    const without = plan([]);
    const withUid = plan([{ entity: 'person', v1StoreId: '', v1Id: 'loginUid1', v2Id: 'person-anna' }]);
    expect(withUid.writes).toEqual(without.writes);
    expect(withUid.sheets).toEqual(without.sheets);
    expect(withUid.held).toBe(without.held);
    expect(without.held).toBeGreaterThan(0);
  });
});
