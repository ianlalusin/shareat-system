import { defineFieldRules } from './check';

/** T-717 S1: the "Mark seen" note on a daily-review finding. Optional here; the action still asks for a note, and the domain clips it to 500. */
export const DAILY_REVIEW_ACK_RULES = defineFieldRules('dailyReview.acknowledge', {
  note: { label: 'The note', kind: 'text', max: 500 },
});

/** 22 Dec 2026: the optional note on "Mark seen" for an added customer or supplier (the manager's review; it never changes the record). */
export const ADDED_VENDOR_REVIEW_RULES = defineFieldRules('dailyReview.addedVendor', {
  note: { label: 'The note', optional: true, kind: 'text', max: 500 },
});
