/**
 * T-734 S2 field rules for app/loyalty: a reward, and a hand adjustment of points. `saveLoyaltyReward` and `adjustPoints` check the same limits again and own the sentences.
 * The reward's kind and the per-store choices are selects and checkboxes, not text rules.
 */
import { defineFieldRules } from './check';

export const LOYALTY_REWARD_RULES = defineFieldRules('loyalty.reward', {
  name: { label: 'The reward name', kind: 'text', min: 1, max: 80, requires: 'Give the reward a name of 1 to 80 characters.' },
  pointsCost: {
    label: 'Points needed', kind: 'number', integer: true, min: 1, max: 1000000,
    requires: 'Points needed must be a whole number from 1 to 1,000,000.', rangeSays: 'Points needed must be a whole number from 1 to 1,000,000.',
  },
  value: {
    label: 'The amount', kind: 'pattern', pattern: '^\\d{1,6}(\\.\\d{1,2})?$', patternSays: 'pesos like 50 or 25.50, or a percent like 10',
    requires: 'Enter the amount off: pesos like 50 or 25.50, or a percent like 10.',
  },
  maxPerVisit: {
    label: 'Most per visit', kind: 'number', integer: true, min: 1, max: 100,
    requires: 'Most per visit must be a whole number from 1 to 100.', rangeSays: 'Most per visit must be a whole number from 1 to 100.',
  },
  maxClaimsPerStore: {
    label: 'Most claims per store', kind: 'number', integer: true, min: 1, max: 1000000, optional: true,
    requires: 'Most claims per store must be a whole number, or empty for no limit.', rangeSays: 'Most claims per store must be a whole number, or empty for no limit.',
  },
  description: { label: 'The note', kind: 'text', max: 200, optional: true },
});

export const LOYALTY_ADJUST_RULES = defineFieldRules('loyalty.adjust', {
  points: {
    label: 'Points to add or take off', kind: 'number', integer: true, min: -1000000, max: 1000000,
    requires: 'Points must be a whole number. Use a minus sign to take points off.', rangeSays: 'Points must be a whole number. Use a minus sign to take points off.',
  },
  reason: { label: 'The reason', kind: 'text', min: 3, max: 200, plainText: true, requires: 'Say why, in 3 to 200 characters.' },
});
