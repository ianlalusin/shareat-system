/**
 * T-512 (T-511 S5c) - the CLOSED registry of business rules an admin may change. docs/tasks/512-business-rules-s5c-spec.md.
 *
 * DB-free leaf: no `@shareat/db` import, so the settings screen and pure code read it alike. The values live in `business_rule_values`
 * (migration 0239), one dated row per change; this file says which keys exist, what they are called on screen, their starting value
 * (used when an org has no row) and their bounds. A typo in a key is a compile error here and a refusal in the writer.
 *
 * Adding a rule (T-519 adds `payroll.deduction_cap_percent`) is ONE entry here plus its caller; no migration for the table, only a seed
 * row if existing orgs need a starting row (the reader falls back to `default` when a row is absent).
 *
 * `default`, `min` and `max` are decimal strings with at most two decimals: money is pesos (centavos exact), a percent is exact in basis
 * points (percent x 100). A test pins that migration 0239's seed values equal these defaults.
 */

/** The one right that moves any rule today. A rule that needs another capability must widen `RuleDefinition.capability` and make the writer authorize it. */
export const RULE_ADMIN_CAPABILITY = 'manage_business_rules' as const;

export interface RuleDefinition {
  /** Plain words for the screen: never the key. */
  readonly label: string;
  /** One sentence saying what the number does. */
  readonly help: string;
  /** `times` (T-639) is a multiplier with at most two decimals (1.5 means one and a half times); `count` (T-639) is a whole number of things. `days` and `flag` are whole numbers: `days` a count of days, `flag` an on/off switch stored as 0 or 1 (T-575). `hours` (T-621) is a whole number of hours (a length of time), not `hour`, which is a time of day 0-23. */
  readonly unit: 'money' | 'percent' | 'hour' | 'minutes' | 'hours' | 'days' | 'flag' | 'times' | 'count';
  readonly default: string;
  readonly min: string;
  readonly max: string;
  readonly capability: typeof RULE_ADMIN_CAPABILITY;
  /** The key's first dotted segment; the screen groups by it. */
  readonly namespace: 'settlement' | 'tax' | 'pos' | 'expenses' | 'social' | 'attendance' | 'stock' | 'daily_review' | 'customer';
}

export const RULE_REGISTRY = {
  'settlement.variance_floor_amount': {
    label: 'Smallest settlement difference that counts as large (pesos)',
    help: 'A platform payout can differ from what we expected by a few pesos and still be fine. A difference counts as large only when it is more than this amount and also more than the percent below. A large difference is marked on the review screen, and a settlement short by that much cannot be recorded until it is looked into.',
    unit: 'money',
    default: '50.00',
    min: '0',
    max: '100000',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'settlement',
  },
  'settlement.variance_percent': {
    label: 'Settlement difference that counts as large (% of the day’s sales)',
    help: 'How far a platform payout may differ from what we expected, as a share of that day’s sales, before the difference counts as large. It works together with the smallest amount above: the difference must be more than both.',
    unit: 'percent',
    default: '10',
    min: '0',
    max: '100',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'settlement',
  },
  'settlement.loan_final_tolerance': {
    label: 'Most the last loan payment may be short and still match (pesos)',
    help: 'A platform sometimes takes a centavo less on the final payment of a loan. A last payment short by no more than this still counts as paid in full.',
    unit: 'money',
    default: '0.01',
    min: '0',
    max: '1',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'settlement',
  },
  'tax.withholding_rate_percent': {
    label: 'Tax withheld on each Foodpanda order (%)',
    help: 'The share of each Foodpanda order that Foodpanda holds back as tax. The system uses it to check the amount on the statement and to match the rounding to the invoice total.',
    unit: 'percent',
    default: '0.5',
    min: '0',
    max: '100',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'tax',
  },
  'tax.vat_percent': {
    label: 'VAT included in prices (%)',
    help: 'Prices and platform order amounts already include VAT. 12 means an amount is divided by 1.12 to take the VAT out. The POS uses it for every bill and senior/PWD discount, and the settlement checks use it for Foodpanda statements.',
    unit: 'percent',
    default: '12',
    min: '0',
    max: '100',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'tax',
  },
  'pos.senior_pwd_discount_percent': {
    label: 'Senior citizen and PWD discount (%)',
    help: 'The discount the law gives a senior citizen or a person with disability on their own share of the bill, after VAT is taken out of that share. The law sets it at 20. Change it only when the law changes.',
    unit: 'percent',
    default: '20',
    min: '0',
    max: '100',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'pos',
  },
  'pos.business_day_start_hour': {
    label: 'Hour a new POS business day starts (0–23)',
    help: 'Until a store closes its first day on the POS, a sale made before this hour belongs to the day before. 4 means a sale at 3:30 in the morning counts for yesterday. After the first day close, the day runs from close to close.',
    unit: 'hour',
    default: '4',
    min: '0',
    max: '23',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'pos',
  },
  'pos.table_warn_minutes': {
    label: 'Minutes before a table tile turns red',
    help: 'A table seated longer than this shows a red time bar on the POS Orders screen, so staff check on it.',
    unit: 'minutes',
    default: '90',
    min: '1',
    max: '600',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'pos',
  },
  'pos.sale_variance_tolerance': {
    label: 'Largest short payment on a POS sale that counts as normal (₱)',
    help: 'The most a cashier may accept below the bill without it being flagged as a shortfall. ₱0.01 covers normal rounding.',
    unit: 'money',
    default: '0.01',
    min: '0',
    max: '0.10', // the hard ceiling (bible row 453, Ian 11 Nov 2026)
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'pos',
  },
  'pos.senior_id_repeat_days': {
    label: 'Days a senior or PWD card number is checked for repeat use',
    help: 'When a senior or PWD card number was already used at the same store within this many days, the till warns the cashier and the sale is flagged for a manager to review. 1 means the same business day. The sale is never blocked.',
    unit: 'days',
    default: '1',
    min: '1',
    max: '30',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'pos',
  },
  'pos.receipt_lookup_days': {
    label: 'Days back the POS can look up a receipt by its number',
    help: 'Find a receipt on the POS searches this many days back. A receipt older than this is not found there, so a refund of an older sale is handled in the back office instead.',
    unit: 'days',
    default: '30',
    min: '1',
    max: '365',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'pos',
  },
  'pos.refill_side_max': {
    label: 'Most of one side a single refill request can ask for',
    help: 'A refill of a side (rice, cheese) can ask for several at once; this is the most of one side in one request. A meat refill is always one per request and ignores this.',
    unit: 'count',
    default: '20',
    min: '1',
    max: '99',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'pos',
  },
  'pos.offline_unsent_warn_amount': {
    label: 'Unsent offline sales that warn the manager',
    help: 'While the till has no internet, its sales wait on the tablet until they can be sent. When the sales waiting add up to this many pesos or more, the till shows a warning to call the manager. Selling continues; it only warns.',
    unit: 'money',
    default: '50000.00',
    min: '1000',
    max: '1000000',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'pos',
  },
  'pos.offline_xslip_hours': {
    label: 'Hours offline between automatic X-slips',
    help: 'While the till has no internet, it prints an offline X-slip (its own count of the sales on the tablet) after this many hours, and again every this many hours until the internet is back. Not a BIR reading; selling never stops.',
    unit: 'hours',
    default: '4',
    min: '1',
    max: '24',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'pos',
  },
  'pos.require_pin_line_actions': {
    label: 'Manager PIN for cancelling a line or giving a line discount',
    help: 'When On, cancelling a line, giving a discount on a line (including marking it free) and removing a line discount need a manager PIN at the till, unless the person already holds manager approval. Offline the till goes ahead and flags the action for a manager to review. Off by default.',
    unit: 'flag',
    default: '0',
    min: '0',
    max: '1',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'pos',
  },
  // T-673 S1 (Ian, 3 Dec 2026: "Count each sale live"). Org-wide; it takes effect only at a store whose new POS is live (the menu rules are the only usage source since T-685).
  'stock.lower_at_each_sale': {
    label: 'Lower stock at each sale',
    help: 'When On, every paid à la carte or add-on item takes its stock off the moment the sale is paid, using the menu rules. It applies only to stores that sell on the new POS and are live from a date on or before the sale. A sale is never refused for stock: it takes what is on hand, and the shortfall shows on the Findings screen. Off by default.',
    unit: 'flag',
    default: '0',
    min: '0',
    max: '1',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'stock',
  },
  // T-639 - the expense-alert thresholds. No seed row: the reader falls back to these defaults until an admin sets a value.
  'expenses.alert_spike_multiplier': {
    label: 'Weekly spending in a category that counts as a spike (times the usual week)',
    help: 'A category’s spending this week is compared with its usual week, the middle of the last 8 full weeks that had any spending. 1.5 means a week above one and a half times the usual is flagged. It is only a finding on the Findings screen; no expense is ever blocked.',
    unit: 'times',
    default: '1.5',
    min: '1',
    max: '20',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'expenses',
  },
  'expenses.alert_min_amount': {
    label: 'Smallest amount worth an expense alert (pesos)',
    help: 'An expense alert is raised only when the extra spending, or the single expense, is at least this many pesos. It keeps small everyday purchases from flagging. It applies to spikes, unusual single expenses, possible duplicates and expenses approved by the person who recorded them.',
    unit: 'money',
    default: '5000.00',
    min: '0',
    max: '100000',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'expenses',
  },
  'expenses.alert_outlier_multiplier': {
    label: 'How far above usual a single expense must be to stand out (times the usual spread)',
    help: 'The usual spread is how much a category’s expenses at a store normally differ from their typical amount over the last 90 days. An expense above the typical amount plus this many times that spread is flagged. At least 10 earlier expenses are needed before it judges.',
    unit: 'times',
    default: '5',
    min: '1',
    max: '50',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'expenses',
  },
  'expenses.alert_frequency_multiplier': {
    label: 'Number of expenses in a week that counts as a jump (times the usual count)',
    help: 'A category with more expenses this week than this many times its average over the last 8 weeks is flagged, once it also reaches the fewest-expenses count below. 2 means double the usual.',
    unit: 'times',
    default: '2',
    min: '1',
    max: '20',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'expenses',
  },
  'expenses.alert_frequency_min_count': {
    label: 'Fewest expenses in a week before a jump is flagged',
    help: 'A jump in how many expenses a category has this week is flagged only when there are at least this many. It keeps a category that normally has none or one from flagging on two or three.',
    unit: 'count',
    default: '4',
    min: '1',
    max: '1000',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'expenses',
  },
  'social.message_retention_days': {
    label: 'How long customer messages are kept in the inbox (days)',
    help: 'Messenger conversations are customer text. Messages older than this many days are deleted by the Purge old messages button on the inbox settings page, and a conversation left with no messages goes with them.',
    unit: 'days',
    default: '180',
    min: '7',
    max: '3650',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'social',
  },
  'social.draft_cap_per_conversation_hour': {
    label: 'Most AI draft replies for one customer in an hour',
    help: 'The AI writes one draft for each new customer message. When one customer has already had this many drafts in the last hour, the next message is stored with no draft and the inbox says so. This keeps one chatty or hostile sender from running up the AI bill.',
    unit: 'count',
    default: '6',
    min: '1',
    max: '100',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'social',
  },
  'social.draft_cap_per_channel_day': {
    label: 'Most AI draft replies for one Facebook page in a day',
    help: 'Counted over the last 24 hours across all customers of the page. Once a page has had this many drafts, new messages are stored with no draft until the count falls again.',
    unit: 'count',
    default: '300',
    min: '1',
    max: '10000',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'social',
  },
  'attendance.face_match_threshold': {
    label: 'How closely a clock-in selfie must match the enrolled face (%)',
    help: 'When staff clock in with the camera, the selfie is compared with that person’s own enrolled face and given a similarity. At or above this percent the clock-in is accepted as matched. Below it the clock-in is still recorded, and marked for a manager to check. A higher number flags more clock-ins; a lower number lets more through unchecked. ⚠ The starting value of 60 is a PLACEHOLDER, not a measured operating point: it is a cosine similarity on the server’s own face embedding (not the Human library’s similarity() score) and must be calibrated on real captures at Lipa in the S2 trial before anyone relies on it.',
    unit: 'percent',
    default: '60',
    min: '50',
    max: '99',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'attendance',
  },
  'attendance.face_photo_retention_days': {
    label: 'How long clock-in photos are kept (days)',
    help: 'Each camera clock-in keeps its selfie so a manager can check it. After this many days the photo and the face data kept with it are deleted. The clock-in itself stays.',
    unit: 'days',
    default: '90',
    min: '1',
    max: '365',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'attendance',
  },
  'attendance.face_auto_templates': {
    label: 'Recent good clock-ins kept as extra reference faces (count)',
    help: 'A clear, well-matched clock-in selfie may be kept as an extra reference for that person, so the system keeps up with a new haircut or glasses. Only this many are kept per person; the oldest is dropped when a new one is added. 0 turns this off.',
    unit: 'count',
    default: '5',
    min: '0',
    max: '10',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'attendance',
  },
  'attendance.face_auto_template_margin': {
    label: 'Extra similarity a clock-in needs before it is kept as a reference face (percentage points)',
    help: 'A clock-in selfie may only be kept as an extra reference face when it matched the person’s ORIGINAL enrolment by at least this many points above the match percent (never when it matched a reference that was itself kept from an earlier clock-in), so a slow drift cannot walk the reference to someone else.',
    unit: 'percent',
    default: '10',
    min: '0',
    max: '50',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'attendance',
  },
  'attendance.face_challenge_seconds': {
    label: 'Seconds allowed to do the camera check (blink, turn, smile)',
    help: 'Before the selfie is taken the person is asked to do one small thing, such as blink. This many seconds are allowed to do it, then the screen says Try again.',
    unit: 'count',
    default: '8',
    min: '3',
    max: '30',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'attendance',
  },
  // T-717 - the daily review's thresholds (the 'Daily review' group on /settings/business-rules). No seed row: the reader falls back to the default until an admin sets a value.
  'daily_review.big_wastage_multiplier': {
    label: 'How many times a store’s usual wastage counts as a big one (times the usual)',
    help: 'The daily review compares each wastage with the middle (median) of that store’s wastages over the last 60 days. A wastage above this many times that usual amount is listed for a look. 3 means three times the usual. It only adds a line to the daily review; nothing is ever blocked or changed.',
    unit: 'times',
    default: '3',
    min: '1',
    max: '50',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'daily_review',
  },
  // T-721 (diner app C1) - the Customer app group. No seed row: the reader falls back to these defaults until an admin sets a value (like daily_review.*). The rules are per ORGANISATION; the per-store gate is the store's POS mode (test or live).
  'customer.app_enabled': {
    label: 'Diners can order from their phone',
    help: 'When On, a diner at an open dine-in table can join it from their phone with the table code or by scanning the QR on the slip, at every store whose new POS is on. When Off, the table code button on the POS says so and diners are told ordering from the phone is not on.',
    unit: 'flag',
    default: '0',
    min: '0',
    max: '1',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'customer',
  },
  'customer.join_code_hours': {
    label: 'Hours a table code stays valid (hours)',
    help: 'A table code and its QR stop working this many hours after the cashier made them, or as soon as the table is paid or voided, or a new code is made. Everyone then has to join again with the new slip.',
    unit: 'hours',
    default: '2',
    min: '1',
    max: '12',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'customer',
  },
  // T-731 (diner app C5) - what a diner's feedback does. The Google review LINK is per store (a text, so not a rule): Settings > Customer app, the store's own record.
  'customer.google_review_min_stars': {
    label: 'Stars from which a diner is offered the Google review link (stars)',
    help: 'After a diner sends feedback with at least this many stars, and the store has a Google review link set (Settings > Customer app), the thank-you screen offers the link. 4 means 4 and 5 stars are offered it.',
    unit: 'count',
    default: '4',
    min: '1',
    max: '5',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'customer',
  },
  'customer.feedback_alert_max_stars': {
    label: 'Stars up to which feedback alerts the manager (stars)',
    help: 'Feedback with this many stars or fewer shows on the store’s POS (Feedback tab) until a manager acknowledges it. 2 means 1 and 2 stars raise an alert. It never blocks anything; the diner is only told a manager has been told.',
    unit: 'count',
    default: '2',
    min: '1',
    max: '4',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'customer',
  },
  'customer.feedback_hours_after_close': {
    label: 'Hours a diner may still send feedback after the table is paid (hours)',
    help: 'A diner can send feedback while their table is open and for this many hours after it was paid or voided. After that the phone says the visit has ended. A phone’s table pass also ends with the table code, so the real limit is the earlier of the two.',
    unit: 'hours',
    default: '2',
    min: '1',
    max: '24',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'customer',
  },
  'daily_review.cash_difference_tolerance': {
    label: 'Cash difference the daily review lets pass (₱)',
    help: 'A till count that closes short or over, or a remittance that comes in short or over, by more than this amount is listed in the daily review. A difference of exactly this amount, or less, is not. It only adds a line to the review; nothing is blocked or changed.',
    unit: 'money',
    default: '50.00',
    min: '0',
    max: '100000',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'daily_review',
  },
  'daily_review.refund_void_max_count': {
    label: 'Most refunds and voided tables one cashier may do in a day (count)',
    help: 'A cashier whose refunds plus voided tables on one day are more than this number is listed in the daily review. 3 means the fourth one is listed. It only adds a line to the review; nothing is blocked.',
    unit: 'count',
    default: '3',
    min: '1',
    max: '200',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'daily_review',
  },
  'daily_review.refund_void_max_amount': {
    label: 'Most one cashier may refund in a day (₱)',
    help: 'A cashier whose refunds add up to more than this amount on one day is listed in the daily review, even when there are only a few of them. It only adds a line to the review; nothing is blocked.',
    unit: 'money',
    default: '2000.00',
    min: '0',
    max: '10000000',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'daily_review',
  },
  'daily_review.advance_usual_multiplier': {
    label: 'How many times a person’s usual salary advance counts as a big one (times the usual)',
    help: 'The daily review compares a salary advance with the middle (median) of that person’s earlier advances. An advance above this many times that usual amount is listed. A person’s first advance has no usual, so it is not listed for this. It only adds a line to the review.',
    unit: 'times',
    default: '2',
    min: '1',
    max: '50',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'daily_review',
  },
  'daily_review.advance_overdue_days': {
    label: 'Days after which an unpaid salary advance counts as overdue (days)',
    help: 'When someone is given a new salary advance while an earlier one of theirs, older than this many days, is still not paid back, the daily review lists it. It only adds a line to the review; nothing is blocked.',
    unit: 'days',
    default: '60',
    min: '1',
    max: '365',
    capability: RULE_ADMIN_CAPABILITY,
    namespace: 'daily_review',
  },
} as const satisfies Record<string, RuleDefinition>;

export type BusinessRuleKey = keyof typeof RULE_REGISTRY;

export type RuleUnit = RuleDefinition['unit'];

/** Own keys only: `'toString'`, `'__proto__'` and any near miss are not rules. */
export function isBusinessRuleKey(key: string): key is BusinessRuleKey {
  return Object.prototype.hasOwnProperty.call(RULE_REGISTRY, key);
}
