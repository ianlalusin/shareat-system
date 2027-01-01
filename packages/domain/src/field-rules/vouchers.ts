/**
 * T-729 S3 field rules for app/vouchers: issuing a batch of one-time vouchers (`issueVoucherBatch` checks the same limits again and owns the sentences). The reason and the
 * store choice are selects and checkboxes, not text rules; a free item is picked by name and matched to one menu item by the action. A rule applies only to its kind.
 */
import { defineFieldRules } from './check';

export const VOUCHER_ISSUE_RULES = defineFieldRules('vouchers.issue', {
  name: { label: 'The name or note', kind: 'text', min: 1, max: 120, requires: 'Give the vouchers a name or a note of 1 to 120 characters.' },
  itemName: { label: 'The free item', kind: 'text', min: 1, requires: 'Pick the free item from the list.', when: { field: 'gives', equals: ['items'], says: 'Choose what the voucher gives.' } },
  percent: {
    label: 'The percent', kind: 'number', min: 0.01, max: 100, requires: 'The percent must be more than 0 and at most 100.', rangeSays: 'The percent must be more than 0 and at most 100.',
    when: { field: 'gives', equals: ['percent'], says: 'Choose what the voucher gives.' },
  },
  amountOff: { label: 'The amount off', kind: 'money', when: { field: 'gives', equals: ['fixed'], says: 'Choose what the voucher gives.' } },
  maxOff: { label: 'The most off', kind: 'money', optional: true, when: { field: 'gives', equals: ['percent'], says: 'Choose what the voucher gives.' } },
  minBill: { label: 'The minimum bill', kind: 'money', optional: true, when: { field: 'gives', equals: ['percent', 'fixed'], says: 'Choose what the voucher gives.' } },
  count: {
    label: 'How many codes', kind: 'number', integer: true, min: 1, max: 500,
    requires: 'How many codes must be a whole number from 1 to 500.', rangeSays: 'How many codes must be a whole number from 1 to 500.',
  },
  expiresOn: { label: 'The last day to use', kind: 'date' },
});
