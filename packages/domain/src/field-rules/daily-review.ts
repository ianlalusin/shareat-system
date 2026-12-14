import { defineFieldRules } from './check';

/** T-717 S1: the "Mark seen" note on a daily-review finding. Optional here; the action still asks for a note, and the domain clips it to 500. */
export const DAILY_REVIEW_ACK_RULES = defineFieldRules('dailyReview.acknowledge', {
  note: { label: 'The note', kind: 'text', max: 500 },
});
