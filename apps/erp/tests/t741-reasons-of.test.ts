import { describe, expect, it } from 'vitest';
import { reasonRowsOf, reasonsOf } from '../src/app/pos/_orders/payloads';
import { REASON_KINDS, REASON_TYPED_KINDS, type SnapshotReason } from '@shareat/domain/pos/rules-leaf';
import { REASON_KINDS as DB_REASON_KINDS } from '@shareat/db/schema';

/** T-741 S3 - what a dialog offers is the snapshot's company list for that kind, in order; "Other" ends the four typed lists only. */
const r = (id: string, kind: SnapshotReason['kind'], label: string): SnapshotReason => ({ id, kind, label });
const SNAP = { reasons: [r('1', 'line_cancel', 'Wrong item'), r('2', 'table_void', 'Customer left'), r('3', 'line_cancel', 'Duplicate'), r('4', 'birthday_decline', 'Too busy right now'), r('5', 'claim_reject', 'The ID number did not match the card.')] };

describe('reasonsOf', () => {
  it('keeps the snapshot order of one list and appends "Other" for the four typed lists [kills: a list mixing kinds, a missing Other]', () => {
    expect(reasonsOf(SNAP, 'line_cancel')).toEqual(['Wrong item', 'Duplicate', 'Other']);
    expect(reasonsOf(SNAP, 'table_void')).toEqual(['Customer left', 'Other']);
  });
  it('never appends "Other" to birthday_decline or claim_reject [kills: free text on a list the diner reads]', () => {
    expect(reasonsOf(SNAP, 'birthday_decline')).toEqual(['Too busy right now']);
    expect(reasonsOf(SNAP, 'claim_reject')).toEqual(['The ID number did not match the card.']);
  });
  it('a cached snapshot without reasons (or no snapshot) gives only "Other" on a typed list and nothing on the fixed ones [kills: a crash on an older snapshot]', () => {
    for (const s of [{}, { reasons: undefined }, null, undefined]) {
      expect(reasonsOf(s, 'kitchen_cancel')).toEqual(['Other']);
      expect(reasonsOf(s, 'heads_unlock')).toEqual(['Other']);
      expect(reasonsOf(s, 'birthday_decline')).toEqual([]);
      expect(reasonRowsOf(s, 'claim_reject')).toEqual([]);
    }
  });
  it('reasonRowsOf carries the id the server action needs [kills: a decline sent by words]', () => {
    expect(reasonRowsOf(SNAP, 'birthday_decline')).toEqual([{ id: '4', label: 'Too busy right now' }]);
  });
  it('the tablet and the database know the same six lists, and only four are typed [kills: a list added on one side]', () => {
    expect([...REASON_KINDS]).toEqual([...DB_REASON_KINDS]);
    expect([...REASON_TYPED_KINDS]).toEqual(['line_cancel', 'table_void', 'kitchen_cancel', 'heads_unlock']);
  });
});
