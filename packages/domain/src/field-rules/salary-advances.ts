/**
 * T-678 field rules for app/salary-advances. One set per form: record an advance, void one, record a cash repayment, save the store's limits.
 * The cross-checks (self, the money account, the store limits, more than owed) stay server refusals with their own sentences.
 */
import { defineFieldRules } from './check';

export const SALARY_ADVANCE_RECORD_RULES = defineFieldRules('salary-advances.record', {
  personId: { label: 'The person getting the cash', kind: 'text', requires: 'Choose who gets the cash.' },
  amount: { label: 'The amount', kind: 'money', min: 0.01 },
  reason: { label: 'What it is for', kind: 'text', min: 8, max: 300, plainText: true, requires: 'Say what the advance is for, at least 8 letters.' },
  moneyAccountId: { label: 'The account the cash comes from', kind: 'text', requires: 'Choose where the cash comes from.' },
});

export const SALARY_ADVANCE_VOID_RULES = defineFieldRules('salary-advances.void', {
  reason: { label: 'The reason for voiding', kind: 'text', min: 8, max: 300, plainText: true, requires: 'Say why you are voiding it, at least 8 letters.' },
});

export const SALARY_ADVANCE_REPAY_RULES = defineFieldRules('salary-advances.repay', {
  amount: { label: 'The amount paid back', kind: 'money', min: 0.01 },
  moneyAccountId: { label: 'The account the cash goes into', kind: 'text', requires: 'Choose where the cash goes.' },
});

export const SALARY_ADVANCE_POLICY_RULES = defineFieldRules('salary-advances.policy', {
  maxPerAdvance: { label: 'The most for one advance', kind: 'money', optional: true, min: 0.01 },
  maxOwed: { label: 'The most a person may owe', kind: 'money', optional: true, min: 0.01 },
});
