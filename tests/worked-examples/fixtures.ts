/**
 * T-108 — the worked examples. docs/tasks/108-worked-examples.md.
 *
 * THIS FILE IS THE SOURCE OF TRUTH. `docs/POSTING-PATTERNS.md` is written FROM these
 * fixtures and a test (tests/unit/posting-patterns-doc.test.ts) asserts the two cannot
 * disagree — every fixture id appears in the doc, and every pattern in the doc has a
 * fixture (Contract §1). Do not hand-edit an account, an amount, or a party in the doc
 * without changing it here first.
 *
 * Each fixture states the EXACT lines a business event posts — account, side, amount,
 * party, in order — proved by posting it through the real `postEntry` against real
 * Postgres and reading the result back from `journal_lines`
 * (tests/integration/posting-patterns.test.ts). "Balances" is not the bar; the wrong two
 * accounts balance perfectly too.
 *
 * Ordered per the spec: expense_payment, sale, salary_advance, transfer, depreciation
 * first (79% of v1's 12,824-leg corpus), then the rest of the Required table, then the
 * "Include; cheap" group, then three v2-only additions with no v1 sourceType (reversal is
 * proved generically over every fixture below rather than named per-fixture — see the
 * integration test's invariant 4).
 *
 * Money is always a decimal string. No arithmetic happens in this file — every amount is
 * typed by hand as a literal, exactly as it will be read back from `numeric(14,2)`
 * (invariant 12 asserts this structurally: no fixture source line matches a float
 * literal).
 */

export type PartyType =
  | 'supplier'
  | 'customer'
  | 'employee'
  | 'store'
  | 'channel'
  | 'money_account'
  | 'loan'
  | 'cash_request'
  | 'owner';

export interface PartyRef {
  type: PartyType;
  /** Free text — party_id carries no FK yet (DEF-040; suppliers/customers/channels are
   * Phase 2 tables). For party_type='store' this is the OTHER store's `code`, chosen by
   * the test fixture, not a database-generated id — see commissary_dispatch.transfer. */
  id: string;
}

export interface FixtureLine {
  /** e.g. '6200' — never a uuid (postEntry's own Contract §1). */
  accountCode: string;
  /** Exactly one of debit/credit is set; the other reads back '0.00'. Never both, never
   * neither — the same CHECK journal_lines_exactly_one_side_check enforces at the row. */
  debit?: string;
  credit?: string;
  /** Explicit on every line, `null` included — Contract §2's own rule. */
  party: PartyRef | null;
  /** The channel dimension (bible §16.4) — nullable, revenue/channel-fee lines only. */
  channelId?: string | null;
  /** Resolves to a real store id at test time — only commissary_dispatch.transfer needs
   * two distinct stores; every other fixture leaves this unset (store_id stays null). */
  storeRef?: 'commissary' | 'branch1';
  lineMemo?: string;
}

export interface WorkedExample {
  /** dotted-namespace id, e.g. 'expense.cash.simple'. Must be unique. Parsed out of
   * docs/POSTING-PATTERNS.md by the doc-parity test — see that file's own comment for the
   * exact grammar. */
  id: string;
  /** The real v1 sourceType this corresponds to (leg-mapping.ts's own naming, snake_case,
   * not T-113's kebab-case spec names — see that file's FINDING comment), or a v2-only tag
   * for the three additions with no v1 equivalent: 'reversal' (proved generically, not its
   * own fixture), 'year_close', 'opening_balance'. */
  sourceType: string;
  title: string;
  narrative: string;
  /** v1 leg count from the task spec's frequency table, where it has one — omitted for the
   * three v2-only additions and for the two owner-equity/liability-payment fixtures ADR-005
   * flags as required-for-January despite having no large v1 leg count of their own. */
  frequency?: number;
  /** What the module posting this would actually be given — illustrative, not executed. */
  input: Record<string, unknown>;
  /** The exact lines, in order. This is the fixture. */
  expect: FixtureLine[];
  /** Prior entries this fixture needs to exist first to be economically meaningful —
   * posted before `expect`, not themselves asserted as this fixture's own lines. Only
   * year_close.annual (needs real P&L activity to close) uses this — opening_balance.reconcile
   * deliberately does NOT: it depends on opening_balance.load's own entry, and is ordered
   * directly after it in this array, so the integration test's single shared corpus already
   * has load's posting by the time reconcile runs (re-declaring it as `setup` here would
   * double-post it — caught by invariant 10 during development, see that fixture's trap). */
  setup?: FixtureLine[][];
  /** YYYY-MM-DD. Same date used for every entry in `setup` too, unless a setup entry needs
   * its own date — see year_close.annual, which overrides per-setup-entry. */
  entryDate: string;
  /** Per-setup-entry date override, parallel to `setup` — only year_close.annual uses
   * this (its setup entries predate its own close date by definition). */
  setupEntryDates?: string[];
  /** Per-setup-entry sourceType override, parallel to `setup` — year_close.annual's setup
   * entries are ORDINARY sale/expense postings that happen to occur during the year being
   * closed, not year-close entries themselves. Without this, the test harness would tag them
   * with this fixture's own `sourceType` ('year_close'), and a default date-range P&L query
   * (which excludes source_type='year_close') would wrongly hide the very revenue/expense
   * activity invariant 11 needs to prove is NOT hidden — caught during development. */
  setupSourceTypes?: string[];
  /** The trap, the field that lies, the account that looks right and is not — written for
   * a human reading docs/POSTING-PATTERNS.md at 11pm. Optional; most fixtures don't need
   * one, but every fixture named in Contract §4 does. */
  trap?: string;
}

const D = (accountCode: string, amount: string, party: PartyRef | null = null, extra: Partial<FixtureLine> = {}): FixtureLine => ({
  accountCode,
  debit: amount,
  party,
  ...extra,
});
const C = (accountCode: string, amount: string, party: PartyRef | null = null, extra: Partial<FixtureLine> = {}): FixtureLine => ({
  accountCode,
  credit: amount,
  party,
  ...extra,
});

export const WORKED_EXAMPLES: readonly WorkedExample[] = [
  // =========================================================================================
  // expense_payment — 4,396 legs, the single most common event. Bible §16.0's diagnosis in
  // one word: v1 posts the funding leg(s) only (cash/AP/online OUT) and never the
  // classification leg (the expense account itself) — "there is no revenue or expense leg
  // at all." Every fixture below adds the missing classification leg back in.
  // =========================================================================================
  {
    id: 'expense.cash.simple',
    sourceType: 'expense_payment',
    title: 'Cash expense, single payment',
    narrative: 'A ₱1,200 delivery of pork paid in cash from the cashier drawer. A COGS category ' +
      '(meat) is expensed directly on receipt — this is the correct Phase 1 treatment: the ' +
      'two-stage purchase→inventory→consumption posting (COA-ALIGNMENT §4.1) needs real ' +
      'inventory tracking, which is Phase 3. Until then, a COGS purchase is a same-shape cash ' +
      'expense as any other, just posted to a 5xxx account instead of a 6xxx one.',
    frequency: 4396,
    input: { totalAmount: '1200.00', particulars: 'Pork delivery', expenseEntryGroup: 'COGS', payments: [{ method: 'cash', amount: '1200.00' }] },
    expect: [
      D('5100', '1200.00', null, { lineMemo: 'Pork delivery' }),
      C('1110', '1200.00', null, { lineMemo: 'cash payment #1' }),
    ],
    entryDate: '2026-01-15',
    trap: 'This posts to 5100 (COGS — food) even though inventory does not exist yet in this ' +
      'phase. Do not "wait for Phase 3" before posting expenses — the classification leg is ' +
      'required NOW (invariant 2); the two-stage inventory refinement is a LATER, additive ' +
      'change to where the debit lands, not a reason to omit it today.',
  },
  {
    id: 'expense.split.cash-online',
    sourceType: 'expense_payment',
    title: 'Split-payment expense — one entry, several credit lines',
    narrative: 'A ₱3,500 supplies order paid partly from the cashier drawer (₱2,000) and partly ' +
      'from an online wallet (₱1,500). The most common shape in the whole v1 dataset: ONE ' +
      'expense, SEVERAL payment methods, ONE journal entry with several credit lines.',
    frequency: 4396,
    input: {
      totalAmount: '3500.00', particulars: 'Kitchen supplies', expenseEntryGroup: 'OPEX',
      payments: [{ method: 'cash', amount: '2000.00' }, { method: 'online', amount: '1500.00', accountId: 'gcash-main' }],
    },
    expect: [
      D('6500', '3500.00', null, { lineMemo: 'Kitchen supplies' }),
      C('1110', '2000.00', null, { lineMemo: 'cash payment #1' }),
      C('1140', '1500.00', { type: 'money_account', id: 'money_account:gcash-cashier' }, { lineMemo: 'online payment #2' }),
    ],
    entryDate: '2026-01-15',
  },
  {
    id: 'expense.credit.ap',
    sourceType: 'expense_payment',
    title: 'Credit expense — books to AP, not cash',
    narrative: 'A ₱8,000 supplies order on 30-day terms from a named supplier. No cash moves; ' +
      'the obligation grows the AP control account instead.',
    frequency: 4396,
    input: { totalAmount: '8000.00', particulars: 'Packaging order', expenseEntryGroup: 'OPEX', supplierId: 'SUP-0450', payments: [{ method: 'credit', amount: '8000.00' }] },
    expect: [
      D('6500', '8000.00', null, { lineMemo: 'Packaging order' }),
      C('2110', '8000.00', { type: 'supplier', id: 'supplier:SUP-0450' }, { lineMemo: 'AP payment #1' }),
    ],
    entryDate: '2026-01-15',
    trap: '2110 is a control account (T-118, DEF-037). Every credit-method payment MUST carry ' +
      'the supplier as a party or the database rejects the line outright — DEF-049 found that ' +
      '`postEntry` could not do this at all until this task fixed it. A credit expense with no ' +
      'supplierId is not postable; it quarantines (see packages/etl/src/convert.ts\'s ' +
      "`missing_supplier_party` reason) rather than posting an unattributable control line.",
  },
  {
    id: 'expense.reimbursable',
    sourceType: 'expense_payment',
    title: 'Reimbursable expense — staff paid out of pocket, company owes them',
    narrative: "A staff member fronted ₱650 for an emergency repair. The company now owes THEM " +
      '— a liability, not an asset, confirming bible §COA-ALIGNMENT §3 answer #1: "we owe to ' +
      'staff — staff own money they spend for business needs."',
    frequency: 4396,
    input: { totalAmount: '650.00', particulars: 'Emergency AC repair', expenseEntryGroup: 'OPEX', payments: [{ method: 'reimbursable', amount: '650.00', staffId: 'STAFF-0128' }] },
    expect: [
      D('6600', '650.00', null, { lineMemo: 'Emergency AC repair' }),
      C('2130', '650.00', { type: 'employee', id: 'employee:STAFF-0128' }, { lineMemo: 'reimbursable payment #1' }),
    ],
    entryDate: '2026-01-15',
    trap: 'Reimbursement is expense-FIRST, cash-LATER — the opposite of a salary advance ' +
      '(cash-first, an asset). Booking this as an asset is the live v1 misclassification ' +
      "COA-ALIGNMENT's §3 answer #1 corrects: today it defaults to the debit side because " +
      "`inferAccountNature` has no rule for `staff_reimbursable__`, understating liabilities.",
  },

  // =========================================================================================
  // reimbursement — the settlement half of expense.reimbursable, completing create -> pay.
  // Not its own v1 sourceType (v1's builder is `reimbursement_payout`) but named explicitly
  // in bible §16.10's minimum-pattern list.
  // =========================================================================================
  {
    id: 'reimbursement.payout',
    sourceType: 'reimbursement_payout',
    title: 'Reimbursement payout — settling the liability created above',
    narrative: 'The ₱650 owed to the staff member from expense.reimbursable is paid out in cash. ' +
      'Pure balance sheet — the expense was already recognised when the liability was created.',
    input: { staffId: 'STAFF-0128', amount: '650.00', method: 'cash' },
    expect: [
      D('2130', '650.00', { type: 'employee', id: 'employee:STAFF-0128' }, { lineMemo: 'reimbursement payout' }),
      C('1110', '650.00', null, { lineMemo: 'cash payout' }),
    ],
    entryDate: '2026-01-20',
  },

  // T-369 S8 (DEF-551). `storeRef` here means two distinct stores, exactly as commissary_dispatch.transfer uses it:
  // 'branch1' is the OWING store (Lipa) and 'commissary' is the PAYING store (Malvar) — not a commissary relationship.
  {
    id: 'reimbursement.payout-cross-store',
    sourceType: 'reimbursement_payout',
    title: "Reimbursement payout from another store's safe — each store's own lines net to zero",
    narrative: "The ₱650 owed to the staff member at Lipa is paid out of MALVAR's office safe. The safe's credit sits at " +
      "the safe's store, so Malvar's safe is the one that falls; Lipa's liability is discharged with Malvar's money, " +
      'so Lipa now owes Malvar and Malvar is owed by Lipa, in the same single entry.',
    input: { staffId: 'STAFF-0128', amount: '650.00', method: 'cash', owingStoreCode: 'STORE-BRANCH1', payingStoreCode: 'STORE-COMMISSARY' },
    expect: [
      D('2130', '650.00', { type: 'employee', id: 'employee:STAFF-0128' }, { storeRef: 'branch1', lineMemo: 'reimbursement payout' }),
      C('2150', '650.00', { type: 'store', id: 'STORE-COMMISSARY' }, { storeRef: 'branch1', lineMemo: 'due to commissary' }),
      D('1250', '650.00', { type: 'store', id: 'STORE-BRANCH1' }, { storeRef: 'commissary', lineMemo: 'due from branch' }),
      C('1130', '650.00', null, { storeRef: 'commissary', lineMemo: 'cash payout from the safe' }),
    ],
    entryDate: '2026-01-20',
    trap: "the credit at the OWING store balances perfectly and is wrong: `balanceOf` reads a safe at the safe's own store, " +
      "so the paying safe never moves and the owing store's cash goes negative (DEF-551). `expense_payment` and " +
      '`ap_payment` have exactly the same shape when the money account belongs to another store.',
  },

  // =========================================================================================
  // sale — 2,945 legs. v1's OWN builder (sale.builder.ts) posts ONLY the cash/online legs —
  // zero revenue, zero discount, zero comp lines, ever (confirmed by reading it directly,
  // read-only). This is bible §16.0's diagnosis at its starkest: a ₱2,945-leg sourceType with
  // NO nominal leg at all. The pattern below is what convertSalesDay (packages/etl/src/
  // convert.ts, already implemented and tested against real Postgres by T-113/T-117) already
  // synthesises — this fixture set formalises that already-decided pattern, not a new one.
  // =========================================================================================
  {
    id: 'sale.unli.simple',
    sourceType: 'sale',
    title: 'Dine-in unlimited (unli), cash only',
    narrative: 'A ₱5,600 day of pure unli sales, paid entirely in cash. `dineInSales` maps ' +
      'straight to 4100 — GLOSSARY.md: dineInSales means UNLIMITED-PACKAGE sales only, not ' +
      '"all dine-in", and it needs no reconstruction because POS already computes it that way.',
    frequency: 2945,
    input: { id: '2026-01-15', totalSales: 5600.0, dineInSales: 5600.0, takeOutSales: 0, cashPayments: 5600.0, seniorDiscount: 0, pwdDiscount: 0, otherDiscount: 0, totalDiscounts: 0, comps: 0 },
    expect: [
      D('1110', '5600.00', null, { lineMemo: 'cash tender' }),
      C('4100', '5600.00', null, { lineMemo: 'dine-in unlimited' }),
    ],
    entryDate: '2026-01-15',
  },
  {
    id: 'sale.alacarte.simple',
    sourceType: 'sale',
    title: 'À la carte — includes dine-in à la carte, take-out AND delivery',
    narrative: 'A ₱780 day of à la carte sales, cash only. `takeOutSales` is the field name, but ' +
      "GLOSSARY.md warns it is a RESIDUAL — `Math.max(0, totalGross - dineInSales)` — that " +
      'absorbs dine-in à la carte, take-out, and delivery alike, because POS has no take-out ' +
      'flag at all (COA-ALIGNMENT §2: 4200 was withdrawn for exactly this reason). It all posts ' +
      'to 4150.',
    frequency: 2945,
    input: { id: '2026-01-16', totalSales: 780.0, dineInSales: 0, takeOutSales: 780.0, cashPayments: 780.0, seniorDiscount: 0, pwdDiscount: 0, otherDiscount: 0, totalDiscounts: 0, comps: 0 },
    expect: [
      D('1110', '780.00', null, { lineMemo: 'cash tender' }),
      C('4150', '780.00', null, { lineMemo: 'à la carte (incl. take-out)' }),
    ],
    entryDate: '2026-01-16',
    trap: '`takeOutSales` is NOT a measurement of take-out orders — never chart it as one. A ' +
      'non-zero value is everything that is not unli: dine-in à la carte, take-out, delivery, ' +
      'all mixed together. Treat it as a reconciliation signal, never a revenue breakdown.',
  },
  {
    id: 'sale.discount.senior-pwd',
    sourceType: 'sale',
    title: 'Senior / PWD discount — contra-revenue, never an expense',
    narrative: 'A ₱1,000 unli sale with a ₱200 senior-citizen discount; ₱800 cash actually ' +
      'tendered. In v1 this discount is HARDCODED TO ZERO on the live sales-entry path (bible ' +
      '§16.7 defect #3) — the worked example is what it SHOULD be, and the gap is the finding.',
    frequency: 2945,
    input: { id: '2026-01-17', totalSales: 1000.0, dineInSales: 1000.0, takeOutSales: 0, cashPayments: 800.0, seniorDiscount: 200.0, pwdDiscount: 0, otherDiscount: 0, totalDiscounts: 200.0, comps: 0 },
    expect: [
      D('1110', '800.00', null, { lineMemo: 'cash tender' }),
      D('4900', '200.00', null, { lineMemo: 'senior/PWD/other discount' }),
      C('4100', '1000.00', null, { lineMemo: 'dine-in unlimited' }),
    ],
    entryDate: '2026-01-17',
    trap: 'No VAT is computed anywhere — Shareat System is a management ledger, not a statutory ' +
      'filing basis (bible decision #75). This discount reduces revenue for internal reporting; ' +
      'it is not a BIR VAT-exemption computation and must never be presented as one.',
  },
  {
    id: 'sale.comps',
    sourceType: 'sale',
    title: 'Comps — contra-revenue, never marketing expense',
    narrative: 'A ₱500 unli sale where ₱100 of it was comped (given away complimentary); ₱400 ' +
      'cash tendered. Ian confirmed directly: comps are revenue foregone, never a cost incurred.',
    frequency: 2945,
    input: { id: '2026-01-18', totalSales: 500.0, dineInSales: 500.0, takeOutSales: 0, cashPayments: 400.0, seniorDiscount: 0, pwdDiscount: 0, otherDiscount: 0, totalDiscounts: 0, comps: 100.0 },
    expect: [
      D('1110', '400.00', null, { lineMemo: 'cash tender' }),
      D('4950', '100.00', null, { lineMemo: 'comps' }),
      C('4100', '500.00', null, { lineMemo: 'dine-in unlimited' }),
    ],
    entryDate: '2026-01-18',
    trap: 'Comps post to 4950 (Sales returns and voids), NOT 4900 (Sales discounts) — confirmed ' +
      'by bible decision-log row 74 ("comps are contra-revenue (4950), not marketing expense"), ' +
      'docs/GLOSSARY.md\'s own comps entry, and packages/etl/src/convert.ts\'s already-tested ' +
      "`ACCOUNTS.SALES_RETURNS_AND_VOIDS` mapping. T-108's own task spec text says \"DR 4900\" " +
      'for comps in its §4 table — that line is WRONG, contradicted by three independent, ' +
      'already-decided sources, and is reported as a spec defect in the task report rather than ' +
      'followed. 4900 is reserved for senior/PWD/other DISCOUNTS; comps are a distinct account.',
  },
  {
    id: 'sale.mixed',
    sourceType: 'sale',
    title: 'The full pattern — cash, online, unli, à la carte, discount and comps together',
    narrative: 'A ₱5,450 day: ₱3,000 cash, ₱2,000 online, ₱300 discount, ₱150 comps, ₱4,450 of ' +
      'it unli and ₱1,000 à la carte. The complete shape every module should copy — six lines, ' +
      'debits (tender + contra-revenue) first, credits (revenue) last.',
    frequency: 2945,
    input: {
      id: '2026-01-19', totalSales: 5450.0, dineInSales: 4450.0, takeOutSales: 1000.0,
      cashPayments: 3000.0, onlineBreakdown: { 'gcash-main': 2000.0 },
      seniorDiscount: 300.0, pwdDiscount: 0, otherDiscount: 0, totalDiscounts: 300.0, comps: 150.0,
    },
    expect: [
      D('1110', '3000.00', null, { lineMemo: 'cash tender' }),
      D('1140', '2000.00', { type: 'money_account', id: 'money_account:gcash-main' }, { lineMemo: 'online: gcash-main' }),
      D('4900', '300.00', null, { lineMemo: 'senior/PWD/other discount' }),
      D('4950', '150.00', null, { lineMemo: 'comps' }),
      C('4100', '4450.00', null, { lineMemo: 'dine-in unlimited' }),
      C('4150', '1000.00', null, { lineMemo: 'à la carte (incl. take-out)' }),
    ],
    entryDate: '2026-01-19',
    trap: 'The balance identity is TWO separate checks, not one: (1) cash + online + discounts ' +
      '+ comps = totalSales (the tender side), AND (2) dineInSales + takeOutSales = totalSales ' +
      '(the revenue side). A sales day that fails either quarantines rather than posting a ' +
      'guessed entry (T-113 §3 rule 1 — never guess a mapping).',
  },
  {
    id: 'sale.pos-correction',
    sourceType: 'sale',
    title: 'POS changed a verified day afterwards — a correcting entry (T-375 S6)',
    narrative: 'v2-only. A verified D1 day was posted at ₱1,050 paid; POS later shows a voided ₱50 cash ' +
      'receipt (₱1,000 paid, package figure ₱550). The posted day entry and figures never change; a manager ' +
      'posts the checked feed lines minus what the ledger already holds, netted per account and party: ' +
      'Dr 4100 ₱50, Cr 1110 ₱50.',
    input: { paidThen: 1050.0, paidNow: 1000.0, unliThen: 600.0, unliNow: 550.0, cashThen: 700.0, cashNow: 650.0 },
    expect: [
      D('4100', '50.00'),
      C('1110', '50.00'),
    ],
    entryDate: '2026-01-20',
    trap: '"New" must use the SAME composition as verify (routeInputForDay) and "old" must come from the ' +
      'ledger, not from re-deriving the old feed with current tenders, or a platform day, a refund day ' +
      'or a remapped tender produces phantom lines.',
  },
  // T-511 S6b (migration 0243): the platform file figure replaces the staff figure. Both directions, one fixture each (a fixture has one `expect`).
  // storeRef: 'branch1' is the sales day's store. The party is the channel on 1220.
  {
    id: 'sale.platform-correction',
    sourceType: 'sale',
    title: 'The platform file is higher than staff typed — a correcting entry (T-511 S6b)',
    narrative:
      'v2-only. Staff typed a ₱9,000 Foodpanda day and it was verified and posted (Dr 1220 ₱9,000, Cr 4150 ₱9,000). The Foodpanda ' +
      'statement for the same day says ₱10,000. The staff figure stays as typed; the file figure is the truth for sales and the receivable, ' +
      'so a manager approving the file posts the difference: Dr 1220 ₱1,000 (party the channel), Cr 4150 ₱1,000, dated on the sales day ' +
      'if its month is open, otherwise on the first open date after it.',
    input: { channel: 'Foodpanda', businessDate: '2026-01-10', staffFigure: '9000.00', fileFigure: '10000.00' },
    expect: [
      D('1220', '1000.00', { type: 'channel', id: 'CH-FOODPANDA' }, { storeRef: 'branch1', lineMemo: 'Foodpanda file correction' }),
      C('4150', '1000.00', null, { storeRef: 'branch1', lineMemo: 'Foodpanda file correction' }),
    ],
    entryDate: '2026-01-10',
    trap:
      'delta = file figure - what the LEDGER holds for that channel and day (the staff entry plus earlier corrections), never ' +
      '`sales_day_channels.amount`, which is never overwritten. The party on 1220 is the channel, or the platform aging and the settlement ' +
      'cannot see the receivable. A zero delta posts nothing at all.',
  },
  {
    id: 'sale.platform-correction-lower',
    sourceType: 'sale',
    title: 'The platform file is lower than staff typed — the correcting entry reversed (T-511 S6b, DEF-810)',
    narrative:
      'v2-only. Staff typed an ₱11,000 Foodpanda day; the Foodpanda statement says ₱10,000. Without a correction the settlement ' +
      'clears ₱10,000 and ₱1,000 stays stuck on 1220 with no sweep (DEF-810). The correcting entry is the same pair the other way round: ' +
      'Dr 4150 ₱1,000, Cr 1220 ₱1,000 (party the channel). The settlement then clears the receivable to exactly zero.',
    input: { channel: 'Foodpanda', businessDate: '2026-01-10', staffFigure: '11000.00', fileFigure: '10000.00' },
    expect: [
      D('4150', '1000.00', null, { storeRef: 'branch1', lineMemo: 'Foodpanda file correction' }),
      C('1220', '1000.00', { type: 'channel', id: 'CH-FOODPANDA' }, { storeRef: 'branch1', lineMemo: 'Foodpanda file correction' }),
    ],
    entryDate: '2026-01-10',
    trap:
      'A negative delta is the SAME two accounts on the opposite sides, not a different pair and not a negative amount: ' +
      'debit and credit are never negative. The revenue account is the one the original sales-day posting used (4150), never a new one.',
  },
  {
    id: 'sale.pos-short-payment',
    sourceType: 'sale',
    title: 'The POS took a few centavos less than the bill — the gap is Cash over and short (T-558, bible row 459)',
    narrative:
      'v2-only, POS-derived days. The day\'s receipts total ₱1,000.00 of unli; one receipt was paid one centavo short, so the ' +
      'tenders total ₱999.99 cash. Revenue stays at the full receipt prices, the tender line shows what was taken, and the ' +
      'gap posts as one 7350 debit (Ian, 2026-11-11, bible row 459).',
    input: { businessDate: '2026-01-12', gross: '1000.00', cashTendered: '999.99', variance: '0.01' },
    expect: [
      D('1110', '999.99', null, { lineMemo: 'cash tender' }),
      D('7350', '0.01', null, { lineMemo: 'short payment within tolerance' }),
      C('4100', '1000.00', null, { lineMemo: 'dine-in unlimited' }),
    ],
    entryDate: '2026-01-12',
    trap:
      'Never lower revenue to match the cash and never charge the gap to the cashier (1230): a short payment the till accepted ' +
      'is a sale at full price with a cash shortfall, which is what 7350 carries (the same account remittance.overage swings the other way).',
  },
  {
    id: 'sale.pos-refund-excess',
    sourceType: 'sale',
    title: 'A POS method refunded more than it took in the Z (T-614 S1, DEF-940)',
    narrative:
      'v2-only, POS Z. Cash refunded for a sale of an earlier day is ₱750.00 and the cash taken in the Z window is ₱250.00, so cash nets to minus ₱500.00. ' +
      'The sales day floors cash at 0 and its refunds figure drops by the same ₱500.00; the ₱500.00 posts as its own entry at the Z, dated the Z business date: ' +
      'Dr 4950 sales returns and voids / Cr the cashier drawer 1110 (a wallet: 1140 with its money account as party). A sales day built from a Z can never be voided (T-531), ' +
      'so this entry is permanent, like a Convert entry.',
    input: { businessDate: '2026-01-13', method: 'cash', refunded: '750.00', taken: '250.00', excess: '500.00' },
    expect: [
      D('4950', '500.00', null, { lineMemo: 'sales returns and voids' }),
      C('1110', '500.00', null, { lineMemo: 'cashier drawer' }),
    ],
    entryDate: '2026-01-13',
    trap:
      'Never let the sales day hold a negative cash or wallet figure, and never post the whole refund twice: the day keeps only the refunds the takings of the same method covered; ' +
      'the excess is the other entry.',
  },
  {
    id: 'deposit.taken',
    sourceType: 'pos_deposit',
    title: 'A table reservation deposit is taken (T-628)',
    narrative:
      'v2-only, POS Z. A customer pays ₱1,000.00 in cash to hold a table. The money is in the drawer on the day it is taken, so the till\'s Z posts it that day beside the sales day: ' +
      'Dr the money place (cash 1110; a wallet is 1140 with its money account as party) / Cr 2170 Customer deposits payable. It is the customer\'s money, not income: a liability until it is applied to the bill, refunded or kept.',
    input: { businessDate: '2026-01-14', reservation: 'Santos, 8 pax', method: 'cash', amount: '1000.00' },
    expect: [
      D('1110', '1000.00', null, { lineMemo: 'cashier drawer' }),
      C('2170', '1000.00', null, { lineMemo: 'customer deposits payable' }),
    ],
    entryDate: '2026-01-14',
    trap:
      'Never book a deposit as sales or as other income when it is taken: nothing is earned until the table is billed (it is applied) or a manager keeps it. And never leave it out of the day it is taken: the drawer holds the cash that day.',
  },
  {
    id: 'deposit.refunded',
    sourceType: 'pos_deposit',
    title: 'A deposit goes back to the customer, refunded or voided (T-628)',
    narrative:
      'v2-only, POS Z. A cancelled reservation\'s ₱1,000.00 is refunded in cash by the manager (their PIN, online, with a reason). The Z of the day it is given posts the reverse of the take: ' +
      'Dr 2170 / Cr the money place it goes back by. A VOID of a mistaken deposit posts the same two lines (it is refused once the deposit was applied to a bill).',
    input: { businessDate: '2026-01-15', reservation: 'Santos, 8 pax', method: 'cash', amount: '1000.00', reason: 'Cancelled 3 days ahead' },
    expect: [
      D('2170', '1000.00', null, { lineMemo: 'customer deposits payable' }),
      C('1110', '1000.00', null, { lineMemo: 'cashier drawer' }),
    ],
    entryDate: '2026-01-15',
    trap: 'Never reverse the original entry: the day the deposit was taken is closed and stays as it was. The refund is its own movement of the day it happens.',
  },
  {
    id: 'deposit.kept',
    sourceType: 'pos_deposit',
    title: 'The manager keeps a no-show\'s deposit (T-628)',
    narrative:
      'v2-only, POS Z. A party did not come, and the manager (PIN, online, with a reason) keeps the ₱1,000.00. No cash moves; the liability becomes income at the Z of that day: ' +
      'Dr 2170 / Cr 4500 other income.',
    input: { businessDate: '2026-01-15', reservation: 'Reyes, 6 pax', amount: '1000.00', reason: 'No-show, no call' },
    expect: [
      D('2170', '1000.00', null, { lineMemo: 'customer deposits payable' }),
      C('4500', '1000.00', null, { lineMemo: 'kept deposit' }),
    ],
    entryDate: '2026-01-15',
    trap: 'A kept deposit is income only because a manager decided it, each time, with a reason. A cancelled or no-show reservation with money held cannot be closed until it is refunded or kept.',
  },
  {
    id: 'sale.pos-deposit-applied',
    sourceType: 'sale',
    title: 'A bill paid partly from a held deposit (T-628)',
    narrative:
      'v2-only, POS-derived days. A ₱1,000.00 à la carte bill is paid ₱500.00 from the reservation\'s deposit and ₱500.00 in cash. The deposit was already booked (Dr cash / Cr 2170) on the day it was taken, ' +
      'so on the sales day it is a TENDER of the sale: the cash line shows only what was handed over today, and the deposit clears 2170.',
    input: { businessDate: '2026-01-16', gross: '1000.00', cashTendered: '500.00', depositApplied: '500.00' },
    expect: [
      D('1110', '500.00', null, { lineMemo: 'cash tender' }),
      D('2170', '500.00', null, { lineMemo: 'reservation deposits applied (POS)' }),
      C('4150', '1000.00', null, { lineMemo: 'à la carte (incl. take-out)' }),
    ],
    entryDate: '2026-01-16',
    trap: 'Never count the deposit as cash collected on the day of the bill: it was already counted on the day it was taken, and counting it again makes the drawer look ₱500.00 richer than it is.',
  },

  {
    id: 'sale.loyalty-redeem',
    sourceType: 'sale',
    title: 'A bill paid partly with a loyalty reward code (T-734)',
    narrative:
      'v2-only, POS Z. A ₱1,000.00 à la carte bill; the diner-linked member applies a ₱50.00 reward code, ₱950.00 is paid in cash. The reward is a contra-revenue debit to 4910, not 4900, 4950 or 6650. ' +
      'Earning points posts nothing.',
    input: { businessDate: '2026-01-17', gross: '1000.00', cashTendered: '950.00', loyaltyDiscount: '50.00' },
    expect: [
      D('1110', '950.00', null, { lineMemo: 'cash tender' }),
      D('4910', '50.00', null, { lineMemo: 'loyalty rewards (POS)' }),
      C('4150', '1000.00', null, { lineMemo: 'à la carte (incl. take-out)' }),
    ],
    entryDate: '2026-01-17',
    trap: 'The reward is not 4900, 4950 or 6650 and never touches COGS; earning posts nothing. Putting it on 4900 would leak into the franchise discount line.',
  },

  {
    id: 'sale.voucher-discount',
    sourceType: 'sale',
    title: 'A bill paid partly with a percent or peso voucher (T-801)',
    narrative:
      'v2-only, POS Z. A ₱1,000.00 à la carte bill; a 10% off voucher takes ₱100.00 and ₱900.00 is paid in cash. The voucher is a contra-revenue debit to 4920, not 4900, 4910, 4950 or 6650. ' +
      'Issuing a voucher posts nothing.',
    input: { businessDate: '2026-01-17', gross: '1000.00', cashTendered: '900.00', voucherDiscount: '100.00' },
    expect: [
      D('1110', '900.00', null, { lineMemo: 'cash tender' }),
      D('4920', '100.00', null, { lineMemo: 'vouchers redeemed (POS)' }),
      C('4150', '1000.00', null, { lineMemo: 'à la carte (incl. take-out)' }),
    ],
    entryDate: '2026-01-17',
    trap: 'The voucher is not 4900, 4910, 4950 or 6650; issuing posts nothing. Putting it on 4900 would leak into the franchise discount line.',
  },

  // =========================================================================================
  // salary_advance — 1,488 legs. leg-mapping.ts FINDING: disbursement and repayment (the
  // common cases) are PURE balance sheet, never P&L — only the rarer "charge" txType touches
  // a counter account. 1230 is a requires_party control account (party=employee).
  // =========================================================================================
  {
    id: 'salary_advance.disbursement',
    sourceType: 'salary_advance',
    title: 'Salary advance — cash out, an asset grows',
    narrative: 'A staff member draws a ₱3,000 salary advance in cash. An advance is CASH-first — ' +
      'an asset — the mirror image of a reimbursement (expense-first, a liability).',
    frequency: 1488,
    input: { staffId: 'STAFF-0201', amount: '3000.00', txType: 'disbursement' },
    expect: [
      D('1230', '3000.00', { type: 'employee', id: 'employee:STAFF-0201' }, { lineMemo: 'salary advance disbursed' }),
      C('1110', '3000.00', null, { lineMemo: 'cash out' }),
    ],
    entryDate: '2026-01-20',
  },
  {
    id: 'salary_advance.repayment',
    sourceType: 'salary_advance',
    title: 'Salary advance repayment — a payroll deduction settles it',
    narrative: 'A ₱500 payroll deduction repays part of the same advance. Cash never actually ' +
      'moves for a payroll-deducted repayment in practice, but the GL effect is identical to a ' +
      'cash repayment — the advance shrinks.',
    frequency: 1488,
    input: { staffId: 'STAFF-0201', amount: '500.00', txType: 'repayment' },
    expect: [
      D('1110', '500.00', null, { lineMemo: 'advance repaid' }),
      C('1230', '500.00', { type: 'employee', id: 'employee:STAFF-0201' }, { lineMemo: 'salary advance reduced' }),
    ],
    entryDate: '2026-02-05',
    trap: 'Most salary_advance legs (disbursement, repayment) NEVER touch P&L — only the rare ' +
      '"charge" txType does, and even then the counter-account is caller-supplied. Do not ' +
      "assume this sourceType is nominal by default; T-113's Class-A list said so and was wrong.",
  },

  {
    id: 'salary_advance.charge',
    sourceType: 'salary_advance_charge',
    title: 'Staff charge from the old system - the person owes it, income recovered',
    narrative: 'A ₱120 wastage charge v1 made against a staff member. No money moves and no deduction agreement is made. Written by the v1 replay only (T-777 S7).',
    frequency: 8,
    input: { staffId: 'STAFF-0201', amount: '120.00', txType: 'charge' },
    expect: [
      D('1230', '120.00', { type: 'employee', id: 'employee:STAFF-0201' }, { lineMemo: 'staff charge' }),
      C('7310', '120.00', null, { lineMemo: 'staff charge recovered' }),
    ],
    entryDate: '2026-01-20',
  },

  {
    id: 'salary_advance.from-float',
    sourceType: 'salary_advance',
    title: 'Advance paid out of a cash request float - the person owes it, the float falls',
    narrative: 'A person holding a float pays a colleague a ₱100 advance out of it. The 1120 leg names the cash request. Written by the v1 replay only (T-777 S6).',
    frequency: 6,
    input: { staffId: 'STAFF-0201', amount: '100.00', txType: 'salary_advance', cashRequestId: 'CR-0001' },
    expect: [
      D('1230', '100.00', { type: 'employee', id: 'employee:STAFF-0201' }, { lineMemo: 'advance paid' }),
      C('1120', '100.00', { type: 'cash_request', id: 'cash_request:CR-0001' }, { lineMemo: 'from the float' }),
    ],
    entryDate: '2026-01-20',
  },

  // T-710 F1. `storeRef` here means two distinct stores, as in reimbursement.payout-cross-store: 'branch1' is the LENDING store (Lipa)
  // and 'commissary' is the COLLECTING store (Malvar), whose office safe takes the cash.
  {
    id: 'salary_advance.repayment-cross-store',
    sourceType: 'salary_advance',
    title: "Salary advance repaid at another store - the collecting store owes the lending store",
    narrative: "A person who borrowed ₱1,000 at Lipa pays ₱600 back in cash at MALVAR's office (or Malvar's payroll takes it from pay). The cash lands in " +
      "Malvar's safe, but the debt it clears is Lipa's, so the credit to 1230 sits at LIPA. Malvar is now holding Lipa's money: Lipa is owed by Malvar (1250 at Lipa) " +
      "and Malvar owes Lipa (2150 at Malvar), in the same single entry. Each store's own lines net to zero and neither store's 1230 ever goes negative. " +
      "With advances at several stores the OLDEST advance is cleared first (the lender is the oldest advance's store).",
    input: { staffId: 'STAFF-0201', amount: '600.00', txType: 'repayment', owingStoreCode: 'STORE-BRANCH1', receivingStoreCode: 'STORE-COMMISSARY' },
    expect: [
      D('1130', '600.00', null, { storeRef: 'commissary', lineMemo: 'cash received into the safe' }),
      C('2150', '600.00', { type: 'store', id: 'STORE-BRANCH1' }, { storeRef: 'commissary', lineMemo: 'due to branch' }),
      D('1250', '600.00', { type: 'store', id: 'STORE-COMMISSARY' }, { storeRef: 'branch1', lineMemo: 'due from commissary' }),
      C('1230', '600.00', { type: 'employee', id: 'employee:STAFF-0201' }, { storeRef: 'branch1', lineMemo: 'salary advance reduced' }),
    ],
    entryDate: '2026-02-12',
    trap: "recovering at the collecting store's own 1230 (the pre-T-710 posting) leaves the lender still showing the receivable and the collector showing a CREDIT balance on an " +
      'asset account, while the company total is right (T-708 F1). The credit follows the store that LENT the money; the pair runs the same way as ar_collection.cross-store.',
  },

  // =========================================================================================
  // transfer — 926 legs. "Source OUT + target IN, both balance-sheet" — but leg-mapping's own
  // FINDING: with a fee, a THIRD leg posts to an expense account. Not party-requiring; these
  // are ordinary asset-to-asset cash movements, not inter-store (that is commissary_dispatch).
  // =========================================================================================
  {
    id: 'transfer.cash.simple',
    sourceType: 'transfer',
    title: 'Cash transfer — cashier drawer to the office',
    narrative: 'A routine ₱15,000 move from the cashier drawer to the office safe. Pure ' +
      'balance-sheet, source OUT, target IN.',
    frequency: 926,
    input: { fromAccountId: 'cash__cashier', toAccountId: 'cash__office', amount: '15000.00' },
    expect: [
      D('1130', '15000.00', null, { lineMemo: 'received from cashier' }),
      C('1110', '15000.00', null, { lineMemo: 'transferred to office' }),
    ],
    entryDate: '2026-01-21',
  },
  {
    id: 'transfer.cash.with-fee',
    sourceType: 'transfer',
    title: 'Transfer with a bank fee — NOT always pure balance sheet',
    narrative: 'A ₱10,000 online-to-office transfer costs a ₱50 bank fee, so only ₱9,950 lands. ' +
      'leg-mapping.ts flags this directly: a fee-bearing transfer posts a THIRD leg to a ' +
      'caller-chosen (typically expense) account — "transfer never touches P&L" is not quite ' +
      'right.',
    frequency: 926,
    input: { fromAccountId: 'online__gcash-main', toAccountId: 'cash__office', amount: '10000.00', feeAccountId: 'expense__bank_fees', feeAmount: '50.00' },
    expect: [
      D('1130', '9950.00', null, { lineMemo: 'received net of fee' }),
      D('6870', '50.00', null, { lineMemo: 'bank charges' }),
      C('1140', '10000.00', { type: 'money_account', id: 'money_account:gcash-main' }, { lineMemo: 'transferred from online' }),
    ],
    entryDate: '2026-01-22',
    trap: 'Do not assume every transfer is P&L-free. When `feeAccountId` is set, a real expense ' +
      'leg exists and must be included — omitting it would silently understate the fee expense ' +
      'while still balancing (the entry balances either way; only the ACCOUNT is wrong).',
  },

  // T-369 S9 (DEF-557). `storeRef` here means two distinct stores, as in reimbursement.payout-cross-store: 'branch1' is the
  // DEBTOR (Lipa, repaying) and 'commissary' is the CREDITOR (Malvar, being repaid) - not a commissary relationship.
  {
    id: 'transfer.settle-between-stores',
    sourceType: 'transfer',
    title: 'Settle between stores — paying back what one store owes another clears both balances',
    narrative: "Lipa repays the ₱650 it owes Malvar, from Lipa's office safe to Malvar's. The cash legs are a normal transfer; " +
      "the clearing pair then takes the debt off BOTH stores' books in the same single entry: Lipa's 2150 goes down " +
      "and Malvar's 1250 goes down. Each store nets to zero and neither balance grows.",
    input: { fromStoreCode: 'STORE-BRANCH1', toStoreCode: 'STORE-COMMISSARY', amountOut: '650.00', amountIn: '650.00' },
    expect: [
      D('1130', '650.00', null, { storeRef: 'commissary', lineMemo: 'received into the creditor safe' }),
      C('1250', '650.00', { type: 'store', id: 'STORE-BRANCH1' }, { storeRef: 'commissary', lineMemo: 'due from branch repaid' }),
      D('2150', '650.00', { type: 'store', id: 'STORE-COMMISSARY' }, { storeRef: 'branch1', lineMemo: 'due to commissary repaid' }),
      C('1130', '650.00', null, { storeRef: 'branch1', lineMemo: 'paid from the debtor safe' }),
    ],
    entryDate: '2026-01-22',
    trap: 'an ordinary transfer back posts DR 1250 at the PAYER and CR 2150 at the payee, which grosses both debts up ' +
      'instead of clearing them (DEF-557). Only a settlement debits 2150 at the payer and credits 1250 at the payee.',
  },

  // =========================================================================================
  // depreciation — 362 legs. Always both legs, no conditionality (leg-mapping.ts: "always
  // both"). One of ADR-005's five capabilities that "cannot wait past January."
  // =========================================================================================
  {
    id: 'depreciation.monthly',
    sourceType: 'depreciation',
    title: 'Monthly depreciation — a real expense, always posted in the period earned',
    narrative: 'A ₱4,200 monthly depreciation charge on kitchen equipment. Bible DEF-044: v1\'s ' +
      'depreciation scheduler stopped running for two straight months, confirmed by Ian — this ' +
      'fixture pins what SHOULD run every month without fail.',
    frequency: 362,
    input: { assetId: 'ASSET-0091', monthlyDepreciation: '4200.00' },
    expect: [
      D('6700', '4200.00', null, { lineMemo: 'monthly depreciation' }),
      C('1590', '4200.00', null, { lineMemo: 'accumulated depreciation' }),
    ],
    entryDate: '2026-01-31',
  },

  // =========================================================================================
  // loan_payment (221) / loan_disbursement (4, "Include; cheap"). leg-mapping FINDING:
  // disbursement is ALWAYS pure balance sheet (no interest leg, ever); payment is nominal
  // ONLY when interestAmount > 0. 2400 requires party (the lender).
  // =========================================================================================
  {
    id: 'loan_payment.principal-only',
    sourceType: 'loan_payment',
    title: 'Loan payment, principal only — zero P&L lines',
    narrative: 'A ₱5,000 principal-only repayment on a term loan. No interest this instalment, ' +
      'so no P&L leg at all — pure balance sheet, exactly like leg-mapping.ts records.',
    frequency: 221,
    input: { loanId: 'LOAN-0007', lenderId: 'metrobank-term-loan', principalAmount: '5000.00', interestAmount: '0.00' },
    expect: [
      D('2400', '5000.00', { type: 'supplier', id: 'supplier:metrobank-term-loan' }, { lineMemo: 'principal repayment' }),
      C('1110', '5000.00', null, { lineMemo: 'cash out' }),
    ],
    entryDate: '2026-02-01',
    trap: '2400\'s documented party_type is "supplier" even though the counterparty is a ' +
      'LENDER, not a supplier of goods (T-118 Contract §2: "Loans payable → supplier (the ' +
      'lender)"). This is a deliberate, if unusual, reuse of the closed party_type enum rather ' +
      'than adding a sixth type for one account — do not invent a "lender" party_type.',
  },
  {
    id: 'loan_payment.with-interest',
    sourceType: 'loan_payment',
    title: 'Loan payment with interest — the conditional P&L leg appears',
    narrative: 'A ₱4,800 instalment: ₱4,500 principal, ₱300 interest. The interest leg only ' +
      'exists this time because interestAmount > 0 — T-113\'s "Class A — nominal" table implied ' +
      'this sourceType is always nominal; leg-mapping.ts found that is only conditionally true.',
    frequency: 221,
    input: { loanId: 'LOAN-0007', lenderId: 'metrobank-term-loan', principalAmount: '4500.00', interestAmount: '300.00' },
    expect: [
      D('2400', '4500.00', { type: 'supplier', id: 'supplier:metrobank-term-loan' }, { lineMemo: 'principal repayment' }),
      D('7200', '300.00', null, { lineMemo: 'interest expense' }),
      C('1110', '4800.00', null, { lineMemo: 'cash out' }),
    ],
    entryDate: '2026-03-01',
  },
  {
    id: 'loan_disbursement.simple',
    sourceType: 'loan_disbursement',
    title: 'Loan disbursement — cash in, a liability grows, never P&L',
    narrative: 'A ₱50,000 term loan is drawn down. Always balance-sheet-only — no interest leg ' +
      'ever exists on a disbursement (leg-mapping.ts FINDING: this is unconditional, unlike the ' +
      'repayment side).',
    frequency: 4,
    input: { loanId: 'LOAN-0008', lenderId: 'metrobank-term-loan', amount: '50000.00' },
    expect: [
      D('1110', '50000.00', null, { lineMemo: 'loan proceeds' }),
      C('2400', '50000.00', { type: 'supplier', id: 'supplier:metrobank-term-loan' }, { lineMemo: 'loan drawn' }),
    ],
    entryDate: '2026-01-10',
  },

  // =========================================================================================
  // ar_collection — 176 legs. THE marquee example (Contract §4): v1 recognised the platform
  // fee TWICE and it cost ₱198,148.29 across two stores, 37 duplicate expense documents
  // voided (discovery 06 §3.2). Three legs, always distinct: gross receivable cleared, cash
  // actually received, fee expensed — never any other combination.
  // =========================================================================================
  {
    id: 'ar_collection.with-platform-fee',
    sourceType: 'ar_collection',
    title: 'AR collection with a platform fee — the double-count this prevents',
    narrative: 'A ₱5,000 receivable from a Grab settlement collects with a ₱250 platform fee ' +
      'deducted at source; only ₱4,750 actually lands in the bank. Three legs, once, correctly: ' +
      'this is the exact shape that stops the fee being expensed a second time elsewhere.',
    frequency: 176,
    input: { customerId: 'CUST-CH-GRAB', grossApplied: '5000.00', actualReceived: '4750.00', platformFee: '250.00' },
    expect: [
      D('1110', '4750.00', null, { lineMemo: 'cash actually received', channelId: 'grab' }, ),
      D('6400', '250.00', null, { lineMemo: 'platform fee', channelId: 'grab' }),
      C('1210', '5000.00', { type: 'customer', id: 'customer:CUST-CH-GRAB' }, { lineMemo: 'gross receivable cleared', channelId: 'grab' }),
    ],
    entryDate: '2026-02-10',
    trap: 'This platform fee is booked HERE, ONCE, as part of the collection. It must NEVER ' +
      'also be booked as a separate expense document for the same settlement — that double ' +
      'posting is the confirmed v1 defect (discovery 06 §3.2) that cost ₱198,148.29 across two ' +
      'stores. A module that both posts this collection AND lets someone manually expense ' +
      '"platform fee" for the same settlement has reintroduced the bug.',
  },
  {
    id: 'ar_collection.no-fee',
    sourceType: 'ar_collection',
    title: 'AR collection, no fee — the conditional leg genuinely absent',
    narrative: 'A ₱2,000 receivable collects in full, no platform fee applies. Two legs only — ' +
      "6400 does not appear at all; T-113 treated this account as unconditional, and it is not.",
    frequency: 176,
    input: { customerId: 'CUST-ACME', grossApplied: '2000.00', actualReceived: '2000.00', platformFee: '0.00' },
    expect: [
      D('1110', '2000.00', null, { lineMemo: 'cash actually received' }),
      C('1210', '2000.00', { type: 'customer', id: 'customer:CUST-ACME' }, { lineMemo: 'gross receivable cleared' }),
    ],
    entryDate: '2026-02-11',
  },

  // T-369 S8b (DEF-556). `storeRef` here means two distinct stores, as in reimbursement.payout-cross-store:
  // 'branch1' is the OWING store (Lipa, whose receivable it is) and 'commissary' is the RECEIVING store (Malvar).
  {
    id: 'ar_collection.cross-store',
    sourceType: 'ar_collection',
    title: "AR collection paid into another store's safe — the receiving store owes the owing store",
    narrative: "A ₱2,000 receivable at Lipa is paid into MALVAR's office safe. The cash debit sits at the safe's store, " +
      "so Malvar's safe is the one that rises; Malvar is now holding Lipa's money, so Malvar owes Lipa and Lipa is " +
      'owed by Malvar, in the same single entry. The pair runs the opposite way to reimbursement.payout-cross-store.',
    input: { customerId: 'CUST-ACME', grossApplied: '2000.00', actualReceived: '2000.00', platformFee: '0.00', owingStoreCode: 'STORE-BRANCH1', receivingStoreCode: 'STORE-COMMISSARY' },
    expect: [
      D('1130', '2000.00', null, { storeRef: 'commissary', lineMemo: 'cash received into the safe' }),
      C('2150', '2000.00', { type: 'store', id: 'STORE-BRANCH1' }, { storeRef: 'commissary', lineMemo: 'due to branch' }),
      D('1250', '2000.00', { type: 'store', id: 'STORE-COMMISSARY' }, { storeRef: 'branch1', lineMemo: 'due from commissary' }),
      C('1210', '2000.00', { type: 'customer', id: 'customer:CUST-ACME' }, { storeRef: 'branch1', lineMemo: 'gross receivable cleared' }),
    ],
    entryDate: '2026-02-11',
    trap: 'money landing at another store makes THAT store the debtor: the debit at the owing store balances perfectly ' +
      "and is wrong, because `balanceOf` reads a safe at the safe's own store, so the receiving safe never rises and the " +
      "owing store's cash goes up with money it does not hold (DEF-556). The pair runs opposite to " +
      'reimbursement.payout-cross-store. `loan_payment` has the payout direction and `loan_disbursement` this one.',
  },

  // =========================================================================================
  // ap_payment — 93 legs. "Source cash/online OUT + ap__ OUT (allocated) + optional
  // supplier_advance__ IN (overpayment)." bible §16.10's own rule: overpayment goes to a
  // NAMED home account, never to nowhere.
  // =========================================================================================
  {
    id: 'ap_payment.simple',
    sourceType: 'ap_payment',
    title: 'AP payment — clears exactly what is owed',
    narrative: 'A ₱12,000 payment to a supplier, applied exactly against the outstanding AP ' +
      'balance. No overpayment, no residual.',
    frequency: 93,
    input: { supplierId: 'SUP-0450', amountApplied: '12000.00', amountPaid: '12000.00' },
    expect: [
      D('2110', '12000.00', { type: 'supplier', id: 'supplier:SUP-0450' }, { lineMemo: 'AP cleared' }),
      C('1110', '12000.00', null, { lineMemo: 'cash out' }),
    ],
    entryDate: '2026-02-15',
  },
  {
    id: 'ap_payment.overpayment',
    sourceType: 'ap_payment',
    title: 'AP payment with an overpayment — never floats to nowhere',
    narrative: 'An ₱8,000 AP balance is paid with ₱8,500, ₱500 more than owed. The extra becomes ' +
      'a NAMED supplier advance asset, not an unallocated credit sitting unexplained.',
    frequency: 93,
    input: { supplierId: 'SUP-0450', amountApplied: '8000.00', amountPaid: '8500.00' },
    expect: [
      D('2110', '8000.00', { type: 'supplier', id: 'supplier:SUP-0450' }, { lineMemo: 'AP cleared' }),
      D('1240', '500.00', { type: 'supplier', id: 'supplier:SUP-0450' }, { lineMemo: 'overpayment held as advance' }),
      C('1110', '8500.00', null, { lineMemo: 'cash out' }),
    ],
    entryDate: '2026-02-16',
    trap: 'Payments must name the open items they settle. Overpayment goes to 1240 (Advances to ' +
      'suppliers) — a real, party-carrying asset — NEVER to an unallocated cash-in-limbo state. ' +
      'The same supplier both owes and is owed simultaneously here, and that is correct, not a ' +
      'contradiction: 2110 and 1240 are different accounts for a reason.',
  },

  {
    id: 'ap_payment.from_float',
    sourceType: 'ap_payment',
    title: 'AP payment from a cash-request float — the 1120 leg names the request',
    narrative: 'A ₱600 supplier payment drawn from a released ₱1,000 cash-request float, through the ' +
      "store's staff cash account. The 1120 credit carries the request as its party, so the float " +
      'falls to ₱400 and the ledger still says whose money it was.',
    frequency: 1,
    input: { supplierId: 'SUP-0450', amountApplied: '600.00', amountPaid: '600.00', cashRequestId: 'CR-0201' },
    expect: [
      D('2110', '600.00', { type: 'supplier', id: 'supplier:SUP-0450' }, { lineMemo: 'AP cleared' }),
      C('1120', '600.00', { type: 'cash_request', id: 'cash_request:CR-0201' }, { lineMemo: 'float drawn' }),
    ],
    entryDate: '2026-02-17',
    trap: '1120 is party-requiring (docs/POSTING-PATTERNS.md:697-705, the cash-request release pattern this ' +
      'mirrors): a supplier payment from a staff cash account with no request has no party and the ledger ' +
      'refuses it. Only the cash that leaves draws the float; a payment fully covered by supplier credit ' +
      'draws nothing and has no 1120 leg.',
  },

  // =========================================================================================
  // supplier_return — v2-only, bible row 166. "The goods go back, and we hold a credit." Which
  // credit leg fires is DERIVED from whether the receipt carries a linked supplier invoice.
  // =========================================================================================
  {
    id: 'supplier.return-grni',
    sourceType: 'supplier_return',
    title: 'Supplier return, uninvoiced — no credit arises',
    narrative: 'Returning 10 kg of a 30 kg receipt that has not been invoiced yet. The supplier ' +
      'will simply bill for less; there is nothing to credit.',
    frequency: 1,
    input: { supplierId: 'SUP-0450', quantity: '10.000', unitCost: '100.0000' },
    expect: [
      D('2120', '1000.00', null, { lineMemo: 'supplier return, uninvoiced' }),
      C('1310', '1000.00', null, { lineMemo: 'inventory relieved' }),
    ],
    entryDate: '2026-03-01',
  },
  {
    id: 'supplier.return-credit',
    sourceType: 'supplier_return',
    title: 'Supplier return, invoiced — a real, spendable credit',
    narrative: 'Returning 10 kg of a receipt that HAS been invoiced. 1240 already exists as a ' +
      'party-carrying asset — the same account an AP overpayment lands in.',
    frequency: 1,
    input: { supplierId: 'SUP-0450', quantity: '10.000', unitCost: '100.0000' },
    expect: [
      D('1240', '1000.00', { type: 'supplier', id: 'supplier:SUP-0450' }, { lineMemo: 'return credit held' }),
      C('1310', '1000.00', null, { lineMemo: 'inventory relieved' }),
    ],
    entryDate: '2026-03-02',
    trap: 'Never a supplier_credits table and never a credit_balance column — the balance is a ' +
      'query over 1240\'s own party-filtered lines (DEF-075\'s pattern, refused the ninth time). ' +
      'Not a negative balance netted into 2110 either: that would hide the credit inside "what we owe."',
  },
  {
    id: 'supplier.credit-applied',
    sourceType: 'ap_payment',
    title: 'The return credit spent — inside an AP payment, not a new document type',
    narrative: 'A ₱1,000 invoice paid ENTIRELY from an existing ₱1,000 return credit. No cash ' +
      'moves; the money-account leg is a zero-amount line and is omitted.',
    frequency: 1,
    input: { supplierId: 'SUP-0450', amountApplied: '1000.00', creditApplied: '1000.00' },
    expect: [
      D('2110', '1000.00', { type: 'supplier', id: 'supplier:SUP-0450' }, { lineMemo: 'AP cleared' }),
      C('1240', '1000.00', { type: 'supplier', id: 'supplier:SUP-0450' }, { lineMemo: 'return credit applied' }),
    ],
    entryDate: '2026-03-03',
    trap: 'moneyAccountId is still named on the payment record (ADR-010: always a real account, ' +
      'never a label) even though no draw happens against it. A refund posts the mirror image — ' +
      'Dr the money account, Cr 1240 — and is also not a new document type.',
  },

  // =========================================================================================
  // customer_return — T-179, bible row 166. T-170's shape pointing the other way — but a
  // customer return reverses THREE things (revenue, cost, stock) where a supplier return
  // reverses two, because we recognised revenue on the way out and did not on the way in.
  // =========================================================================================
  {
    id: 'customer.return-ar',
    sourceType: 'customer_return',
    title: 'Customer return, still owed — reduces the receivable directly',
    narrative: 'A ₱5,000 wholesale line, costing ₱900, returned in full. The customer had not ' +
      'paid yet, so the reversal reduces 1210 directly rather than creating a credit.',
    frequency: 1,
    input: { customerId: 'CUST-WS-01', quantity: '10.000', rate: '500.00', unitCost: '90.0000' },
    expect: [
      D('4950', '5000.00', null, { lineMemo: 'return — revenue reversed' }),
      C('1210', '5000.00', { type: 'customer', id: 'customer:CUST-WS-01' }, { lineMemo: 'return — receivable reduced' }),
      D('1310', '900.00', null, { lineMemo: 'return — inventory reopened' }),
      C('5100', '900.00', null, { lineMemo: 'return — cost reversed' }),
    ],
    entryDate: '2026-03-04',
    trap: 'Never a debit to 4300 directly (invariant 3) — a return is a fact worth seeing on ' +
      'its own line, and netting it into revenue hides the return rate, a number a wholesale ' +
      'operation manages. The cost leg is what the SALE\'s own consumption actually relieved, ' +
      'read from stock_layer_consumptions — never recomputed from today\'s layers (T-179 §5).',
  },
  {
    id: 'customer.return-credit',
    sourceType: 'customer_return',
    title: 'Customer return, already paid — a real, spendable credit',
    narrative: 'A ₱500 line, costing ₱90, returned by a customer who has already paid in full. ' +
      '2140 is party-required, same account an AR overpayment already lands in.',
    frequency: 1,
    input: { customerId: 'CUST-WS-02', quantity: '1.000', rate: '500.00', unitCost: '90.0000' },
    expect: [
      D('4950', '500.00', null, { lineMemo: 'return — revenue reversed' }),
      C('2140', '500.00', { type: 'customer', id: 'customer:CUST-WS-02' }, { lineMemo: 'return credit held' }),
      D('1310', '90.00', null, { lineMemo: 'return — inventory reopened' }),
      C('5100', '90.00', null, { lineMemo: 'return — cost reversed' }),
    ],
    entryDate: '2026-03-05',
    trap: 'Never a customer_credits table and never a credit_balance column — the balance is a ' +
      'query over 2140\'s own party-filtered lines (DEF-075\'s pattern). A return exceeding what ' +
      'is still owed splits across 1210 AND 2140 in this SAME entry (invariant 9) — settlement ' +
      'is then \'mixed\', a value the task spec\'s own contract did not list (reported, same ' +
      'correction T-170\'s credit_basis needed for the identical reason).',
  },
  {
    id: 'customer.credit-applied',
    sourceType: 'ar_collection',
    title: 'The return credit spent — inside an AR collection, not a new document type',
    narrative: 'A ₱600 trade order paid ENTIRELY from an existing ₱600 return credit. No cash ' +
      'moves; the money-account leg is a zero-amount line and is omitted.',
    frequency: 1,
    input: { customerId: 'CUST-WS-02', amountApplied: '600.00', creditApplied: '600.00' },
    expect: [
      D('2140', '600.00', { type: 'customer', id: 'customer:CUST-WS-02' }, { lineMemo: 'store credit applied' }),
      C('1210', '600.00', { type: 'customer', id: 'customer:CUST-WS-02' }, { lineMemo: 'collection — receivable cleared' }),
    ],
    entryDate: '2026-03-06',
    trap: 'moneyAccountId is still named on the collection record even though no draw happens ' +
      'against it — same attribution-only shape T-170\'s ap_payments accepts for a fully ' +
      'credit-funded payment. Built by extending recordCollection with creditApplied, never a ' +
      'bare journal entry — bypassing the real AR subledger (ar_collections/allocations) would ' +
      'drift openItems from the raw ledger, the exact 13.3% class of bug repo/ar.ts exists to ' +
      'prevent.',
  },
  {
    id: 'customer.return-internal',
    sourceType: 'customer_return',
    title: 'Internal return — a branch sending goods back to its own commissary, T-173 backwards',
    narrative: 'A branch returns ₱400 of prepped goods to the commissary that shipped them. No ' +
      'revenue, no contra-revenue, no 2140, no refund — a branch has no credit relationship with ' +
      'its own commissary (ADR-008 §8, the same derived-treatment fact that decides a dispatch).',
    frequency: 1,
    input: { branchCode: 'MLV', commissaryCode: 'LIP', quantity: '4.000', unitCost: '100.0000' },
    expect: [
      D('2150', '400.00', { type: 'store', id: 'store:LIP' }, { lineMemo: 'return LIP -> MLV' }),
      C('1310', '400.00', null, { lineMemo: 'return LIP -> MLV' }),
      D('1310', '400.00', null, { lineMemo: 'return LIP -> MLV' }),
      C('1250', '400.00', { type: 'store', id: 'store:MLV' }, { lineMemo: 'return LIP -> MLV' }),
    ],
    entryDate: '2026-03-07',
    trap: 'Asserted by absence in the real test — the tempting implementation treats every ' +
      'return the same way and adds a 4950/2140/refund leg here too. ⛔ There is no margin to ' +
      'carry on a straight return (unlike T-133\'s dispatch), so the value moves at exactly what ' +
      'the branch\'s own layer was valued at — never a fresh cost, never the day\'s price list.',
  },

  // =========================================================================================
  // cash_request_release (82) / cash_request_return (52) — the pair, together. leg-mapping:
  // "Source OUT + cash__staff IN" / "cash__staff OUT + return-target IN".
  //
  // ⭐ 1120 IS party-requiring in v2 and is NOT in v1 (T-144, bible row 159). One store has ONE
  // staff-float account and TWO PEOPLE CAN HOLD FLOATS AT ONCE — without a party that is a single
  // indistinguishable balance, and "who still owes a liquidation?" would need a second register,
  // which is how v1's loans ended up with three. The legs are otherwise v1's exactly.
  // =========================================================================================
  {
    id: 'cash_request.release',
    sourceType: 'cash_request_release',
    title: 'Cash request release — a float handed to a staff custodian',
    narrative: 'A ₱2,000 cash float is released from the cashier drawer to a staff member for a ' +
      'market run. Pure balance sheet; the operational REQUEST itself (bible §16.10) has no GL ' +
      'effect at all — only the release does.',
    frequency: 82,
    input: { staffId: 'STAFF-0201', amount: '2000.00' },
    expect: [
      D('1120', '2000.00', { type: 'cash_request', id: 'cash_request:CR-0201' }, { lineMemo: 'cash float released' }),
      C('1110', '2000.00', null, { lineMemo: 'cashier drawer out' }),
    ],
    entryDate: '2026-01-25',
  },
  {
    id: 'cash_request.return',
    sourceType: 'cash_request_return',
    title: 'Cash request return — the unused float comes back',
    narrative: 'Of the ₱2,000 float, ₱350 is unspent and returned to the cashier drawer.',
    frequency: 52,
    input: { staffId: 'STAFF-0201', amount: '350.00' },
    expect: [
      D('1110', '350.00', null, { lineMemo: 'unused float returned' }),
      C('1120', '350.00', { type: 'cash_request', id: 'cash_request:CR-0201' }, { lineMemo: 'cash float reduced' }),
    ],
    entryDate: '2026-01-25',
  },

  // =========================================================================================
  // commissary_dispatch — 70 legs. The inter-store elimination case. No v1 leg-mapping entry
  // exists (v1's `commissary_receive` sourceType is DEAD at the financial layer and
  // name-collides with an inventory-ledger type of the same string — COA-ALIGNMENT §2
  // "Retire" table) — this is a genuine v2 design, built from the reciprocal-account pattern
  // COA-ALIGNMENT §2 already specifies for due-from/due-to. Bible §12 row 27's fix ("one real
  // ACID transaction; both stores are rows in one database") makes this ONE journal entry
  // spanning two stores, not v1's "fake distributed transaction" (two best-effort writes).
  // Phase 3 owns VALUATION (weighted average, real stock movement); this fixture owns the
  // SHAPE only, per the task spec's own framing.
  // =========================================================================================
  {
    id: 'commissary_dispatch.transfer',
    sourceType: 'commissary_dispatch',
    title: 'Commissary dispatch and branch receipt — one entry, two stores, must eliminate',
    narrative: 'A 100 kg meat slab bought at ₱300/kg and processed at ₱10/kg ships from the ' +
      'Malvar commissary to the Lipa branch at its ₱310/kg transfer price. ONE real transaction ' +
      "(not two best-effort writes): the commissary's COST leaves its P&L and it books a " +
      "receivable from the branch; the branch expenses what it received and books a payable.",
    frequency: 70,
    input: { commissaryStoreCode: 'STORE-COMMISSARY', branchStoreCode: 'STORE-BRANCH1', amount: '31000.00' },
    expect: [
      C('5175', '31000.00', null, { storeRef: 'commissary', lineMemo: 'cost transferred out' }),
      D('1250', '31000.00', { type: 'store', id: 'STORE-BRANCH1' }, { storeRef: 'commissary', lineMemo: 'due from branch' }),
      D('5170', '31000.00', null, { storeRef: 'branch1', lineMemo: 'commissary transfer received' }),
      C('2150', '31000.00', { type: 'store', id: 'STORE-COMMISSARY' }, { storeRef: 'branch1', lineMemo: 'due to commissary' }),
    ],
    entryDate: '2026-02-20',
    trap: 'COST moves, NOT inventory — this system is PERIODIC (every expense category maps to a ' +
      '5xxx COGS account; nothing anywhere debits 1310/1330/1340), so moving inventory drove the ' +
      "seller's 1330 negative and stranded the cost in the seller's P&L. 5175 is the transfer-out " +
      "half that 5170's own chart comment has demanded since T-102b. This must ELIMINATE at " +
      'entity level twice over: 1250 equals 2150, and 5170 equals 5175, across all stores — ' +
      "bible invariant 6's reciprocal check. Party_id for a party_type='store' line is the OTHER " +
      "store's `code`, not a database id — there is no party FK yet (DEF-040).",
  },

  // =========================================================================================
  // T-174 — what happens to the goods that never arrived. The two dispositions that POST.
  // =========================================================================================
  {
    id: 'commissary.discrepancy-loss',
    sourceType: 'trade_discrepancy',
    title: 'Transit shortfall written off as a loss — 1340 emptied, at cost',
    narrative:
      'The Lipa branch signed for 90 of the 100 kg Malvar dispatched. T-173 posted what arrived ' +
      'and left \u20b13,000 \u2014 ten kilos AT COST \u2014 sitting in 1340, because goods that visibly left ' +
      'one building and did not reach another are a real asset until somebody says otherwise. ' +
      'The commissary manager says they spoiled on the road.',
    input: { discrepancyId: 'DISC-0001', disposition: 'loss', quantity: '10.000', value: '3000.00' },
    expect: [
      D('5300', '3000.00', null, { storeRef: 'commissary', lineMemo: 'lost in transit to branch' }),
      C('1340', '3000.00', null, { storeRef: 'commissary', lineMemo: 'transit cleared' }),
    ],
    entryDate: '2026-02-22',
    trap: 'AT COST (\u20b1300/kg), never at the \u20b1310 transfer rate \u2014 cost is what 1340 is holding, and ' +
      'relieving it at the transfer value would empty the account by \u20b1100 more than the dispatch ' +
      'put into it. That is DEF-098 in a second place. And 5300, not 5400: a count variance is a ' +
      'CORRECTION to the books, while goods that left one building and did not reach another are ' +
      'a LOSS \u2014 different facts, different accounts (T-164 \u00a72).',
  },
  {
    id: 'commissary.discrepancy-charge',
    sourceType: 'trade_discrepancy',
    title: 'Transit shortfall charged to the driver — an ASSET, not an expense',
    narrative:
      'The same \u20b13,000 gap, decided differently: the commissary manager recovers it from the ' +
      'driver who signed for the crates. It becomes a receivable from that person, to be drawn ' +
      'down by a payroll deduction \u2014 not a cost of doing business.',
    input: { discrepancyId: 'DISC-0002', disposition: 'charge', chargePerson: 'PERSON-DRIVER', value: '3000.00' },
    expect: [
      D('1230', '3000.00', { type: 'employee', id: 'PERSON-DRIVER' }, { storeRef: 'commissary', lineMemo: 'charged to driver' }),
      C('1340', '3000.00', null, { storeRef: 'commissary', lineMemo: 'transit cleared' }),
    ],
    entryDate: '2026-02-22',
    trap: '1230 is an ASSET and requires a party \u2014 the PERSON, party_type employee. \u26d4 Nothing in ' +
      'the codebase ever CREDITS 1230 (DEF-099): the payroll deduction that draws it down is ' +
      'Phase 5 and does not exist, so this receivable currently only grows \u2014 the same shape as ' +
      "DEF-082's service-charge float. The charge is still offered rather than blocked, because " +
      'refusing it would force a recoverable shortfall to be written off as a loss instead.',
  },
  // T-372 S6b (DEF-513). `storeRef` here means two distinct stores, as in reimbursement.payout-cross-store: 'branch1' is the
  // receiving BRANCH and 'commissary' the dispatching commissary (the commissary relationship is the point here).
  {
    id: 'commissary.discrepancy-extra-dispatch',
    sourceType: 'trade_discrepancy',
    title: 'Over-receipt resolved as "Commissary sent more" — dispatch and receipt collapse into one entry, no 1340',
    narrative:
      'The branch counted 1 more than the commissary dispatched, the receipt booked only what was sent, and the extra ' +
      'is an over discrepancy. The commissary manager confirms it really did send it: one unit at the \u20b1500 transfer ' +
      'rate that cost \u20b1300 from its own layer. Both stores book it in one transaction.',
    input: { discrepancyId: 'DISC-0003', disposition: 'extra_dispatch', quantity: '1.000', rate: '500.00', layerCost: '300.00' },
    expect: [
      D('1310', '500.00', null, { storeRef: 'branch1', lineMemo: 'extra received at the transfer rate' }),
      C('2150', '500.00', { type: 'store', id: 'STORE-COMMISSARY' }, { storeRef: 'branch1', lineMemo: 'due to commissary' }),
      D('1250', '500.00', { type: 'store', id: 'STORE-BRANCH1' }, { storeRef: 'commissary', lineMemo: 'due from branch' }),
      C('1310', '300.00', null, { storeRef: 'commissary', lineMemo: 'inventory relieved at layer cost' }),
      C('5175', '200.00', null, { storeRef: 'commissary', lineMemo: 'transfer margin' }),
    ],
    entryDate: '2026-02-23',
    trap: 'there is NO 1340 leg: these goods were never put into transit on the books, so dispatch and receipt collapse ' +
      'into one event and a 1340 debit and credit would net to zero and only add noise. The commissary credit is what ' +
      '`consume()` relieved (layer cost), not the line rate \u2014 dispatch itself relieves at layer cost, so any other ' +
      "figure makes the commissary's stock ledger and 1310 disagree; the margin goes to 5175 (a debit when the rate is " +
      'below cost).',
  },
  // T-372 S3/S4 (DEF-127, R10). `storeRef` here means two distinct stores, as in commissary.discrepancy-extra-dispatch:
  // 'branch1' is the receiving BRANCH and 'commissary' the dispatching commissary. These are `postInternalFreight`'s four legs.
  {
    id: 'commissary.receipt-freight',
    sourceType: 'trade_order_receipt',
    title: 'Outbound freight on an internal order — the branch bears the haulage, the commissary recovers its own',
    narrative:
      'An internal order from the commissary to a branch carries a \u20b11,000 delivery fee and \u20b1200 of other fees: \u20b11,200 ' +
      'is what the truck cost. At RECEIPT, as its own entry beside the goods entry, the branch (which bears the haulage, ' +
      "Ian's ruling Q1 (a)) books it as its cost and owes the commissary for it, and the commissary books what the branch " +
      'owes and credits its own haulage account for the trip it already paid for. Consolidated, the two 6630 legs net to ' +
      'zero, the same elimination 5175 performs for the goods margin.',
    input: { orderId: 'ORD-0001', deliveryFee: '1000.00', otherFees: '200.00', freight: '1200.00', receivedOn: '2026-01-15' },
    expect: [
      D('6630', '1200.00', null, { storeRef: 'branch1', lineMemo: 'outbound freight borne by the branch' }),
      C('2150', '1200.00', { type: 'store', id: 'STORE-COMMISSARY' }, { storeRef: 'branch1', lineMemo: 'due to commissary for the freight' }),
      D('1250', '1200.00', { type: 'store', id: 'STORE-BRANCH1' }, { storeRef: 'commissary', lineMemo: 'due from branch for the freight' }),
      C('6630', '1200.00', null, { storeRef: 'commissary', lineMemo: 'commissary recovers its own haulage' }),
    ],
    entryDate: '2026-01-15',
    trap: 'the freight is its OWN entry, never extra legs on the goods entry: the goods entry can be absent while the ' +
      'freight is still owed (every line received short to zero still ran the truck), and folding it in would put a ' +
      '1000/200/1200 figure into the goods legs and break the 1250/2150 = goods value rule. It shares source_type ' +
      "'trade_order_receipt' and source_id with the goods entry, so a reader tells the two apart by idempotency_key " +
      "('...:receipt' against '...:receipt-freight'), never by source alone. Internal orders only: a franchise's freight " +
      "would be revenue, not a recovery (bible row 111). The commissary's 6630 can read negative when its real trucking " +
      'cost sits in wages; that is visible, accepted, and not a defect.',
  },

  // =========================================================================================
  // channel_settlement — T-150. The document that finally clears 1220, which nothing ever did.
  // =========================================================================================
  {
    id: 'channel_settlement.admin_bypass_balanced_day',
    sourceType: 'channel_settlement',
    title: 'Channel settlement — a later day booked before the earlier days by an administrator (T-698)',
    narrative:
      'An administrator books Foodpanda\u2019s 13 Oct (\u20b18,000 gross, \u20b11,600 commission, \u20b16,400 banked) while 12 Oct is still undecided. ' +
      'The day balances to exactly \u20b10.00 on its own, so the entry is the plain channel settlement.',
    input: {
      channel: 'Foodpanda',
      businessDate: '2026-10-13',
      grossAmount: '8000.00',
      commission: '1600.00',
      netDeposited: '6400.00',
    },
    expect: [
      D('1140', '6400.00', { type: 'money_account', id: 'MA-PAYOUT' }, { lineMemo: 'Foodpanda settlement' }),
      D('6400', '1600.00', null, { lineMemo: 'Commission' }),
      C('1220', '8000.00', { type: 'channel', id: 'CH-FOODPANDA' }, { lineMemo: 'Foodpanda settlement' }),
    ],
    entryDate: '2026-10-15',
    trap:
      'The bypass is allowed only when the day\u2019s settlement difference is exactly zero after its own sales correction. The settlement clears against the whole 1220 balance, ' +
      'so a day with a gap booked out of order would put that gap on the wrong day.',
  },
  {
    id: 'channel_settlement.plain',
    sourceType: 'channel_settlement',
    title: 'Channel settlement — fees to real accounts, receivable to exactly zero',
    narrative:
      'A \u20b1100,000 Foodpanda day settles: \u20b120,000 commission, \u20b1500 withheld at source, ' +
      '\u20b179,500 banked. Every fee lands in the account that names it, and the receivable clears ' +
      'to EXACTLY zero rather than near zero.',
    input: {
      channel: 'Foodpanda',
      businessDate: '2026-01-10',
      grossAmount: '100000.00',
      commission: '20000.00',
      withholdingTax: '500.00',
      netDeposited: '79500.00',
    },
    expect: [
      D('1140', '79500.00', { type: 'money_account', id: 'MA-PAYOUT' }, { lineMemo: 'Foodpanda settlement' }),
      D('6400', '20000.00', null, { lineMemo: 'Commission' }),
      D('6800', '500.00', null, { lineMemo: 'Withholding tax' }),
      C('1220', '100000.00', { type: 'channel', id: 'CH-FOODPANDA' }, { lineMemo: 'Foodpanda settlement' }),
    ],
    entryDate: '2026-01-15',
    trap:
      'The withheld tax is an EXPENSE, not an asset. RR 2-98 \u00a72.58.3(B) allows a creditable ' +
      'withholding tax to be claimed only when the income payment has been declared as part of ' +
      'gross income with the 2307 attached, and bible \u00a713 row 75 records that reported sales are ' +
      'not all sales and this ledger is never a filing basis. The credit cannot be realised, so ' +
      'there is no future benefit and therefore no asset. Do NOT seed a 1270 creditable- ' +
      'withholding asset: an account that exists invites someone to use it.',
  },
  {
    id: 'channel_settlement.promo_credit',
    sourceType: 'channel_settlement',
    title: 'Channel settlement — a NEGATIVE deduction, which is a real credit',
    narrative:
      'A \u20b150,000 day where the platform charged \u20b18,000 commission and handed back \u20b11,000 of ' +
      'promo funding. The credit leg is the point.',
    input: {
      channel: 'Foodpanda',
      businessDate: '2026-01-10',
      grossAmount: '50000.00',
      commission: '8000.00',
      platformFee: '-1000.00',
      netDeposited: '43000.00',
    },
    expect: [
      D('1140', '43000.00', { type: 'money_account', id: 'MA-PAYOUT' }, { lineMemo: 'Foodpanda settlement' }),
      D('6400', '8000.00', null, { lineMemo: 'Commission' }),
      C('6400', '1000.00', null, { lineMemo: 'Platform fee (credit)' }),
      C('1220', '50000.00', { type: 'channel', id: 'CH-FOODPANDA' }, { lineMemo: 'Foodpanda settlement' }),
    ],
    entryDate: '2026-01-15',
    trap:
      'A deduction is SIGNED and nothing may clamp it to zero. A promo-heavy day genuinely returns ' +
      'money, and v1 shipped a bug by assuming a deduction is always positive.',
  },
  // T-511 S6a (the loan-legs migration): a payout can dock several loans, one leg each; and a difference past tolerance, either sign, is accepted by a person with a reason.
  // storeRef: 'branch1' is the PAYING store, 'commissary' the store that OWNS the second loan.
  {
    id: 'channel_settlement.loan_two_legs',
    sourceType: 'channel_settlement',
    title: "Channel settlement — two loans docked from one payout, one of them another store's",
    narrative:
      'A \u20b110,000 Grab day settles for the Lipa branch: \u20b12,500 commission, and Grab docks two loans out of the payout: ' +
      'a \u20b1590 repayment on a Lipa loan and a \u20b11,770 repayment on a loan that belongs to the commissary. \u20b15,140 is banked. ' +
      'Each loan is its own leg, posted in the order given: the Lipa loan is a plain 2400 debit; the commissary loan is the ' +
      'three-line reciprocal triple, so the two stores owe each other exactly what moved.',
    input: {
      channel: 'Grab',
      businessDate: '2026-01-10',
      grossAmount: '10000.00',
      commission: '2500.00',
      loanLegs: [
        { loan: 'Lipa loan', amount: '590.00' },
        { loan: 'Commissary loan', amount: '1770.00', ownerStore: 'commissary' },
      ],
      netDeposited: '5140.00',
    },
    expect: [
      D('1140', '5140.00', { type: 'money_account', id: 'MA-PAYOUT' }, { storeRef: 'branch1', lineMemo: 'Grab settlement' }),
      D('6400', '2500.00', null, { storeRef: 'branch1', lineMemo: 'Commission' }),
      D('2400', '590.00', { type: 'loan', id: 'LOAN-LIPA' }, { storeRef: 'branch1', lineMemo: 'Loan repayment' }),
      D('1250', '1770.00', { type: 'store', id: 'STORE-COMMISSARY' }, { storeRef: 'branch1', lineMemo: 'due from commissary, their loan repaid out of this payout' }),
      D('2400', '1770.00', { type: 'loan', id: 'LOAN-COMMISSARY' }, { storeRef: 'commissary', lineMemo: 'Loan repayment' }),
      C('2150', '1770.00', { type: 'store', id: 'STORE-BRANCH1' }, { storeRef: 'commissary', lineMemo: 'due to branch, they paid our loan' }),
      C('1220', '10000.00', { type: 'channel', id: 'CH-GRAB' }, { storeRef: 'branch1', lineMemo: 'Grab settlement' }),
    ],
    entryDate: '2026-01-15',
    trap:
      'The loan deduction is the SUM of the legs and the database holds the two equal at commit, so a leg is never ' +
      'a lump. A leg whose loan belongs to ANOTHER store is the 1250 / 2400 / 2150 triple, not a bare 2400: the paying store gave up cash ' +
      "that was not its debt, so it is owed (1250), the owning store's loan falls (2400) and it now owes the paying store (2150). " +
      "Net debit across the triple is exactly one leg, which is what the settlement identity needs; invariant 6's reciprocal check " +
      'proves 1250 = 2150 across stores. Two legs of the same loan and owner store are refused: put the amounts together.',
  },
  // storeRef: 'branch1' is Lipa (the loan's store), 'commissary' stands for Malvar (the store whose payout was docked, not yet live).
  {
    id: 'channel_settlement.loan_docked_from_store_not_live',
    sourceType: 'loan_dock_statement',
    title: "Loan-dock statement — part of one store's loan taken from another store's payout, which has no file yet (T-705)",
    narrative:
      'Grab docks ₱1,771.88 a day on the Lipa loan: ₱1,388.25 from Lipa’s payout and ₱383.63 from Malvar’s. Malvar has no settlement file, so an administrator records the ' +
      '₱383.63 as a statement. One entry, balanced per store: Lipa’s loan falls (360.85 principal, 22.78 interest by the loan’s own schedule) and Lipa now owes Malvar; Malvar is owed by Lipa and ' +
      'its Grab receivable is credited, because Grab kept Malvar money that v2 has not recorded yet.',
    input: { loan: 'Lipa loan', amount: '383.63', payingStore: 'Malvar' },
    expect: [
      D('2400', '360.85', { type: 'loan', id: 'LOAN-LIPA' }, { storeRef: 'branch1', lineMemo: 'Loan repayment' }),
      D('7200', '22.78', null, { storeRef: 'branch1', lineMemo: 'Loan interest' }), // in the real entry this line carries the loan as its OPTIONAL party (0267); the fixture guard knows only requires_party
      C('2150', '383.63', { type: 'store', id: 'STORE-COMMISSARY' }, { storeRef: 'branch1', lineMemo: 'due to Malvar, they paid our loan' }),
      D('1250', '383.63', { type: 'store', id: 'STORE-BRANCH1' }, { storeRef: 'commissary', lineMemo: 'due from Lipa, their loan repaid out of this payout' }),
      C('1220', '383.63', { type: 'channel', id: 'CH-GRAB' }, { storeRef: 'commissary', lineMemo: 'loan taken from the payout' }),
    ],
    entryDate: '2026-01-15',
    trap:
      'Never post the Lipa side alone. Invariant 6 (1250 = 2150) is a hard finding that blocks month close, so all five lines post in ONE entry, balanced per store. The amount is never typed: it is what the loan expects ' +
      "that day minus what the files take. Malvar's 1220 shows a CREDIT balance until Malvar goes live; that is honest. Reversing the statement posts the exact opposite.",
  },
  {
    id: 'channel_settlement.shortfall_acknowledged',
    sourceType: 'channel_settlement',
    title: 'Channel settlement — a shortfall past tolerance, accepted by a person with a reason',
    narrative:
      'A \u20b110,000 Grab day settles with \u20b12,500 commission and only \u20b14,000 banked: \u20b13,500 short of what the day should have ' +
      'paid, far past the \u20b11,000 tolerance. A manager checks the platform statement, agrees the day was over-reported and types why. ' +
      'The shortfall books to 6420 and the receivable clears to EXACTLY zero. The reason is stored on the settlement.',
    input: {
      channel: 'Grab',
      businessDate: '2026-01-10',
      grossAmount: '10000.00',
      commission: '2500.00',
      netDeposited: '4000.00',
      acknowledgeDifference: { reason: 'Platform short-paid this payout; statement line attached.' },
    },
    expect: [
      D('1140', '4000.00', { type: 'money_account', id: 'MA-PAYOUT' }, { storeRef: 'branch1', lineMemo: 'Grab settlement' }),
      D('6400', '2500.00', null, { storeRef: 'branch1', lineMemo: 'Commission' }),
      D('6420', '3500.00', null, { storeRef: 'branch1', lineMemo: 'Settlement variance' }),
      C('1220', '10000.00', { type: 'channel', id: 'CH-GRAB' }, { storeRef: 'branch1', lineMemo: 'Grab settlement' }),
    ],
    entryDate: '2026-01-15',
    trap:
      "Past tolerance, a difference of EITHER sign needs a person's acknowledgement with a reason (acknowledgeDifference): a shortfall books " +
      'to 6420 (expense), a gain to 7100 (income), never the other way round, and never silently. Within tolerance nothing is asked and ' +
      'nothing is stored. The receivable clears exactly either way: gross - commission - banked is swept in one line, not left on 1220.',
  },

  // T-511 S6c (migration 0244): a platform charge with no sales day (the weekly fee, or an uncategorised Appendix B charge) is booked once, on the charge date, against the
  // channel's receivable; the payout that later settles a day must NOT expense it again. storeRef: 'branch1' is the store of the uploaded invoice's channel.
  {
    id: 'channel_charge.period_fee',
    sourceType: 'channel_charge',
    title: 'A platform charge with no sales day — fee and VAT as one expense, the channel credited (T-511 S6c)',
    narrative:
      'v2-only. A Foodpanda invoice carries a ₱100 weekly platform fee that no sales day can pay, and ₱12 of VAT on it: ₱112 in all. ' +
      'Once a manager approves the file the charge is booked on the date printed on it (or the first open date after it): Dr 6400 ₱112 (the fee and its VAT, one line), ' +
      'Cr 1220 ₱112 with the channel as party. Foodpanda will take the ₱112 off a later payout, so the receivable already shows it as a credit.',
    input: { channel: 'Foodpanda', chargeDate: '2026-01-10', description: 'Platform Fee', netTotal: '100.00', vatAmount: '12.00' },
    expect: [
      D('6400', '112.00', null, { storeRef: 'branch1', lineMemo: 'Foodpanda platform fee, VAT included' }),
      C('1220', '112.00', { type: 'channel', id: 'CH-FOODPANDA' }, { storeRef: 'branch1', lineMemo: 'Foodpanda platform fee, VAT included' }),
    ],
    entryDate: '2026-01-15',
    trap:
      'The VAT is part of the cost (no VAT engine, no input-VAT account: bible row 75), so ONE 6400 line carries fee plus VAT. The credit goes to 1220 with the channel as party, ' +
      'or the platform aging and the settlement cannot see it. A platform credit note is the same two accounts on the opposite sides, never a negative amount. ' +
      'The staged line is not the document: the posting is recorded once per staged line, so approving the same invoice twice books it once.',
  },
  // T-606 S4: a delivery-platform channel's balance moves from the customer receivable to the channel receivable, per store, party = the channel.
  {
    id: 'channel_receivable.reclass',
    sourceType: 'channel_receivable_reclass',
    title: "A platform channel's balance moves from 1210 to 1220 (T-606 S4)",
    narrative:
      'v2-only. Lipa Foodpanda was set to 1210 Accounts receivable and is owed ₱12,345.00 there. An admin presses "Move to Channel receivable": Dr 1220 ₱12,345.00 / Cr 1210 ₱12,345.00, ' +
      'both lines with the channel as party and the store the balance sits at, dated today when the month is open. The setting switches in the same transaction.',
    input: { channel: 'Foodpanda', fromAccount: '1210', toAccount: '1220', balance: '12345.00' },
    expect: [
      D('1220', '12345.00', { type: 'channel', id: 'CH-FOODPANDA' }, { storeRef: 'branch1', lineMemo: 'Foodpanda receivable moved from 1210 to 1220' }),
      C('1210', '12345.00', { type: 'channel', id: 'CH-FOODPANDA' }, { storeRef: 'branch1', lineMemo: 'Foodpanda receivable moved from 1210 to 1220' }),
    ],
    entryDate: '2026-01-15',
    trap:
      'Both lines carry the channel as party and the store the balance sits at, one pair per store. A net credit balance posts the opposite sides, never a negative amount. ' +
      'The old day entries stay on 1210, so a later platform-file correction reads what was posted for the day by party, not by account. A zero balance posts nothing and only switches the setting.',
  },
  {
    id: 'channel_settlement.nets_period_charge',
    sourceType: 'channel_settlement',
    title: 'Channel settlement — the payout already netted a booked period charge, so it is not expensed again (T-511 S6c)',
    narrative:
      'The weekly charge above (₱100 fee + ₱12 VAT = ₱112) is booked. Foodpanda pays a ₱10,000 day, takes ₱2,000 of day fees (VAT included) and the ₱112 charge: ' +
      '₱7,888 is banked. The settlement names the charge it nets: Dr 1140 ₱7,888, Dr 6400 ₱2,000 (the day fees only), Cr 1220 ₱9,888 (the day less the charge already ' +
      'credited). Nothing is left over: there is no 6420 shortfall. 6400 holds ₱2,112 in all, the charge once.',
    input: {
      channel: 'Foodpanda',
      businessDate: '2026-01-10',
      grossAmount: '10000.00',
      platformFee: '2000.00',
      settleChargeIds: ['CHARGE-WEEKLY-FEE'],
      netDeposited: '7888.00',
    },
    expect: [
      D('1140', '7888.00', { type: 'money_account', id: 'MA-PAYOUT' }, { storeRef: 'branch1', lineMemo: 'Foodpanda settlement' }),
      D('6400', '2000.00', null, { storeRef: 'branch1', lineMemo: 'Platform fee' }),
      C('1220', '9888.00', { type: 'channel', id: 'CH-FOODPANDA' }, { storeRef: 'branch1', lineMemo: 'Foodpanda settlement' }),
    ],
    entryDate: '2026-01-20',
    trap:
      'The platform deducts a charge you already booked, so the payout is SHORT of the day by exactly that charge. Settled the plain way, that gap (112) is swept to 6420 and the charge ' +
      'is expensed twice (6400 112 and 6420 112). Naming the charge (settleChargeIds) credits 1220 by the day less the charge, so the difference is zero. A charge counts as ' +
      'netted only while its settlement stands: a void frees it. The difference tolerance never decides this; the link does.',
  },

  // T-511 S7a: approve a settlement day. The two worked examples of the S7 spec, each with its setup entries (the sales figure and the correction; the week's other entries).
  // `approveDay` posts the correction FIRST and the settlement second, in one transaction; both fixtures are proved against the real function (t511-s7a-posting-patterns-real).
  {
    id: 'channel_settlement.grab_day_after_correction',
    sourceType: 'channel_settlement',
    title: 'Approve a Grab day — the platform figure replaces the staff figure first, then the payout clears the whole day (T-511 S7a)',
    narrative:
      'Staff typed a ₱10,000 Grab day (Dr 1220 / Cr 4150 ₱10,000). The Grab file says ₱11,000, with ₱2,200 commission, a ₱100 platform fee, a ₱500 loan repayment and ₱8,200 paid out. ' +
      'Approving the day posts two entries in one transaction. First the correction: Dr 1220 ₱1,000 (party the channel) / Cr 4150 ₱1,000, dated on the sales day. Then the settlement: ' +
      'Dr 1140 ₱8,200, Dr 6400 ₱2,300 (commission and platform fee), Dr 2400 ₱500 (the loan), Cr 1220 ₱11,000. The difference is zero, so nothing is asked and nothing is swept.',
    input: {
      channel: 'Grab',
      businessDate: '2026-01-10',
      staffFigure: '10000.00',
      fileFigure: '11000.00',
      grossAmount: '11000.00',
      commission: '2200.00',
      platformFee: '100.00',
      loanLegs: [{ loan: 'Lipa loan', amount: '500.00' }],
      netDeposited: '8200.00',
    },
    setup: [
      [
        D('1220', '10000.00', { type: 'channel', id: 'CH-GRAB' }, { storeRef: 'branch1', lineMemo: 'Grab sales day' }),
        C('4150', '10000.00', null, { storeRef: 'branch1', lineMemo: 'Grab sales day' }),
      ],
      [
        D('1220', '1000.00', { type: 'channel', id: 'CH-GRAB' }, { storeRef: 'branch1', lineMemo: 'Grab file correction' }),
        C('4150', '1000.00', null, { storeRef: 'branch1', lineMemo: 'Grab file correction' }),
      ],
    ],
    setupSourceTypes: ['sale', 'sale'],
    expect: [
      D('1140', '8200.00', { type: 'money_account', id: 'MA-PAYOUT' }, { storeRef: 'branch1', lineMemo: 'Grab settlement' }),
      D('6400', '2200.00', null, { storeRef: 'branch1', lineMemo: 'Commission' }),
      D('6400', '100.00', null, { storeRef: 'branch1', lineMemo: 'Platform fee' }),
      D('2400', '500.00', { type: 'loan', id: 'LOAN-LIPA' }, { storeRef: 'branch1', lineMemo: 'Loan repayment' }),
      C('1220', '11000.00', { type: 'channel', id: 'CH-GRAB' }, { storeRef: 'branch1', lineMemo: 'Grab settlement' }),
    ],
    entryDate: '2026-01-10',
    trap:
      'The ORDER is the control. Settle the day first and the payout clears only the ₱10,000 staff typed, while ₱8,200 + ₱2,300 + ₱500 leave the books: the ₱1,000 gap is inside the ' +
      'tolerance, so it books silently as a gain on 7100 and 4150 never learns the sales figure was wrong. Correcting first makes the difference zero. The staff figure is never edited: ' +
      'the correction is a new fact on the ledger, and a re-approve after a void posts no second correction.',
  },
  {
    id: 'channel_settlement.foodpanda_week_with_charge',
    sourceType: 'channel_settlement',
    title: 'Approve a Foodpanda week — the last day of the invoice nets the booked period charge once (T-511 S7a)',
    narrative:
      'One Foodpanda invoice covers three days: ₱9,000 (₱1,800 fees, ₱7,200 banked), ₱8,000 (₱1,600, ₱6,400) and ₱10,000 (₱2,000, ₱8,000 staged), plus a charge on no day: ₱100 and ₱12 VAT, ₱112, ' +
      'booked first (Dr 6400 / Cr 1220 ₱112). The platform took the ₱112 out of the invoice payout, so the LAST day of the invoice carries it: that day names the charge and banks ₱8,000 less ₱112 = ₱7,888. ' +
      'The first two days approve as plain days. The bank receives ₱7,200 + ₱6,400 + ₱7,888 = ₱21,488, the invoice total, and 6400 holds the charge once.',
    input: {
      channel: 'Foodpanda',
      businessDate: '2026-01-12',
      invoice: '200777000001',
      grossAmount: '10000.00',
      commission: '2000.00',
      settleChargeIds: ['CHARGE-WEEKLY-FEE'],
      netDeposited: '7888.00',
    },
    setup: [
      [
        D('6400', '112.00', null, { storeRef: 'branch1', lineMemo: 'Foodpanda platform fee, VAT included' }),
        C('1220', '112.00', { type: 'channel', id: 'CH-FOODPANDA' }, { storeRef: 'branch1', lineMemo: 'Foodpanda platform fee, VAT included' }),
      ],
      [
        D('1140', '7200.00', { type: 'money_account', id: 'MA-PAYOUT' }, { storeRef: 'branch1', lineMemo: 'Foodpanda settlement' }),
        D('6400', '1800.00', null, { storeRef: 'branch1', lineMemo: 'Commission' }),
        C('1220', '9000.00', { type: 'channel', id: 'CH-FOODPANDA' }, { storeRef: 'branch1', lineMemo: 'Foodpanda settlement' }),
      ],
      [
        D('1140', '6400.00', { type: 'money_account', id: 'MA-PAYOUT' }, { storeRef: 'branch1', lineMemo: 'Foodpanda settlement' }),
        D('6400', '1600.00', null, { storeRef: 'branch1', lineMemo: 'Commission' }),
        C('1220', '8000.00', { type: 'channel', id: 'CH-FOODPANDA' }, { storeRef: 'branch1', lineMemo: 'Foodpanda settlement' }),
      ],
    ],
    setupSourceTypes: ['channel_charge', 'channel_settlement', 'channel_settlement'],
    expect: [
      D('1140', '7888.00', { type: 'money_account', id: 'MA-PAYOUT' }, { storeRef: 'branch1', lineMemo: 'Foodpanda settlement' }),
      D('6400', '2000.00', null, { storeRef: 'branch1', lineMemo: 'Commission' }),
      C('1220', '9888.00', { type: 'channel', id: 'CH-FOODPANDA' }, { storeRef: 'branch1', lineMemo: 'Foodpanda settlement' }),
    ],
    entryDate: '2026-01-14',
    trap:
      'Only ONE day of the invoice carries the charge: the latest-dated day. Name it on an earlier day and that day banks less than it should while the carrier banks too much; name it nowhere and ' +
      'the ₱112 is swept to 6420 and expensed twice. A day is held until the charge is booked, because the payout is short by exactly that charge. If the carrier day is rejected the charge stays a ' +
      'credit on 1220, and a void of the carrier frees the charge so the re-approve nets it again.',
  },

  // =========================================================================================
  // amortization — 38 legs. Always both legs (leg-mapping.ts: "always both", same shape as
  // depreciation). One of ADR-005's five January-required capabilities.
  // =========================================================================================
  {
    id: 'amortization.monthly',
    sourceType: 'amortization',
    title: 'Monthly amortisation of a prepaid item',
    narrative: 'A ₱1,100 monthly slice of a prepaid insurance policy is recognised as expense.',
    frequency: 38,
    input: { prepaidItemId: 'PREPAID-0012', monthlyAmortization: '1100.00' },
    expect: [
      D('6750', '1100.00', null, { lineMemo: 'monthly amortisation' }),
      C('1400', '1100.00', null, { lineMemo: 'prepaid balance reduced' }),
    ],
    entryDate: '2026-01-31',
  },

  // =========================================================================================
  // production_conversion — v2-only, T-176. A slicing run or a prep batch posts as ONE stock
  // transaction: inputs out, outputs in, cost carried across — a conversion, not a purchase or
  // a sale. The output's account is derived from its OWN item kind (INVENTORY_ACCOUNT_BY_ITEM_
  // KIND), never hardcoded — see DEF-154/DEF-155 on why this differs from the task spec's own
  // worked example.
  // =========================================================================================
  {
    id: 'production.conversion.slice',
    sourceType: 'production_slice',
    title: 'Slab -> slice, with a yield gap and labour',
    narrative: '100 kg slab @ ₱300/kg is cut into 97 kg of three sliced products, ₱1,000 ' +
      'labour. The 3 kg gap is valued at the input rate and lands in 5300, never inflating the ' +
      'output cost.',
    frequency: 1,
    input: {
      itemId: 'SLAB-BEEF',
      inputQuantity: '100.000',
      inputUnitCost: '300.0000',
      outputQuantity: '97.000',
      labourCost: '1000.00',
    },
    expect: [
      D('1310', '30100.00', null, { lineMemo: 'sliced output value' }),
      D('5300', '900.00', null, { lineMemo: 'yield gap' }),
      C('1310', '30000.00', null, { lineMemo: 'slab relief' }),
      C('6100', '1000.00', null, { lineMemo: 'labour capitalised' }),
    ],
    entryDate: '2026-08-10',
    trap: 'Spec-defect note (DEF-154/DEF-155): the account is 1310, not 1330 as the task spec\'s ' +
      'own §3 states, and these exact figures correct that spec\'s own §9 test 1 numbers, which ' +
      'do not reconcile with its stated formula — this fixture uses the mathematically ' +
      'consistent figures instead.',
  },

  // =========================================================================================
  // pos_sale_usage — v2-only, T-673 S1. A paid à la carte / add-on item takes its stock off at
  // the till; the entry is the consumption entry a posted usage record writes, per receipt.
  // =========================================================================================
  {
    id: 'stock.sale-usage',
    sourceType: 'pos_sale_usage',
    title: 'Stock used at a sale — cost of sales at the till, straight against inventory',
    narrative: 'A receipt sells 2 pork à la carte; the recipe takes 0.400 kg, which FIFO relieved from ' +
      'the oldest layer at ₱100.00 per kg.',
    input: { itemId: 'MEAT-PORK-BELLY', quantity: '0.400', relievedUnitCost: '100.00', receiptId: 'RCPT-1' },
    expect: [
      D('5100', '40.00', null, { lineMemo: 'stock used at sale' }),
      C('1310', '40.00', null, { lineMemo: 'inventory reduced' }),
    ],
    entryDate: '2026-12-03',
    trap: 'Never recompute the cost from today\'s layers: the entry is exactly what the layers relieved at ' +
      'the moment of the sale. One entry per receipt, account and category; nothing when the clamped ' +
      'quantity is 0.',
  },

  // =========================================================================================
  // pos_voucher_usage — v2-only, T-729. A one-time promo or complaint voucher gives one free item: the bill line is at
  // zero (no revenue, no discount), and the FIFO cost of the stock it used is a MARKETING expense, not COGS.
  // =========================================================================================
  {
    id: 'sale.voucher',
    sourceType: 'pos_voucher_usage',
    title: 'A free item given by a voucher — marketing cost at food cost, never revenue',
    narrative: 'A cashier redeems a one-time voucher for a free Coke. The bill shows the Coke at ₱0.00, so no ' +
      'revenue and no discount are recorded. FIFO relieved one Coke from the oldest layer at ₱38.00.',
    input: { itemId: 'BEV-COKE', quantity: '1', relievedUnitCost: '38.00', receiptId: 'RCPT-2', voucherId: 'VCH-1' },
    expect: [
      D('6650', '38.00', null, { lineMemo: 'voucher free item (marketing)' }),
      C('1310', '38.00', null, { lineMemo: 'inventory reduced' }),
    ],
    entryDate: '2026-12-16',
    trap: 'Not 4950 (comps are contra-revenue: bible row 74) and not COGS: nothing was sold, so the cost of ' +
      'the free item is marketing (6650). Nothing is posted to revenue, 4900, 4950 or any 5xxx account. When stock ' +
      'is not lowered at each sale (or the item uses no stock) no cost posts at all; the count variance absorbs it.',
  },

  // =========================================================================================
  // wastage_expense — 16 legs. v2 wastage debits 5300 and credits inventory DIRECTLY —
  // COA-ALIGNMENT §2's "Retire" table explicitly retires v1's net-zero memo-pair
  // (income__wastage_writeoff_contra): "a real economic entry, no memo needed."
  // =========================================================================================
  {
    id: 'wastage_expense.spoilage',
    sourceType: 'wastage_expense',
    title: 'Wastage — a real cost of sales, straight against inventory',
    narrative: '₱640 of spoiled pork belly is written off. Moved from OPEX to COST OF SALES per ' +
      "COA-ALIGNMENT §1 rule 5 — the standard treatment, and it will make reported gross margin " +
      'more correct, not more flattering.',
    frequency: 16,
    input: { itemId: 'MEAT-PORK-BELLY', quantity: 4, unitCost: '160.00', reason: 'spoilage' },
    expect: [
      D('5300', '640.00', null, { lineMemo: 'spoilage write-off' }),
      C('1310', '640.00', null, { lineMemo: 'inventory reduced' }),
    ],
    entryDate: '2026-01-26',
    trap: 'Do NOT port v1\'s net-zero contra-memo pair forward (`income__wastage_writeoff_contra` ' +
      'is explicitly RETIRED). This is a real, single economic entry: an expense against an ' +
      'asset, not an expense against an income-side memo that cancels itself out.',
  },

  // =========================================================================================
  // order_wastage — v2-only, T-178. A refunded or remade CHANNEL order — order-economics and
  // staff accountability, NOT stock wastage (see wastage_expense above): no stock movement, no
  // layer. 1220 is the credit in every case that posts; platform_paid posts nothing.
  // =========================================================================================
  {
    id: 'wastage.order-absorbed',
    sourceType: 'order_wastage',
    title: 'Order wastage — the store eats a ₱150 Foodpanda refund',
    narrative: 'A Foodpanda order is refunded and nobody is charged for it — the store absorbs ' +
      'the ₱150 as a real cost.',
    frequency: 1,
    input: { channel: 'foodpanda', amount: '150.00', disposition: 'absorbed' },
    expect: [
      D('5300', '150.00', null, { lineMemo: 'order wastage — absorbed' }),
      C('1220', '150.00', { type: 'channel', id: 'CH-FOODPANDA' }, { lineMemo: 'order wastage — absorbed' }),
    ],
    entryDate: '2026-08-15',
  },
  {
    id: 'wastage.order-charged',
    sourceType: 'order_wastage',
    title: 'Order wastage — split 60/40 between two staff',
    narrative: 'A ₱100 remade dine-in order is split 60/40 between the two staff whose mistake ' +
      'caused it.',
    frequency: 1,
    input: {
      channel: 'dine_in',
      amount: '100.00',
      disposition: 'charged',
      allocations: [
        { personId: 'STAFF-A', percent: 60 },
        { personId: 'STAFF-B', percent: 40 },
      ],
    },
    expect: [
      D('1230', '60.00', { type: 'employee', id: 'STAFF-A' }, { lineMemo: 'order wastage — charged' }),
      D('1230', '40.00', { type: 'employee', id: 'STAFF-B' }, { lineMemo: 'order wastage — charged' }),
      C('1220', '100.00', { type: 'channel', id: 'CH-DINEIN' }, { lineMemo: 'order wastage — charged' }),
    ],
    entryDate: '2026-08-15',
    trap: 'Gated on Phase 5 (staff advances) — refused with a named error until ' +
      'isPhase5StaffAdvancesAvailable() is true. platform_paid posts nothing at all: T-150\'s ' +
      'settlement already cleared 1220 for the day, proved not to double-clear against this in ' +
      'order-wastage.test.ts.',
  },

  // =========================================================================================
  // remittance — 10 legs. leg-mapping.ts: cash__cashier OUT + cash__office IN, ALWAYS. THEN
  // either staff_advance__ IN (shortage, not P&L) OR others__remittance_overage (7350, IS
  // P&L) — NEVER both, and neither when expected == actual. Bible §16.6: "channel-settlement
  // fees net as a SIGNED total... never clamp this at zero" — the same swing-either-way
  // discipline applies to 7350.
  // =========================================================================================
  {
    id: 'remittance.exact',
    sourceType: 'remittance',
    title: 'Remittance, exact — the conditional leg is genuinely absent',
    narrative: 'The cashier remits ₱12,000, and the expected and counted amounts match exactly. ' +
      'Two legs only — no shortage, no overage, 7350 does not appear at all.',
    frequency: 10,
    input: { expectedAmount: '12000.00', actualAmount: '12000.00' },
    expect: [
      D('1130', '12000.00', null, { lineMemo: 'received at office' }),
      C('1110', '12000.00', null, { lineMemo: 'cashier drawer cleared' }),
    ],
    entryDate: '2026-01-27',
  },
  {
    id: 'remittance.overage',
    sourceType: 'remittance',
    title: 'Remittance, overage — 7350 swings positive',
    narrative: 'Expected ₱10,000, but ₱10,080 is actually counted — ₱80 more than the books say ' +
      'should be there.',
    frequency: 10,
    input: { expectedAmount: '10000.00', actualAmount: '10080.00' },
    expect: [
      D('1130', '10080.00', null, { lineMemo: 'received at office (actual)' }),
      C('1110', '10000.00', null, { lineMemo: 'cashier drawer cleared (expected)' }),
      C('7350', '80.00', null, { lineMemo: 'cash overage' }),
    ],
    entryDate: '2026-01-28',
  },
  {
    id: 'remittance.shortage',
    sourceType: 'remittance',
    title: 'Remittance, shortage — charged to the responsible cashier, not P&L',
    narrative: 'Expected ₱10,000, but only ₱9,850 is counted — a ₱150 shortage, charged to the ' +
      'cashier as a salary-advance-style receivable rather than an expense.',
    frequency: 10,
    input: { expectedAmount: '10000.00', actualAmount: '9850.00', chargedStaffId: 'STAFF-0301' },
    expect: [
      D('1130', '9850.00', null, { lineMemo: 'received at office (actual)' }),
      D('1230', '150.00', { type: 'employee', id: 'employee:STAFF-0301' }, { lineMemo: 'shortage charged to cashier' }),
      C('1110', '10000.00', null, { lineMemo: 'cashier drawer cleared (expected)' }),
    ],
    entryDate: '2026-01-29',
    trap: '7350 (Cash over and short) is ONE account that swings EITHER way — never a separate ' +
      'account per direction (COA-ALIGNMENT §2). A shortage does not touch 7350 AT ALL; it goes ' +
      "to 1230, not P&L. Clamping a shortage's charge at zero, or expensing it instead of " +
      'charging the responsible staff member, are both wrong.',
  },

  // =========================================================================================
  // balance_adjustment — 10 legs. Required, AND explicitly marked as the pattern to DESIGN
  // OUT (Contract §4). v1's real sourceType for what T-113 called "liability-charge".
  // =========================================================================================
  {
    id: 'balance_adjustment.plug',
    sourceType: 'balance_adjustment',
    title: 'Balance adjustment — the anti-pattern, included so nobody ports it forward',
    narrative: 'An SSS payable balance is found ₱850 too low after a manual reconciliation. ' +
      "Instead of finding and reversing the entry that got it wrong, someone plugs the " +
      'difference directly.',
    frequency: 10,
    input: { liabilityAccountId: 'liability__sss_payable', counterAccountId: 'expense__sss_employer', amount: '850.00', reason: 'reconciliation catch-up, June' },
    expect: [
      D('6110', '850.00', null, { lineMemo: 'reconciliation catch-up, June' }),
      C('2210', '850.00', null, { lineMemo: 'SSS payable adjusted' }),
    ],
    entryDate: '2026-06-30',
    trap: 'THIS IS THE PATTERN TO DESIGN OUT. v2 should make it unnecessary: a correction is a ' +
      'REVERSAL WITH A REASON (T-106), not an adjusting line that references nothing. This ' +
      'fixture exists to be pointed at, not copied — if a Phase 2 module reaches for this shape ' +
      'to "fix" a wrong balance, the right move is `reverseEntry` on the entry that was actually ' +
      'wrong, not a plug like this one.',
  },

  // =========================================================================================
  // prepaid_purchase (4) / asset_purchase (2) — "Include; they are cheap and they pin a
  // pattern." Both: control asset IN + source OUT (cash) or ap__ IN (on account).
  // =========================================================================================
  {
    id: 'prepaid_purchase.cash',
    sourceType: 'prepaid_purchase',
    title: 'Prepaid purchase — an asset, not an immediate expense',
    narrative: 'A ₱24,000 annual insurance premium is paid up front. It is an ASSET until ' +
      'amortised (see amortization.monthly above), not an expense on the day it is paid.',
    frequency: 4,
    input: { prepaidItemId: 'PREPAID-0012', description: 'Annual insurance premium', amount: '24000.00' },
    expect: [
      D('1400', '24000.00', null, { lineMemo: 'Annual insurance premium' }),
      C('1110', '24000.00', null, { lineMemo: 'cash out' }),
    ],
    entryDate: '2026-01-05',
  },
  {
    id: 'asset_purchase.cash',
    sourceType: 'asset_purchase',
    title: 'Fixed asset purchase, cash',
    narrative: 'A ₱45,000 commercial grill is bought outright.',
    frequency: 2,
    input: { assetId: 'ASSET-0092', description: 'Commercial grill', amount: '45000.00', payments: [{ method: 'cash', amount: '45000.00' }] },
    expect: [
      D('1510', '45000.00', null, { lineMemo: 'Commercial grill' }),
      C('1110', '45000.00', null, { lineMemo: 'cash out' }),
    ],
    entryDate: '2026-01-06',
  },
  {
    id: 'asset_purchase.below-threshold',
    sourceType: 'asset_purchase',
    title: 'A CAPEX purchase under the threshold is expensed (DEF-891)',
    narrative: 'A ₱4,500 tong set filed under Capital Expenditure is below the ₱5,000 threshold, so it is expensed the day it is bought.',
    frequency: 1,
    input: { assetId: 'ASSET-0094', description: 'Tong set', amount: '4500.00', payments: [{ method: 'cash', amount: '4500.00' }] },
    expect: [
      D('6510', '4500.00', null, { lineMemo: 'Tong set' }),
      C('1110', '4500.00', null, { lineMemo: 'cash out' }),
    ],
    entryDate: '2026-01-06',
  },
  {
    id: 'asset_purchase.credit',
    sourceType: 'asset_purchase',
    title: 'Fixed asset purchase, on account',
    narrative: 'A ₱60,000 walk-in chiller is bought on 30-day supplier terms.',
    frequency: 2,
    input: { assetId: 'ASSET-0093', description: 'Walk-in chiller', amount: '60000.00', supplierId: 'SUP-0512', payments: [{ method: 'credit', amount: '60000.00' }] },
    expect: [
      D('1510', '60000.00', null, { lineMemo: 'Walk-in chiller' }),
      C('2110', '60000.00', { type: 'supplier', id: 'supplier:SUP-0512' }, { lineMemo: 'AP payment #1' }),
    ],
    entryDate: '2026-01-07',
  },

  // =========================================================================================
  // slicer_payment — 4 legs. "liability__salaries_payable OUT (park) + cash/online OUT
  // splits. Payroll park pattern, mirrors payroll_payout — no P&L leg." Preserves the
  // park-then-lump-sum payroll model bible §16.8 explicitly says to keep the INTENT of.
  // =========================================================================================
  {
    id: 'slicer_payment.park',
    sourceType: 'slicer_payment',
    title: 'Slicer/payroll-adjacent payout — settling an already-parked liability',
    narrative: 'A ₱18,500 payout clears an already-parked salaries-payable balance. No P&L leg — ' +
      'the expense was recognised when the liability was parked, not now.',
    frequency: 4,
    input: { payRunId: 'PAYRUN-2026-01B', amount: '18500.00', method: 'cash' },
    expect: [
      D('2300', '18500.00', null, { lineMemo: 'salaries payable settled' }),
      C('1110', '18500.00', null, { lineMemo: 'cash out' }),
    ],
    entryDate: '2026-02-05',
  },

  // =========================================================================================
  // liability_payment — leg-mapping.ts: "cash OUT + liability__ OUT. Pure balance sheet."
  // Not in the v1 frequency table by leg count, but ADR-005's scope-gap section names
  // "generic liability accounts" as one of five capabilities that cannot wait past January.
  // Doubles as bible §16.5's worked "remit to agency" example.
  // =========================================================================================
  {
    id: 'liability_payment.statutory-remittance',
    sourceType: 'liability_payment',
    title: 'Statutory remittance — settling what was withheld, not creating new expense',
    narrative: '₱5,000 of withheld SSS contributions is actually remitted to the agency. Bible ' +
      '§16.5: "if you never remit, the liability sits there and grows — that is the feature, ' +
      'not a gap." This is the remit step, distinct from withholding it and from the employer ' +
      'share (both already booked earlier, at payroll time).',
    input: { agency: 'SSS', period: '2026-01', amount: '5000.00' },
    expect: [
      D('2210', '5000.00', null, { lineMemo: 'SSS remitted' }),
      C('1110', '5000.00', null, { lineMemo: 'cash out' }),
    ],
    entryDate: '2026-02-14',
    trap: 'This is NOT a new expense — the expense (employer share) and the withholding ' +
      "(employee share) were already recognised when payroll posted. Posting this AGAIN as an " +
      'expense would double the true statutory cost, the same shape of bug as the AR ' +
      'platform-fee double-count above.',
  },

  // =========================================================================================
  // statutory_payment (T-193) - paying SSS / PhilHealth / Pag-IBIG / BIR what payroll already credited to 2210-2240.
  // NOT liability_payment: reverseLiabilityEntry accepts that source type, so reusing it would expose a statutory
  // entry to the generic liability reversal. `storeRef` means two distinct stores in the cross-store example, as in
  // reimbursement.payout-cross-store: 'branch1' is the OWING store (Lipa, whose SSS it is) and 'commissary' is the
  // PAYING store (Malvar, whose safe pays) - not a commissary relationship. Store-party ids are store CODES.
  // =========================================================================================
  {
    id: 'statutory_payment.same-store',
    sourceType: 'statutory_payment',
    title: 'Statutory payment - one store pays its own SSS from its own safe',
    narrative: 'Lipa pays its October SSS, \u20b13,180.00 (employee, employer and EC shares together), out of Lipa\'s office ' +
      'safe. The cost was booked when payroll posted; this only settles the payable.',
    input: { agency: 'sss', month: '2026-10-01', paidOn: '2026-11-10', referenceNo: 'PRN-0001', lines: [{ store: 'STORE-BRANCH1', amount: '3180.00' }], penalty: '0.00' },
    expect: [
      D('2210', '3180.00', null, { storeRef: 'branch1', lineMemo: 'SSS remitted' }),
      C('1130', '3180.00', null, { storeRef: 'branch1', lineMemo: 'cash out of the office safe' }),
    ],
    entryDate: '2026-11-10',
    trap: 'This is NOT an expense. Debiting 6110 SSS expense counts the same contribution twice and leaves 2210 at ' +
      '\u20b13,180.00 for ever (bible section 16.7).',
  },
  {
    id: 'statutory_payment.cross-store',
    sourceType: 'statutory_payment',
    title: "Statutory payment from another store's safe - each store's own lines net to zero",
    narrative: "The same \u20b13,180.00 of SSS, owed at Lipa, is paid out of MALVAR's office safe. The safe's credit sits at the " +
      "safe's store, so Malvar's safe is the one that falls; Lipa's payable is discharged with Malvar's money, so Lipa now " +
      'owes Malvar and Malvar is owed by Lipa, in the same single entry. A payment naming three stores gets one such pair per store paid for.',
    input: { agency: 'sss', month: '2026-10-01', paidOn: '2026-11-10', referenceNo: 'PRN-0002', lines: [{ store: 'STORE-BRANCH1', amount: '3180.00' }], payingStoreCode: 'STORE-COMMISSARY' },
    expect: [
      D('2210', '3180.00', null, { storeRef: 'branch1', lineMemo: 'SSS remitted' }),
      C('2150', '3180.00', { type: 'store', id: 'STORE-COMMISSARY' }, { storeRef: 'branch1', lineMemo: 'due to commissary' }),
      D('1250', '3180.00', { type: 'store', id: 'STORE-BRANCH1' }, { storeRef: 'commissary', lineMemo: 'due from branch' }),
      C('1130', '3180.00', null, { storeRef: 'commissary', lineMemo: 'cash out of the paying safe' }),
    ],
    entryDate: '2026-11-10',
    trap: "Debiting 2210 at the PAYING store balances perfectly and is wrong: the owing store's payable never falls and the " +
      "paying store's goes negative (DEF-551). The pair's party is the other store's CODE, never its id.",
  },
  {
    id: 'statutory_payment.with-penalty',
    sourceType: 'statutory_payment',
    title: "Statutory payment with the agency's surcharge - a new cost, never part of the payable",
    narrative: 'The same \u20b13,180.00 of SSS is paid on 15 December with a \u20b163.60 surcharge. The surcharge is a cost of its ' +
      'own and goes to 6810 Penalties and surcharges at the paying store; the safe pays both together.',
    input: { agency: 'sss', month: '2026-10-01', paidOn: '2026-12-15', referenceNo: 'PRN-0003', lines: [{ store: 'STORE-BRANCH1', amount: '3180.00' }], penalty: '63.60' },
    expect: [
      D('2210', '3180.00', null, { storeRef: 'branch1', lineMemo: 'SSS remitted' }),
      D('6810', '63.60', null, { storeRef: 'branch1', lineMemo: 'agency surcharge' }),
      C('1130', '3243.60', null, { storeRef: 'branch1', lineMemo: 'cash out of the office safe' }),
    ],
    entryDate: '2026-12-15',
    trap: 'Adding the surcharge to the 2210 line makes the payment look like it settled \u20b13,243.60 of contributions, so ' +
      'the month shows overpaid and the surcharge never reaches the profit and loss statement. Booking it to 6110 is the ' +
      'same double count as the first example.',
  },

  // =========================================================================================
  // Owner equity movements — capital_contribution / drawing. Not in T-108's own v1-leg-count
  // frequency table (too rare to register meaningfully), but ADR-005's scope-gap section names
  // "owner equity movements" explicitly as one of five capabilities v1 already posts that
  // cannot wait past January, and bible §16.10's minimum pattern list names "owner drawings"
  // by name. COA-ALIGNMENT §4.7 #2: drawings were NEVER USED in v1 — this is an ADD, not a
  // CORRECT, designed right from the start rather than migrating a broken pattern.
  // =========================================================================================
  {
    id: 'equity.capital_contribution',
    sourceType: 'capital_contribution',
    title: "Owner's capital contribution — cash in, equity grows",
    narrative: 'The owner injects ₱100,000 of fresh capital into the business.',
    input: { amount: '100000.00', method: 'cash' },
    expect: [
      D('1110', '100000.00', null, { lineMemo: "owner's capital contribution" }),
      C('3100', '100000.00', { type: 'owner', id: 'owner:OWNER-01' }, { lineMemo: "owner's capital increased" }),
    ],
    entryDate: '2026-01-08',
  },
  {
    id: 'equity.drawing',
    sourceType: 'drawing',
    title: "Owner's drawing — reduces equity, on the books at last",
    narrative: 'The owner withdraws ₱25,000 for personal use. 3200 is DEBIT-normal (contra-equity) ' +
      '— one of the six accounts across the whole chart that breaks derive-from-type, alongside ' +
      '1590 and the four contra-revenue accounts (COA-ALIGNMENT §2 / chart-of-accounts.test.ts ' +
      "invariant 3b). COA-ALIGNMENT §4.4/§4.7 #2: v1 reduced equity__capital directly and never " +
      'actually used this category — v2 designs it right rather than migrating a broken pattern.',
    input: { amount: '25000.00', method: 'cash' },
    expect: [
      D('3200', '25000.00', { type: 'owner', id: 'owner:OWNER-01' }, { lineMemo: "owner's drawing" }),
      C('1110', '25000.00', null, { lineMemo: 'cash out' }),
    ],
    entryDate: '2026-01-09',
    trap: "3200 is type='equity' but normal_balance='debit'. A drawing DEBITS 3200 to increase " +
      'it (reduce equity), same mechanic as accumulated depreciation debiting-to-increase on ' +
      'the asset side. Do not assume every equity account credits to increase.',
  },

  // =========================================================================================
  // year_close — v2-only, ADR-006. Every income and expense balance for the year zeroes into
  // 3300 Retained earnings, posted through the SAME postEntry every other entry uses, dated
  // the first day of the following year, carrying source_type='year_close' so a date-range
  // P&L can exclude it while a balance-sheet-as-of includes it (Contract, invariant 11).
  // `setup` posts a small amount of real 2027 P&L activity FIRST so the close entry is
  // provably closing something real, not an arbitrary balanced pair.
  // =========================================================================================
  {
    id: 'year_close.annual',
    sourceType: 'year_close',
    title: 'Year close — one entry, into 3300, dated the following January 1st',
    narrative: 'A small year of activity: ₱20,000 of unli revenue, ₱8,000 of OPEX. Net income ' +
      '₱12,000 for the year zeroes into Retained Earnings on 2028-01-01 — ADR-006\'s own dating ' +
      "convention, matching the opening balance's own 2027-01-01 precedent for \"one clean " +
      'artifact."',
    input: { fiscalYear: 2027, sourceDocument: 'archived 2027 year-end trial balance' },
    setup: [
      [D('1110', '20000.00', null, { lineMemo: 'year revenue' }), C('4100', '20000.00', null, { lineMemo: 'unli sales' })],
      [D('6900', '8000.00', null, { lineMemo: 'year opex' }), C('1110', '8000.00', null, { lineMemo: 'cash out' })],
    ],
    setupEntryDates: ['2027-06-15', '2027-06-20'],
    setupSourceTypes: ['sale', 'expense_payment'],
    expect: [
      D('4100', '20000.00', null, { lineMemo: 'zero 4100 for the year' }),
      C('6900', '8000.00', null, { lineMemo: 'zero 6900 for the year' }),
      C('3300', '12000.00', null, { lineMemo: 'net income carried to retained earnings' }),
    ],
    entryDate: '2028-01-01',
    trap: 'The year-close entry is an ORDINARY posted entry — balanced, traceable to a source ' +
      "document (the archived year-end trial balance), immutable, correctable only by " +
      "reverseEntry. It needs no bespoke closing-voucher entity (ADR-006: \"we already built " +
      'that, generally, for every entry"). A date-range P&L over 2027 must EXCLUDE this entry ' +
      '(it is dated 2028); a balance-sheet-as-of on or after 2028-01-01 must INCLUDE it — both ' +
      'directions are proved in the integration test, and both depend on filtering by ' +
      "`source_type = 'year_close'`, never by a date heuristic.",
  },

  // =========================================================================================
  // opening_balance — v2-only, ADR-005 (amended 2026-08-24) + bible row 106. ONE entry dated
  // 2027-01-01, per-party lump sums for AR/AP, balancing to 3900. 3900 must net to EXACTLY
  // ZERO once loaded and reconciled — a residual halts, never gets plugged. This pair (LOAD
  // then RECONCILE) is the accounting judgement this task required: ADR-005 says 3900 must
  // net to zero but does not spell out the two-step mechanism that makes that provable rather
  // than definitionally true — see the task report.
  // =========================================================================================
  {
    id: 'opening_balance.load',
    sourceType: 'opening_balance',
    title: 'Opening balance — the 2027-01-01 load, balance-sheet only, per-party lump sums',
    narrative: 'The closed, adjusted trial balance from the old ERP as at 2026-12-31, loaded as ' +
      'one entry dated 2027-01-01. AR and AP are ONE LUMP SUM PER PARTY (Ian: "we will lump-sum ' +
      'their balances per vendor... date all AR and AP January 1 and start from there") — no ' +
      'per-invoice detail is migrated; that lives in the spreadsheet, deliberately. Every other ' +
      'balance-sheet account books against 3900, the temporary clearing account this whole ' +
      'load nets through.',
    input: { asOf: '2026-12-31', source: 'closed, adjusted trial balance, old ERP year-end close' },
    expect: [
      D('1110', '80000.00', null, { lineMemo: 'cash on hand, cashier' }),
      D('1210', '15000.00', { type: 'customer', id: 'customer:ACME-CATERING' }, { lineMemo: 'AR opening balance' }),
      D('1510', '300000.00', null, { lineMemo: 'property and equipment' }),
      C('1590', '40000.00', null, { lineMemo: 'accumulated depreciation' }),
      C('2110', '22000.00', { type: 'supplier', id: 'supplier:SUNRISE-MEATS' }, { lineMemo: 'AP opening balance' }),
      C('3900', '333000.00', null, { lineMemo: 'opening balance equity (plug)' }),
    ],
    entryDate: '2027-01-01',
    trap: 'v2 assumes a ZERO starting point everywhere else (bible row 106) — this is the ONE ' +
      'exception, and only for balance-sheet positions, never for history. Nothing here is a ' +
      'replay of 2026 transactions; it is a snapshot of where things stood on 31 December. AR ' +
      "and AP open as ONE balance per party — the opening lump is always dated first, so it is " +
      'always oldest and payments draw it down before any 2027 invoice.',
  },
  {
    id: 'opening_balance.reconcile',
    sourceType: 'opening_balance',
    title: 'Opening balance — reconciling 3900 to exactly zero',
    narrative: 'The load above leaves a ₱333,000 balance sitting in 3900 (Opening balance ' +
      "equity) — a temporary clearing figure, not a final one. Reconciliation reclassifies it " +
      "into the owner's real capital account. ADR-005: \"3900 must net to exactly zero once " +
      'loaded and reconciled — a residual balance means the migration did not balance." This ' +
      'second entry is what makes that provable rather than merely asserted: LOAD creates the ' +
      'balance, RECONCILE clears it, and only after BOTH does 3900 net to zero.',
    input: { plugAmount: '333000.00', reason: "reclassify opening balance equity into owner's capital" },
    // No `setup` here, deliberately: this fixture depends on opening_balance.load's own
    // entry already existing (it reconciles THAT entry's 3900 balance), and it is ordered
    // directly after it in this array — the integration test posts every fixture against
    // one shared corpus, in array order, so load's Cr 333,000.00 to 3900 is already on the
    // ledger by the time this fixture runs. Re-positing it here as a `setup` entry would
    // double it — invariant 10's own db proof caught that mistake during development.
    expect: [
      D('3900', '333000.00', null, { lineMemo: 'clear opening balance equity' }),
      // ⭐ T-127 made 3100 party-requiring, and this fixture is where that bites hardest — in a
      // GOOD way. "Reclassify the opening balance into the owner's capital" begs the question the
      // narrative never asked: WHOSE? With three partners, an unattributed 3100 is precisely the
      // blended number the party exists to prevent, and the cutover is the worst moment to blend it.
      C('3100', '333000.00', { type: 'owner', id: 'owner:OWNER-01' }, { lineMemo: "reclassified to owner's capital" }),
    ],
    entryDate: '2027-01-01',
    trap: 'A LINGERING or FORCE-ZEROED residual on 3900 is never a formality to clear — it is a ' +
      'sign of an incomplete load, and it HALTS for investigation (ADR-005 amendment §"the ' +
      'discipline this makes MORE important, not less"). The temptation to plug a residual is ' +
      'higher here than in an automated load, precisely because these figures are typed by hand ' +
      'from a spreadsheet.',
  },
  // ---- T-398 S5a: franchise (inter-entity) sale. VAT lines are FENCED on Q5 (due 13 Nov): NO leg asserts a VAT line is absent. ----
  {
    id: 'trade_dispatch.franchise',
    sourceType: 'trade_order_dispatch',
    title: 'Franchise dispatch, seller — a real sale, identical to an outside buyer',
    narrative: '10 kg at P310 to Padre Garcia, another company; FIFO cost P250/kg. Shown as one entry; the code posts the sale and the cost as two.',
    input: { customerId: 'CUST-PG', quantity: '10.000', rate: '310.00', unitCost: '250.0000' },
    expect: [
      D('1210', '3100.00', { type: 'customer', id: 'customer:CUST-PG' }),
      C('4300', '3100.00', null),
      D('5100', '2500.00', null),
      C('1310', '2500.00', null),
    ],
    entryDate: '2026-12-01',
    trap: 'Byte-identical to an external sale; never the 1340/1250/2150 elimination.',
  },
  {
    id: 'trade_receipt.franchise',
    sourceType: 'stock_receipt',
    title: 'Franchise receipt, buyer — the stock arrives at the shipment rate',
    narrative: 'Padre Garcia receives 10 kg at the shipment rate of P310; posted in its own organisation.',
    input: { shipmentId: 'SHIP-1', receivedQuantity: '10.000', rate: '310.00' },
    expect: [D('1310', '3100.00', null), C('2120', '3100.00', null)],
    entryDate: '2026-12-02',
    trap: 'Valued at what was received times the shipment rate, never the dispatched quantity.',
  },
  {
    id: 'trade_receipt.franchise-bill',
    sourceType: 'stock_receipt_invoice',
    title: 'Franchise receipt, buyer — the shipment is the bill',
    narrative: 'Same transaction: a system supplier bill for the received value clears GRNI to accounts payable.',
    input: { shipmentId: 'SHIP-1', supplierId: 'SUP-COMMISSARY', billTotal: '3100.00' },
    expect: [
      D('2120', '3100.00', null),
      C('2110', '3100.00', { type: 'supplier', id: 'supplier:SUP-COMMISSARY' }),
    ],
    entryDate: '2026-12-02',
    trap: 'Never 2110 without the bill row; no 5450 variance line can arise.',
  },
  {
    id: 'trade_dispatch.franchise_transit_shortage',
    sourceType: 'trade_order_credit',
    title: 'Franchise transit shortage, seller — the credit note',
    narrative: 'Padre Garcia received 8 of 10 kg; the commissary credits the P620 gap and moves P500 cost from COGS to loss.',
    input: { customerId: 'CUST-PG', shippedQuantity: '10.000', receivedQuantity: '8.000', rate: '310.00', unitCost: '250.0000' },
    expect: [
      D('4950', '620.00', null),
      C('1210', '620.00', { type: 'customer', id: 'customer:CUST-PG' }),
      D('5300', '500.00', null),
      C('5100', '500.00', null),
    ],
    entryDate: '2026-12-03',
    trap: 'Not recordCustomerReturn (nothing comes back); not 5400 (a loss, not a count variance).',
  },
];

/** Every fixture id — used by the doc-parity test and to guard against an accidental
 * duplicate id here (which would make two fixtures silently collide in the corpus). */
export const WORKED_EXAMPLE_IDS: readonly string[] = WORKED_EXAMPLES.map((f) => f.id);
