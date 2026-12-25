import { describe, expect, it } from 'vitest';
// db-free leaf: the registry imports nothing from @shareat/db (it is read by the settings screen and by pure code alike).
import { RULE_REGISTRY, isBusinessRuleKey } from '../../src/business-rules/registry';

/**
 * T-512 (T-511 S5c) TESTER - the closed registry of business rules. docs/tasks/512-business-rules-s5c-spec.md "Closed registry".
 *
 * RED today: `packages/domain/src/business-rules/registry.ts` does not exist (module not found).
 *
 * ASSUMPTIONS beyond the agreed list (builders must follow them):
 *   - `min`, `max` and `default` may be strings or numbers; the tests read them through Number(...).
 *   - `namespace` is the key's first dotted segment, in any letter case ('settlement' or 'Settlement'); the screen shows the headings Settlement and Tax.
 *   - `isBusinessRuleKey` is a type guard over the OWN keys of the registry (no prototype keys such as 'toString' or '__proto__').
 */
const KEYS = [
  'settlement.variance_floor_amount',
  'settlement.variance_percent',
  'settlement.loan_final_tolerance',
  'tax.withholding_rate_percent',
  'tax.vat_percent',
] as const;

const EXPENSE_ALERT_KEYS = ['expenses.alert_frequency_min_count', 'expenses.alert_frequency_multiplier', 'expenses.alert_min_amount', 'expenses.alert_outlier_multiplier', 'expenses.alert_spike_multiplier']; // T-639

const entries = Object.entries(RULE_REGISTRY) as [string, Record<string, unknown>][];

describe('T-512 registry - closed set', () => {
  it('holds the five T-512 keys, unchanged in name (T-539 adds the POS keys on top, pinned in t539-pos-rule-keys; T-519 adds its own later) [kills: a missing or renamed T-512 key]', () => {
    const have = Object.keys(RULE_REGISTRY);
    for (const k of KEYS) expect(have, k).toContain(k);
    expect(have.filter((k) => !(KEYS as readonly string[]).includes(k)).sort()).toEqual(['attendance.face_auto_template_margin', 'attendance.face_auto_templates', 'attendance.face_challenge_seconds', 'attendance.face_match_threshold', 'attendance.face_photo_retention_days', 'checklists.yesterday_cutoff_hour', 'pos.business_day_start_hour', 'pos.offline_unsent_warn_amount', 'pos.offline_xslip_hours', 'pos.party_size_max', 'pos.receipt_lookup_days', 'pos.refill_side_max', 'pos.require_pin_line_actions', 'pos.sale_variance_tolerance', 'pos.senior_id_repeat_days', 'pos.senior_pwd_discount_percent', 'pos.table_warn_minutes', 'social.draft_cap_per_channel_day', 'social.draft_cap_per_conversation_hour', 'social.message_retention_days', 'stock.lower_at_each_sale', 'stock.count_time_limit_default_hours', 'stock.count_time_limit_max_hours', 'daily_review.big_wastage_multiplier', 'daily_review.cash_difference_tolerance', 'daily_review.refund_void_max_count', 'daily_review.refund_void_max_amount', 'daily_review.advance_usual_multiplier', 'daily_review.advance_overdue_days', 'customer.app_enabled', 'customer.join_code_hours', 'customer.request_expiry_minutes', 'customer.max_pending_requests', 'customer.feedback_alert_max_stars', 'customer.feedback_hours_after_close', 'loyalty.enabled', 'loyalty.pesos_per_point', 'loyalty.code_minutes', 'loyalty.inactive_delete_enabled', 'loyalty.login_max_tries', 'loyalty.login_window_minutes', 'loyalty.login_pause_minutes', 'loyalty.card_code_minutes', 'loyalty.card_code_length', 'replay.drift_window_days', 'replay.drift_check_enabled', 'pages.leave_visible_to_managers', 'pages.leave_visible_to_staff', 'online.unpaid_expiry_minutes', 'online.retention_days', 'online.order_limit_per_address', 'online.order_limit_per_phone', 'online.unpaid_cap_per_store', ...EXPENSE_ALERT_KEYS].sort()); // T-779 WO-15: checklists.yesterday_cutoff_hour; T-735 S1: replay.drift_window_days + replay.drift_check_enabled; T-717 S1: daily_review.big_wastage_multiplier; T-717 S2: the five other daily_review.* limits // T-673 added stock.lower_at_each_sale; T-659 added the five attendance.face_* keys; T-654 added social.message_retention_days and the two social.draft_cap_* keys; T-639 added the five expenses.alert_* keys; T-575 added pos.senior_id_repeat_days; T-576 added pos.require_pin_line_actions; T-621 added the two pos.offline_* keys; T-670 added pos.refill_side_max; T-741 S2 added pos.party_size_max
  });

  it('every entry carries label, help, unit, default, min, max, capability and namespace', () => {
    for (const [key, e] of entries) {
      for (const f of ['label', 'help', 'unit', 'default', 'min', 'max', 'capability', 'namespace']) {
        expect(e[f], `${key}.${f}`).toBeDefined();
      }
    }
  });

  it('every capability is manage_business_rules [kills: a rule that anyone with a lesser right may move]', () => {
    for (const [key, e] of entries) expect(e.capability, key).toBe('manage_business_rules');
  });

  it('units: money for the floor and the loan tolerance, percent for variance, withholding and VAT, as the spec table says', () => {
    const unit = (k: string) => (RULE_REGISTRY as Record<string, { unit: string }>)[k]!.unit;
    expect(unit('settlement.variance_floor_amount')).toBe('money');
    expect(unit('settlement.variance_percent')).toBe('percent');
    expect(unit('settlement.loan_final_tolerance')).toBe('money');
    expect(unit('tax.withholding_rate_percent')).toBe('percent');
    expect(unit('tax.vat_percent')).toBe('percent');
  });

  it('defaults reproduce today exactly: 50.00, 10, 0.01, 0.5, 12 (strings) [kills: a changed starting value]', () => {
    const d = (k: string) => (RULE_REGISTRY as Record<string, { default: unknown }>)[k]!.default;
    expect(d('settlement.variance_floor_amount')).toBe('50.00');
    expect(d('settlement.variance_percent')).toBe('10');
    expect(d('settlement.loan_final_tolerance')).toBe('0.01');
    expect(d('tax.withholding_rate_percent')).toBe('0.5');
    expect(d('tax.vat_percent')).toBe('12');
  });

  it('bounds: money 0..100000, percent 0..100, the loan tolerance at most 1.00; every default sits inside its own bounds [kills: an unbounded or inverted range]', () => {
    for (const [key, e] of entries) {
      const min = Number(e.min);
      const max = Number(e.max);
      const def = Number(e.default);
      expect(min, `${key} min`).toBe(key === 'loyalty.card_code_minutes' ? 5 : key === 'loyalty.card_code_length' ? 6 : key === 'attendance.face_match_threshold' ? 50 : key === 'attendance.face_challenge_seconds' ? 3 : key === 'online.unpaid_expiry_minutes' ? 5 : key === 'attendance.face_photo_retention_days' ? 1 : key === 'attendance.face_auto_templates' ? 0 : key === 'pos.offline_unsent_warn_amount' ? 1000 : key === 'social.message_retention_days' || key === 'replay.drift_window_days' || key === 'online.retention_days' ? 7 : key.startsWith('social.draft_cap_') || ['online.order_limit_per_address', 'online.order_limit_per_phone', 'online.unpaid_cap_per_store'].includes(key) ? 1 : key === 'pos.table_warn_minutes' || (key.startsWith('expenses.') && key !== 'expenses.alert_min_amount') || ['daily_review.big_wastage_multiplier', 'daily_review.refund_void_max_count', 'daily_review.advance_usual_multiplier', 'daily_review.advance_overdue_days'].includes(key) || key === 'customer.join_code_hours' || key === 'customer.request_expiry_minutes' || key === 'customer.max_pending_requests' || key === 'customer.feedback_alert_max_stars' || key === 'customer.feedback_hours_after_close' || key === 'pos.senior_id_repeat_days' || key === 'pos.receipt_lookup_days' || key === 'pos.refill_side_max' || key === 'pos.party_size_max' || key === 'pos.offline_xslip_hours' || key.startsWith('stock.count_time_limit_') || ['loyalty.pesos_per_point', 'loyalty.code_minutes', 'loyalty.login_max_tries', 'loyalty.login_window_minutes', 'loyalty.login_pause_minutes'].includes(key) ? 1 : 0); // T-621: a warning below PHP 1,000 would fire all day; an X-slip every 0 hours is not a period // T-539 S3: a warning after 0 minutes would be red at once; T-575: a repeat window of 0 days would never warn
      expect(Number.isFinite(max), `${key} max finite`).toBe(true);
      expect(def, `${key} default >= min`).toBeGreaterThanOrEqual(min);
      expect(def, `${key} default <= max`).toBeLessThanOrEqual(max);
      if (e.unit === 'percent') expect(max, `${key} percent max`).toBeLessThanOrEqual(100);
      if (e.unit === 'money') expect(max, `${key} money max`).toBeLessThanOrEqual(key === 'daily_review.refund_void_max_amount' ? 10000000 : key === 'pos.offline_unsent_warn_amount' ? 1000000 : 100000); // T-717 S2: a day's refunds can run to millions // T-621: the unsent-sales warning is a day's takings, up to PHP 1,000,000
    }
    const r = RULE_REGISTRY as Record<string, { max: unknown }>;
    expect(Number(r['settlement.variance_floor_amount']!.max)).toBe(100000);
    expect(Number(r['settlement.variance_percent']!.max)).toBe(100);
    expect(Number(r['tax.withholding_rate_percent']!.max)).toBe(100);
    expect(Number(r['tax.vat_percent']!.max)).toBe(100);
    expect(Number(r['settlement.loan_final_tolerance']!.max)).toBe(1);
  });

  it('defaults are exact: money has at most 2 decimals, percent at most 2 (so basis points are whole) [kills: a default the conversion cannot hold]', () => {
    for (const [key, e] of entries) {
      const text = String(e.default);
      expect(text, key).toMatch(/^\d+(\.\d{1,2})?$/);
    }
  });

  it('labels are plain words for a screen: not a key, no dot or underscore, no technical shorthand; distinct; help is a sentence [kills: raw keys shown to the user]', () => {
    const labels = new Set<string>();
    for (const [key, e] of entries) {
      const label = String(e.label);
      const help = String(e.help);
      expect(label.length, `${key} label`).toBeGreaterThan(3);
      expect(label, `${key} label is not the key`).not.toBe(key);
      expect(label, `${key} label has no dot or underscore`).not.toMatch(/[._]/);
      expect(label, `${key} label has no tax jargon in code form`).not.toMatch(/\b(bp|bps|centavos?|mills)\b/i);
      expect(help.length, `${key} help`).toBeGreaterThan(20);
      expect(help, `${key} help is a sentence`).toMatch(/[.?!]$/);
      labels.add(label);
    }
    expect(labels.size).toBe(entries.length);
  });

  it('namespace is the key prefix (Settlement or Tax)', () => {
    for (const [key, e] of entries) {
      expect(String(e.namespace).toLowerCase(), key).toBe(key.split('.')[0]);
    }
    // The five T-512 keys sit in Settlement or Tax; the POS namespace is T-539's keys only.
    const ns = (keys: readonly string[]) => new Set(entries.filter(([k]) => keys.includes(k)).map(([, e]) => String(e.namespace).toLowerCase()));
    expect(ns(KEYS)).toEqual(new Set(['settlement', 'tax']));
    expect(new Set(entries.map(([, e]) => String(e.namespace).toLowerCase()))).toEqual(new Set(['settlement', 'tax', 'pos', 'expenses', 'social', 'attendance', 'stock', 'daily_review', 'customer', 'loyalty', 'replay', 'pages', 'checklists', 'online']));
  });
});

describe('T-512 registry - isBusinessRuleKey', () => {
  it('true for the five keys', () => {
    for (const k of KEYS) expect(isBusinessRuleKey(k), k).toBe(true);
  });

  it('false for a typo, a near miss, an empty string and the prototype keys [kills: `in` instead of own-key; a prefix match]', () => {
    for (const s of [
      '',
      'settlement.variance_floor',
      'settlement.variance_floor_amount ',
      'SETTLEMENT.VARIANCE_FLOOR_AMOUNT',
      'tax',
      'tax.vat',
      'payroll.deduction_cap_percent',
      'toString',
      'constructor',
      'hasOwnProperty',
      '__proto__',
      'valueOf',
    ]) {
      expect(isBusinessRuleKey(s), JSON.stringify(s)).toBe(false);
    }
  });
});
