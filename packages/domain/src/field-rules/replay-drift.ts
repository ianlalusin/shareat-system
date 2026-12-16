import { defineFieldRules } from './check';

/** T-735 S2: the reason typed when a finding about a record deleted in v1 is set aside. Required; the domain asserts the same rule before it writes. */
export const REPLAY_DRIFT_DISMISS_RULES = defineFieldRules('replay.driftDismiss', {
  reason: { label: 'The reason', kind: 'text', max: 500, required: true },
});
