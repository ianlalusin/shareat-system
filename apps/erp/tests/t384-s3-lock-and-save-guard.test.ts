/**
 * T-384 S3a - guards G7 (lock), G8 (submit label), G9 (positive controls). Spec:
 * docs/tasks/384-pos-link-tenders-and-width.md, S3a. Amendment A0 (L1, L4, L5), A4 (Q2 = a).
 *
 * Real TypeScript AST over `apps/erp/src/app/**` .tsx. Scope: non-GET `<form>` elements.
 *
 *  G7  A form with a hidden `id` / `*Id` input AND a control whose `defaultValue` / `defaultChecked`
 *      reads a record (`ident.x` or `ident?.x`) must be rendered through `<EditableRecord` (an ancestor
 *      JSX element), or its file must be in EXEMPT with a reason. A raw form is the edit-in-place
 *      shape A0 outlaws.
 *      Audit round: hidden names id / *Id / version / code / slug; defaults from ANY variable (destructured
 *      included); `src/components/**` is scanned as well as `src/app/**` (keys prefixed `components/`); a
 *      form inside the `extra={...}` prop of EditableRecord still counts.
 *  G8  Every submit label (`<button type="submit">`, a `<button>` with no type, `<input type=submit>`)
 *      and the LAST button of every non-GET form must be exactly "Save" / "Save draft", a COMMANDS
 *      verb (L5, each with a reason) or a TOGGLES pair. "Add ...", "Create ...", "Update" and
 *      "Save <noun>" fail.
 *  G9  Positive controls on literal fixtures, so neither guard can go blind.
 *
 * RATCHET. `editable-record-baseline.json` ({ "<file>": <count> }) and `submit-label-baseline.json`
 * are seeded by the ORCHESTRATOR from this guard's HEAD counts and lowered by the orchestrator only.
 * A file's count may never exceed its baseline, and a baseline entry above the real count is stale
 * (fails), so the ratchet only ever tightens. A missing baseline file means "empty": every finding
 * then fails, which is the right red until the orchestrator seeds it. Both end empty (S3b).
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { lowerCounts } from '../../../tests/helpers/census-write';

const APP_ROOT = resolve(__dirname, '..', 'src', 'app');
const COMPONENTS_ROOT = resolve(__dirname, '..', 'src', 'components');
const rel = (f: string) => relative(APP_ROOT, f).replace(/\\/g, '/');

/** Files whose raw record-bound form is deliberate. Each needs a reason. Empty at the end of S3b. */
const EXEMPT: Record<string, string> = {
  // T-752: the Knowledge documents table: Approve and Retire are one-click commands on a row (hidden id), the add/edit form is a single paste-and-save form for a text too large to lock behind Edit; not an edit-in-place record
  'settings/ai-hub/KnowledgeSection.tsx': 'T-752: row commands (approve, retire) with a hidden id, and one paste-and-save form for a large text; not an edit-in-place record',
  // T-678 (NEEDS BOSS APPROVAL, same precedent as money-transfers/RecordTransferForm.tsx and TillsSection): the record-advance and cash-repayment forms are ADD forms (hidden store, person and request ids; the only prefilled value is the default pay-from account), and the limits form is one small per-store settings block saved with one click and audited; none is an edit-in-place record.
  'salary-advances/page.tsx': 'T-678: add forms with hidden request ids, and a per-store limits block saved on its own; not an edit-in-place record',
  // T-693 (NEEDS BOSS APPROVAL, same precedent as salary-advances and TillsSection): the Licensees cards. Set a percentage, set the billing day and prepare a month's fee are three commands on one agreement, each with its own button and audited; rates and fees are append-only, so there is no record to lock behind Edit.
  'licensees/page.tsx': 'T-693: three commands on one agreement (new dated percentage, billing day, prepare a fee), append-only rows; not an edit-in-place record',
  // T-546 (BOSS approved): the Cash registers cards (T-582; were a table). One small settings block per cash register (its tablet; its paper and copies), each saved on its own with one click and audited; locking a block behind Edit would add a tap to a two-control setting.
  'admin/pos-tablets/TillsSection.tsx': 'T-546: per-cash-register settings blocks saved one at a time, not an edit-in-place record',
  // T-622 (BOSS approved 21 Nov 2026, same precedent as TillsSection): the Add / Change discount window. Change is already behind its own button and modal (T-448), the name is locked, and the only hidden id is the store; the prefilled value is the one preset being changed. The edit-in-place Change / Apply shape would add a tap to a one-value edit.
  // T-655 (approved by BOSS 29 Nov (PR #401 audit), same precedent as TillsSection): the Tables rows. Each active table is one row with its own Name box and Save, saved one table at a time and audited; the prefilled name is the live one, so a lock-then-Edit step would add a tap to a one-field save on every row.
  // T-667 S5 (pending BOSS approval, the same precedent as TillsSection and TablesSection): the Rename window on a tablet row. Opened by its own button, saves one tablet's name (the only hidden id is the tablet), audited; the prefilled name is the live one, so a lock-then-Edit step would add a tap to a one-box save.
  'settings/tablets/StoreCard.tsx': 'T-667 S5: one tablet name saved in its own window; not an edit-in-place record',
  'admin/pos-tablets/TablesSection.tsx': 'T-655: one table name saved per row, one at a time; not an edit-in-place record',
  // T-634: the T-627 ChargesSection entry is gone: the store section is now on/off switches (no record-bound form), and the org list uses EditableRecord.
  // T-754: the slicer-pay "Set a rate" window left this list: it no longer carries a record id (the rate is org-wide), so the form is not record-bound.
  // T-635 (BOSS approved 25 Nov 2026): the slicer pick and paid ticks on a DRAFT slice record, saved on their own with one click. A draft is still being composed, so the lock-then-Edit shape would add a tap to a two-control save.
  'inventory/production/[id]/page.tsx': 'T-635: the draft slicer and paid-line ticks, saved separately on an unposted draft; not an edit-in-place stored record',
  // T-193 S5: an add form (hidden request id and hidden month/agency inputs), not a record-bound edit-in-place form.
  'payroll/statutory-payments/new/page.tsx': 'T-193 S5: an add form with hidden id inputs, not record-bound',
  // T-785 (approved by BOSS, 24 Dec 2026): the goods add form; its hidden *Id is the per-view request id and its date default is today, not a record.
  'inventory/deliveries/NewDeliveryForm.tsx': 'T-785: an add form with a hidden request id, not record-bound',
  // DEF-778: an add form whose only hidden *Id is the per-render request id; its date default is a prop, not a record.
  'money-transfers/RecordTransferForm.tsx': 'DEF-778: an add form with a hidden request id, not record-bound',
  // T-785 WO-31 (approved by BOSS, 26 Dec 2026): the Return window records a NEW return; its hidden ids say which delivery line, and the Room default is a suggestion, not a stored value.
  'inventory/returns/page.tsx': 'T-785 WO-31: an add form for a new return; the preselected room is a suggestion, not an edit-in-place record',
  // T-584 (NEEDS BOSS APPROVAL): the issue form. Its hidden template / employee / store ids say WHAT to draft; the textarea default is the server-filled draft (or what the issuer typed), not a stored record's value. The edit-in-place shape A0 outlaws is the revise form, which IS an EditableRecord.
  // T-632 (NEEDS BOSS APPROVAL, same precedent as TillsSection): the flavour rows and the price dialog on "What this store sells". Each row or dialog saves one price and is audited; the prefilled price is the live one, shown so it can be changed, not an edit-in-place record.
  'menu/stores/[storeId]/page.tsx': 'T-632: per-flavour and per-price saves, one at a time; not an edit-in-place record',
  // T-797 (NEEDS BOSS APPROVAL, same precedent as the T-632 price dialog): the new-price window of a channel that is not on sale starts from the price it has; Save appends a new price.
  'prices/page.tsx': 'T-797: a new-price window that starts from a suggestion; it appends a price, not an edit-in-place record',
};

/**
 * L5 / Q2 = a (Ian; orchestrator ruling 2026-10-08). A COMMAND posts money, moves stock, changes a record's
 * status, or grants / revokes access, and keeps its own verb. Every key is an EXACT label as it appears in app/ (audit round: no prefix matching, so
 * "Post the opening balances" and a new "Post x" are judged separately). Plain data entry
 * (Save X, Set X, Add / Create / Record X on master data, Rename, Hire) is NOT here: it must say Save.
 */
// T-412: the destructive verbs (Void, Reverse, Delete, Write off, Revoke, End employment, Post separation, ...) are no longer
// `<button>` labels written in app/ - they are the `label=` prop of <ConfirmDestructive>, whose own submit button is the one
// control (apps/erp/tests/t412-destructive-census.test.ts is the guard for those). Their entries left this list with them.
const COMMANDS: Record<string, string> = {
  'Invite': 'T-759 (DEF-1065, bible row 591): an administrator makes an email login for a person and gets a set-password link to hand over (manage_users, rank rule; audited credential.linked + credential.invite_link_made). Not data entry.',
  'New link': 'T-759 (DEF-1065): a fresh set-password link for an invited login that has never been used (refused once the person has signed in; audited credential.invite_link_made). Not data entry.',
  'Reverse': 'T-705 (NEEDS BOSS APPROVAL): reverses that record with the exact opposite entry (reason required; refused while the loan stores day is booked on it; audited settlement_loan.dock_statement_reversed)',
  'Book charge': 'T-511 S7b (BOSS approved): books one platform charge that belongs to no sales day (money out for good); audited; the uploader rule is applied in the domain',
  'Book day': 'T-698 (Ian, 10 Dec 2026; BOSS rulings R1-R8): the modal of the Admin bypass on a channel-settlement day books it before the earlier days are decided; admin only (override_period_lock), only for a day that balances to exactly 0.00, with a written reason; audited settlement_day.booked_out_of_order',
  'Publish notice': 'T-659 S4 (NEEDS BOSS APPROVAL): publishes the face clock-in privacy notice as the next immutable version (staff then agree to that version before enrolment; earlier versions and consents are kept; admin only; audited attendance.face_notice_published)',
  'Mark seen': 'T-717 S1 (NEEDS BOSS APPROVAL): a person says they have seen one line of the daily review and accepts it for 30 days (the findings acknowledgement; it never changes the record). Not data entry.',
  'Record advance': 'T-678 (NEEDS BOSS APPROVAL; Ian, 5 Dec 2026: no approval step, the cashier or manager records it as the cash leaves): pays a colleague a salary advance from the till (money out of the drawer) and posts salary_advance.disbursement with its deduction agreement in one transaction; a double tap pays once; audited',
  'Record repayment': 'T-678 (NEEDS BOSS APPROVAL): a manager records a colleague paying an advance back in cash (Dr the account, Cr 1230; never above what is owed; audited salary_advance.repaid_cash)',
  'Deduct': 'T-660 amendment (NEEDS BOSS APPROVAL; Ian, 30 Nov 2026): a manager decides a short whole day within the store confirm threshold: the short minutes come off that day pay (an attendance adjustment, audited with who and when; refused in the domain without manage_attendance at the store). Its pair is Approve early out.',
  'Available again': 'T-654 S2 (NEEDS BOSS APPROVAL): puts one "sold out today" mark back on sale at a store (it ends a one-day mark early; audited menu.sold_out_cleared; refused in the domain unless the person sells at that store). Not data entry.',
  'Send': 'T-654 S1 (NEEDS BOSS APPROVAL): sends the typed reply to a customer on Facebook Messenger as the page (outward-facing and irreversible; refused in the domain after the 24-hour window; audited social_message.sent). Not data entry.',
  'Reached': 'T-654 S1 re-audit (NEEDS BOSS APPROVAL): a person records that a reply stuck "not confirmed" did reach the customer on Facebook (audited). Its pair "It did not reach Facebook" is a ConfirmDestructive.',
  'Mark done': 'T-654 S1 (NEEDS BOSS APPROVAL): moves an inbox conversation to done (a status change; a new customer message reopens it). The same button reads Reopen on a done conversation.',
  'Add flavour': 'T-653: adds one flavour to the one flavour list (a new row; audited menu_option_value_create)',
  'Rename': 'T-653: renames one flavour of the one flavour list (audited menu_option_value_edit)',
  'Bring back': 'T-653: brings a retired flavour back onto the flavour list (a status move; audited menu_option_value_edit)',
  'Start list': 'T-653: creates the org\'s one flavour list (audited menu_option_group_create); idempotent',
  'Use these': 'T-653: merges the per-item Flavours groups into the one list in one transaction, after the page showed the preview (audited menu.flavours_merged)',
  'Remove key': 'T-640 (BOSS approved 26 Nov 2026): deletes a stored AI provider key and, with it, that provider\'s models (a credential removed; audited ai_key.removed; super admin only, inside a "Remove this key" reveal)',
  'Test': 'T-640 (BOSS approved 26 Nov 2026): sends one tiny prompt with one tool to an AI provider with the stored key (spends a fraction of a centavo, counted against the monthly cap; logged in ai_calls)',
  'Switch on': 'T-640 (BOSS approved 26 Nov 2026): switches a tested AI model on (it then answers questions and spends money; audited ai_model.activated) or one store\'s AI features back on; super admin only',
  'Switch off': 'T-632 (NEEDS BOSS APPROVAL): withdraws every live price of one menu item at one store (a status change: history and past sales are kept; audited per row)',
  'Activate': 'T-612 (Ian, 19 Nov 2026): a manager or administrator switches a hired person account on (pending -> active) so they can sign in; audited account.activated; who may is decided in the domain',
  'Move': 'T-606 S4 (Ian, 18 Nov): reclasses a delivery platform channel balance to 1220 Channel receivable and switches the channel (money in the books; admin only; audited sales_channel.receivable_moved)',
  'Issue': 'T-584 (NEEDS BOSS APPROVAL): numbers a document and freezes its wording as version 1; audited; nothing can be edited in place afterwards',
  'Sign': 'T-584 (NEEDS BOSS APPROVAL): attaches the saved signature of the signer to a document version, only after that person types their own Employee ID and PIN; audited, wrong PINs capped',
  'Add register': 'T-546 (BOSS approved), T-582 rename: adds a cash register (a till in code; the receipt-number identity of a store); audited',
  'Take back': 'T-635 (BOSS approved 25 Nov 2026): withdraws that confirmation until the record is paid (a status change); audited production.slicing_unconfirmed',
  'Set tablet': 'T-546 (BOSS approved): chooses which paired tablet acts as a till, or none; audited',
  'Save printer': "T-546 (BOSS approved): sets the till's receipt paper and copies, which the tablet then prints with; audited",
  'Clear': "T-667 S5 (pending BOSS approval; the same command T-505 approved, now on the Tablets page's staff rows): lifts one person's manager-PIN lock after five wrong manager PINs (restores access); administrator only (manage_users), never for yourself; audited auth.approval_pin_cap_reset || also clears a held value / flag (an action)",
  'Clear name': "T-655 (approved by BOSS 29 Nov (PR #401 audit)): blanks one table's name so the tablet, kitchen slips and receipts show Stand N again (a one-button command; audited)",
  'Remove staff positions': 'T-451: explicit removal of legacy assignments for privileged roles; existing role and authorization stay intact',
  'View certificate': 'T-436: opens a leave certificate (one-time link, audited); a POST so the view is recorded',
  'Save percentage': 'T-693 (NEEDS BOSS APPROVAL; Ian, 10 Dec 2026: "gross monthly i must be able to set it like 3% of gross"): adds a new dated percentage for a licensee from the first of a month; earlier months keep theirs; audited licence.rate_set with the rate it replaces; manage_licensee_agreements',
  'Save day': 'T-693 (NEEDS BOSS APPROVAL): sets the day of the month (1 to 28) a licensee fee falls due; audited licence.billing_day_set; manage_licensee_agreements',
  // T-725 (NEEDS BOSS APPROVAL; Ian, 14 Dec 2026): the replay screen's one command. Copies what the old ERP holds into v2 through the domain as the system actor; idempotent, audited per day, refuses what v2 has no home for.
  'Turn on': 'T-732 S2 (NEEDS BOSS APPROVAL): the Verify old bills switch on /replay; it lets the replay actor verify a bill v1 shows verified (a status change that posts the bill expenses); audited replay.verify_old_bills_changed',
  'Check now': 'T-735 S2 (NEEDS BOSS APPROVAL): the Replay page reads the old ERP (read-only) and lists what changed there since the replay copied it; writes only the findings list, never a sales day, bill or ledger line',
  'Set aside': 'T-735 S2 (NEEDS BOSS APPROVAL): sets aside one finding about a v1 record deleted after it was copied, with a reason; the finding is only a report (nothing in v2 changes); audited replay.drift_dismissed',
  'Replay days': 'T-725 (NEEDS BOSS APPROVAL): runs the v1 replay over the range on the page; a command, not a record edit; every landed day is audited replay.sales_day_landed',
  'Prepare fee': 'T-693 (NEEDS BOSS APPROVAL; Ian, 10 Dec 2026): prepares the licensee fee of one month as a DRAFT (rate x gross of the verified days, no VAT); writes no ledger line; audited licence.fee_prepared; manage_licensee_agreements',
  'Show plan': 'T-694 (NEEDS BOSS APPROVAL; Ian, 10 Dec 2026): a dry run of the partner setup. Writes nothing and lists what Confirm would create and what already exists',
  'View sales': 'T-398 S6d: a read that writes an access-log row, like "View certificate"',
  'View stock': 'T-398 S6d: a read that writes an access-log row, like "View certificate"',
  'Cancel': 'T-436: withdraws a pending leave request',
  'Record agreement': 'T-519 S2 review fixes, 6 Nov 2026, NEEDS BOSS APPROVAL: records a signed charge-repayment agreement (lets payroll take pay); audited',
  'Cancel agreement': 'T-519 S2 review fixes, 6 Nov 2026, NEEDS BOSS APPROVAL: ends a charge-repayment agreement, inside a reveal that also asks for a reason; audited',
  'Request leave': 'T-436: files a pending leave request for approval',
  'Record absence': 'T-436: records a leave or absence day that already happened',
  'Add kind': 'T-436: adds a leave kind',
  'Delete draft': 'T-418: discards an unposted expense draft; one click, no PIN (Ian 16 Oct)',
  'Delete template': 'T-418: deletes a never-used recurring template; one click, no PIN (Ian 16 Oct)',
  'Restore recipe': 'moves a status (T-413)',
  'Save recipe': 'T-413: label pinned by the T-413 screen tests; it saves a recipe (planner to rule: Save vs Save recipe)',
  'Record payment': 'books money out for good (Q2)',
  'Record transfer': 'moves money between accounts',
  'Record draw': 'books an owner draw',
  'Record contribution': 'books an owner contribution',
  'Record drawing': 'books an owner drawing',
  'Record loan': 'books a loan',
  'Record obligation': 'books a liability',
  'Record prepaid': 'books a prepayment',
  'Record handover': 'books a cash handover',
  'Record': 'books a payout (cash-requests); T-705 (NEEDS BOSS APPROVAL): also records the rest of a loan payment taken from another stores payout (computed amount, audited)',
  'Post': 'posts to the ledger',
  'Credit note': 'T-398 S5e: posts the franchise shortage credit note',
  'Post correction': 'posts to the ledger',
  'Post payouts': 'posts to the ledger',
  'Post payslips': 'posts to the ledger',
  'Value count': 'writes the generated opening inventory entry (T-390 S5)',
  'Post settlement': 'posts to the ledger',
  'Pay': 'books a payment',
  'Clear cap': 'lifts an administrator-PIN cap early (T-416, audited)',
  'Reopen PIN sign-in': 'lets PIN sign-in back in at a stopped store (T-395 S2, audited)',
  'Check file': 'T-502 S4: reads an uploaded CSV and shows what an import would do; writes nothing',
  'Upload': 'T-511 S4: reads the chosen Grab / Foodpanda settlement files and stages them for review; nothing is booked (audited)',
  'Create items': 'T-502 S4: creates the previewed items and other names in one transaction (admin, audited)',
  'Add directly': 'creates an item with no approval, bypassing the request flow (items page)',
  'Charge': 'books a charge',
  'Refund': 'books a refund',
  'Distribute': 'distributes money',
  'Recognise income': 'books income',
  'Book it': 'books a posting',
  'Transfer': 'moves stock',
  'Receive': 'receives stock',
  'Dispatch': 'dispatches stock',
  'Return': 'returns stock or goods',
  'Approve': "moves a status (also T-660: approve an early out so the day is paid in full; T-511 S7b: approve a settlement day and book its payout) || [Approve early out] T-660 amendment (NEEDS BOSS APPROVAL; Ian, 30 Nov 2026): a manager approves an early out on a short whole day within the store confirm threshold, so the day is paid in full (an attendance adjustment, audited; refused in the domain without manage_attendance at the store). Its pair is Deduct. || [Approve and book] T-511 S7b (BOSS approved): approves one settlement day and books its payout (money in the books); audited; the uploader rule and the blockers are re-checked in the domain",
  'Approve &amp; post': 'moves a status',
  'Accept': "moves a status || [Accept for now] moves a status",
  'Reject': 'moves a status',
  // 5 Nov 2026 (BOSS-approved, T-511 S5b): puts a rejected settlement day back to waiting for a decision (administrator only, audited); books nothing.
  'Reopen day': 'moves a status',
  'Decline': 'moves a status',
  'Refuse': 'moves a status',
  'Decide': 'moves a status',
  'Defer': 'moves a status',
  'Verify': "moves a status || [Verify &mdash; all four must be checked] moves a status",
  'Verify &amp; post': 'moves a status',
  'Void': 'voids a document',
  'Cancel count': 'moves a status',
  'Unlock': 'unlocks a locked opening count',
  'Close': 'moves a status',
  'Close shift': 'moves a status',
  'Confirm term': 'confirms a status change',
  'Mark ready': 'moves a status',
  'Propose': 'moves a status',
  'Submit': 'moves a status',
  'Submit request': 'moves a status',
  'Submit to': 'moves a status',
  'Resolve': 'moves a status',
  'Dispute': 'moves a status',
  'Override': 'overrides a verified day',
  'Review': 'moves a status',
  'Add store': 'opening a store is a status change',
  'Add items': 'T-730 S3 (NEEDS BOSS APPROVAL): moves the ticked a la carte items into this category in one transaction (a batch category change, not a record edit)',
  'Create month': 'creates a period',
  'Make default': 'changes which record is default',
  'Discard': 'discards a record',
  'Remove': 'removes a link or cap',
  'Release': 'releases money held',
  'Withdraw': 'withdraws a request',
  'Link': 'links records',
  'Pair': 'pairs a device',
  'Enrol card': 'grants a credential',
  'Enrol fingerprint': 'grants a credential',
  'Import': 'imports sales',
  'Re-import': 'imports sales',
  'Record closing': 'books a till count',
  'Record expense': 'books an expense',
  'Open count': 'opens a count',
  'Open shift': 'opens a shift',
  'Settle': 'settles a balance',
  'Done': "T-667 S3 (Ian's mockup approves this word): sets THIS browser up as the store's tablet and signs the manager out (a command that moves a device's status, not data entry)",
  // 2026-10-09 T-384 sweep fallout: 'Link store' removed (no button carries it any more). Added per A5/A6:
  'Copy all': 'T-690: fans one position defaults out to every store (a bulk write, not a record edit)',
  'Copy': 'copies a record into a new one',
  'Add': 'admin/users/[personId]: grants access',
  'Log invoice': 'books a supplier invoice',
  'Confirm': "confirms a customer owed nothing on a date (a posting); also T-533 S1: confirms a store switch between the old and the new POS (admin only; audited pos.store_mode_set) || [Confirm and switch] T-533 S1, BOSS approved 15 Nov 2026: switches a store between the old and the new POS (decides where its sales days come from; admin or super-admin only; audited pos.store_mode_set) || [Confirm this slicing] T-635 (BOSS approved 25 Nov 2026): a second staff member confirms a slice record, which releases it to be paid with payroll (money out later); audited production.slicing_confirmed; the not-the-slicer rule is applied in the domain || [Confirm and set up] T-694 (NEEDS BOSS APPROVAL; Ian, 10 Dec 2026): creates (or finishes) a franchise or licensee company from the form after the plan was shown; super admin only; audited onboard.licensee / onboard.franchise / onboard.partner_resumed || [I confirm this is done] confirms a cutover step",
  'Confirm change': 'confirms a status change',
  'Create rooms': 'provisions rooms (a one-shot setup action)',
  'Keep this': 'T-690 items/page: a permanent item merge (one radio choice of the pair, then this button)',
  'Not duplicates': 'T-443: records that a look-alike pair are different products, so the panel stops suggesting a merge',
  'Undo': 'T-443: removes a dismissal, so the look-alike pair is suggested again',
  'Request item': 'files a request (moves a status)',
  'Mark duplicate': 'closes a menu item request as a duplicate (moves a status)',
  'Assign role': 'grants access',
  'Cancel order': 'moves a status',
  'Issue PIN': 'issues a credential',
  'Set up': 'issues a device credential (attendance terminals; full name Set up terminal is the hover title)',
  'Reinstate': 'moves a status',
  // T-434 staff photo/signature (managers only; bible rows 353/355)
  'Remove signature': 'T-434 staff photo/signature (managers only; bible rows 353/355): removes the signature',
};
/** Forms that only navigate, filter, preview or retry. Not data entry, so G8 does not judge them (ruling 2). */
const NAVIGATION = new Set(['Show', 'Search', 'Filter', 'Go', 'Refresh', 'Preview', 'Check POS', 'Retry']);
/** Q1 (A4): sign-in, setup and the clock kiosk are out of the lock-and-edit sweep. */
const OUT_OF_SCOPE = ['sign-in/', 'setup/', 'clock/', 'stockroom/']; // T-785: the stockroom phone is a sign-in and a kiosk, like sign-in and clock
/** Toggle pairs (state flips; either label is the verb of the next state). */
const TOGGLES: ReadonlyArray<readonly string[]> = [
  ['On', 'Off'],
  ['Retire', 'Restore'],
  ['Deactivate', 'Reactivate'],
  ['Pause', 'Resume'],
];
const TOGGLE_WORDS = new Set(TOGGLES.flat());
const SAVE_OK = new Set(['Save', 'Save draft']);

interface Finding {
  file: string;
  line: number;
  detail: string;
}

function parse(source: string, file: string) {
  return ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}
function opening(n: ts.Node): ts.JsxOpeningLikeElement | undefined {
  if (ts.isJsxElement(n)) return n.openingElement;
  if (ts.isJsxSelfClosingElement(n)) return n;
  return undefined;
}
const tagName = (n: ts.JsxOpeningLikeElement) => n.tagName.getText();
function attr(n: ts.JsxOpeningLikeElement, name: string): ts.JsxAttribute | undefined {
  return n.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === name);
}
function attrString(n: ts.JsxOpeningLikeElement, name: string): string | undefined {
  const a = attr(n, name);
  if (!a) return undefined;
  if (!a.initializer) return '';
  if (ts.isStringLiteral(a.initializer)) return a.initializer.text;
  if (ts.isJsxExpression(a.initializer) && a.initializer.expression) {
    const e = a.initializer.expression;
    if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
  }
  return undefined;
}
/**
 * T-387 S8: the kit renders the native controls these guards look for. `<Input>`/`<Select>`/`<Textarea>`
 * are an input/select/textarea; `<Button>` and `<SubmitButton>` are a button. Read them as the native tag,
 * or the sweep onto the kit would silently blind G7/G8 (the counts "fall" because the guard stopped seeing
 * the controls, not because the forms changed). A kit `<Button>` with no `type` renders type="button"
 * (Button.tsx), unlike a native button's implicit submit; `<SubmitButton>` is always a submit.
 */
const KIT_NATIVE: Record<string, string> = { Input: 'input', Select: 'select', Textarea: 'textarea', Button: 'button', SubmitButton: 'button' };
function nativeTag(o: ts.JsxOpeningElement | ts.JsxSelfClosingElement): string {
  const t = tagName(o);
  return KIT_NATIVE[t] ?? t;
}
function buttonType(o: ts.JsxOpeningElement | ts.JsxSelfClosingElement): string | undefined {
  const t = tagName(o);
  if (t === 'SubmitButton') return 'submit';
  if (t === 'Button') return attrString(o, 'type') ?? 'button';
  return attrString(o, 'type') ?? (t === 'button' ? 'submit' : undefined);
}
function allJsx(sf: ts.SourceFile): ts.Node[] {
  const out: ts.Node[] = [];
  const visit = (n: ts.Node) => {
    if (opening(n)) out.push(n);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}
const lineOf = (sf: ts.SourceFile, n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
/**
 * Is `n` rendered through `<tag>`? A form passed in the `extra={...}` prop of EditableRecord is NOT: extra
 * is outside the locked fieldset, so a raw record form hiding there must still count (audit round).
 */
function inside(n: ts.Node, tag: string): boolean {
  let viaExtra = false;
  for (let p = n.parent; p; p = p.parent) {
    if (ts.isJsxAttribute(p) && p.name.getText() === 'extra') viaExtra = true;
    const o = opening(p);
    if (o && tagName(o) === tag) return !viaExtra;
  }
  return false;
}
/**
 * T-440 S1 (A3 / T-S1-16): a form is the native `<form>` OR the `<CheckedForm>` that renders one. Without this, every add form
 * converted to CheckedForm would leave G7 and G8 (the guards would see no form and the counts would "fall" for the wrong reason).
 */
const FORM_TAGS: ReadonlySet<string> = new Set(['form', 'CheckedForm']);
function isNonGetForm(n: ts.Node): boolean {
  const o = opening(n);
  if (!o || !FORM_TAGS.has(tagName(o))) return false;
  return (attrString(o, 'method') ?? 'post').toLowerCase() !== 'get';
}
function descendants(n: ts.Node, pred: (x: ts.Node) => boolean): ts.Node[] {
  const out: ts.Node[] = [];
  const v = (x: ts.Node) => {
    if (pred(x)) out.push(x);
    ts.forEachChild(x, v);
  };
  ts.forEachChild(n, v);
  return out;
}
/**
 * Does a default read a variable: `row.name`, `link?.name`, or a destructured `name` / `name ?? ''`? Any
 * identifier that is not a property name (and not `undefined`) counts; pure literals do not.
 */
function readsRecord(e: ts.Node): boolean {
  let hit = false;
  const v = (x: ts.Node) => {
    if (ts.isIdentifier(x) && x.text !== 'undefined' && !(x.parent && ts.isPropertyAccessExpression(x.parent) && x.parent.name === x)) hit = true;
    ts.forEachChild(x, v);
  };
  v(e);
  return hit;
}

/** G7 over one source. EXEMPT is applied by the caller, not here. */
function lockFindings(source: string, file: string): Finding[] {
  const sf = parse(source, file);
  const out: Finding[] = [];
  for (const form of allJsx(sf).filter(isNonGetForm)) {
    if (inside(form, 'EditableRecord')) continue;
    const kids = descendants(form, (x) => !!opening(x));
    const hasHiddenId = kids.some((k) => {
      const o = opening(k)!;
      if (nativeTag(o) !== 'input' || attrString(o, 'type') !== 'hidden') return false;
      const nm = attrString(o, 'name');
      // T-771 S4: the create forms' hidden `storeId` = `value={storeId}` is the page's top-bar store (context), not a record id. `value={store.id}` / `s.id` stay guarded.
      if (nm === 'storeId' && isBareIdentifier(attr(o, 'value'), 'storeId')) return false;
      return nm !== undefined && /^(id|version|code|slug)$|Id$/.test(nm);
    });
    if (!hasHiddenId) continue;
    const bound = kids.some((k) => {
      const o = opening(k)!;
      if (!['input', 'select', 'textarea'].includes(nativeTag(o))) return false;
      return ['defaultValue', 'defaultChecked'].some((a) => {
        const at = attr(o, a);
        return !!at?.initializer && ts.isJsxExpression(at.initializer) && !!at.initializer.expression && readsRecord(at.initializer.expression);
      });
    });
    if (bound) out.push({ file, line: lineOf(sf, form), detail: 'raw record-bound form (not inside <EditableRecord>)' });
  }
  return out;
}

const lit = (x: ts.Expression): string | undefined =>
  ts.isStringLiteral(x) || ts.isNoSubstitutionTemplateLiteral(x)
    ? x.text
    : ts.isConditionalExpression(x)
      ? [lit(x.whenFalse), lit(x.whenTrue)].find((t) => t !== undefined && !t.endsWith('\u2026'))
      : undefined;

/** The text a button shows. A `a ? 'X' : 'Y'` child contributes its first literal branch (the idle label). */
function buttonLabel(el: ts.Node): string | undefined {
  if (ts.isJsxSelfClosingElement(el)) return attrString(el, 'value');
  if (!ts.isJsxElement(el)) return undefined;
  let s = '';
  for (const c of el.children) {
    if (ts.isJsxText(c)) s += c.text;
    else if (ts.isJsxExpression(c) && c.expression) s += lit(c.expression) ?? '';
  }
  return s.replace(/\s+/g, ' ').trim();
}
function isCommand(label: string, commands: Record<string, string>): boolean {
  return Object.prototype.hasOwnProperty.call(commands, label);
}
function labelAllowed(label: string, commands: Record<string, string>): boolean {
  return SAVE_OK.has(label) || NAVIGATION.has(label) || TOGGLE_WORDS.has(label) || isCommand(label, commands);
}
/** Buttons G8 looked at: the label it judged, or a DYNAMIC button whose text is not a literal (`{label}`). */
interface LabelScan {
  judged: Array<{ label: string; line: number }>;
  dynamic: Array<{ line: number }>;
}
function labelScan(source: string, file: string): LabelScan {
  const sf = parse(source, file);
  const out: LabelScan = { judged: [], dynamic: [] };
  if (OUT_OF_SCOPE.some((d) => file.startsWith(d))) return out;
  for (const form of allJsx(sf).filter(isNonGetForm)) {
    const btns = descendants(form, (x) => {
      const o = opening(x);
      if (!o) return false;
      if (nativeTag(o) === 'button') return true;
      return nativeTag(o) === 'input' && attrString(o, 'type') === 'submit';
    });
    const picked = new Set<ts.Node>();
    for (const b of btns) {
      const o = opening(b);
      if (!o) continue;
      const type = buttonType(o);
      if (type === 'submit') picked.add(b);
    }
    const lastBtn = btns[btns.length - 1];
    if (lastBtn) picked.add(lastBtn);
    for (const b of picked) {
      const label = buttonLabel(b);
      const line = lineOf(sf, b);
      if (label) out.judged.push({ label, line });
      else if (ts.isJsxElement(b) && b.children.some((c) => ts.isJsxExpression(c) && c.expression)) out.dynamic.push({ line });
    }
  }
  return out;
}
/** G8 over one source. */
function labelFindings(source: string, file: string, commands: Record<string, string> = COMMANDS): Finding[] {
  return labelScan(source, file)
    .judged.filter((j) => !labelAllowed(j.label, commands))
    .map((j) => ({ file, line: j.line, detail: `submit label "${j.label}"` }));
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (full.endsWith('.tsx')) out.push(full);
  }
  return out;
}
function scan(fn: (src: string, file: string) => Finding[], withComponents = false): Finding[] {
  const app = walk(APP_ROOT).flatMap((f) => fn(readFileSync(f, 'utf8'), rel(f)));
  if (!withComponents) return app;
  // src/components/** too (audit round): shared components can hide a raw record form. Keys are prefixed.
  const comp = walk(COMPONENTS_ROOT).flatMap((f) =>
    fn(readFileSync(f, 'utf8'), 'components/' + relative(COMPONENTS_ROOT, f).replace(/\\/g, '/')),
  );
  return [...app, ...comp];
}
function counts(fs: Finding[]): Record<string, number> {
  const m: Record<string, number> = {};
  for (const f of fs) m[f.file] = (m[f.file] ?? 0) + 1;
  return m;
}
function baseline(name: string): Record<string, number> {
  const p = resolve(__dirname, name);
  if (!existsSync(p)) return {};
  const j = JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(j).filter(([k]) => !k.startsWith('_'))) as Record<string, number>;
}
/** `value={name}`: a JSX expression that is exactly the bare identifier `name` (no member access, no `??`). */
function isBareIdentifier(a: ts.JsxAttribute | undefined, name: string): boolean {
  const i = a?.initializer;
  return !!i && ts.isJsxExpression(i) && !!i.expression && ts.isIdentifier(i.expression) && i.expression.text === name;
}
function ratchet(actual: Record<string, number>, base: Record<string, number>): string[] {
  const errs: string[] = [];
  for (const [f, n] of Object.entries(actual)) if (n > (base[f] ?? 0)) errs.push(`${f}: ${n} finding(s), baseline ${base[f] ?? 0}`);
  for (const [f, n] of Object.entries(base)) if (n > (actual[f] ?? 0)) errs.push(`${f}: baseline ${n} is stale, actual ${actual[f] ?? 0} (lower it)`);
  return errs;
}

describe('G7: record-bound forms are rendered through <EditableRecord>', () => {
  it('no raw record-bound form beyond the baseline (ends empty)', () => {
    const found = scan(lockFindings, true).filter((f) => !(f.file in EXEMPT));
    lowerCounts(resolve(__dirname, 'editable-record-baseline.json'), counts(found));
    expect(ratchet(counts(found), baseline('editable-record-baseline.json'))).toEqual([]);
  });
  it('EXEMPT has no stale entry (each exempt file still has a raw form) and every entry has a reason', () => {
    const live = new Set(scan(lockFindings, true).map((f) => f.file));
    expect(Object.keys(EXEMPT).filter((f) => !live.has(f))).toEqual([]);
    expect(Object.entries(EXEMPT).filter(([, why]) => !why.trim())).toEqual([]);
  });
});

describe('G8: submit labels are Save / Save draft / a COMMANDS verb / a toggle', () => {
  it('no other label beyond the baseline (ends empty)', () => {
    lowerCounts(resolve(__dirname, 'submit-label-baseline.json'), counts(scan((s, f) => labelFindings(s, f))));
    expect(ratchet(counts(scan((s, f) => labelFindings(s, f))), baseline('submit-label-baseline.json'))).toEqual([]);
  });
  it('COMMANDS: every entry has a reason and still appears as a button label in app/ (no stale verb)', () => {
    expect(Object.entries(COMMANDS).filter(([, why]) => !why.trim())).toEqual([]);
    const seen = new Set<string>();
    for (const f of walk(APP_ROOT)) {
      const sf = parse(readFileSync(f, 'utf8'), rel(f));
      for (const n of allJsx(sf)) {
        const o = opening(n)!;
        if (nativeTag(o) === 'button') {
          const l = buttonLabel(n);
          if (l) seen.add(l);
        }
      }
    }
    const unseen = Object.keys(COMMANDS).filter((k) => ![...seen].some((l) => isCommand(l, { [k]: '' })));
    expect(unseen).toEqual([]);
  });
});

/** Buttons whose text is not a literal (`{label}`), per file. Pinned so a new one is a decision, not silence. */
const DYNAMIC_BUTTONS: Record<string, number> = {
  'expenses/recurring/page.tsx': 1,
  // T-640 (BOSS approved 26 Nov 2026): the Move earlier / Move later buttons of the AI model order share one MoveForm that takes the label as a prop. T-642: MoveForm moved with the numbered cards into FallbackOrder.tsx.
  'settings/ai-hub/FallbackOrder.tsx': 1,
  // T-695: the reset window's primary button says how many it will reset ("Reset 3 permissions"), once per form (the person form and the job form are two literal forms for the live-check guard).
  'admin/permissions/ResetModal.tsx': 2,
};
describe('G8b: dynamic-label buttons are an explicit list', () => {
  it('equals DYNAMIC_BUTTONS', () => {
    const actual: Record<string, number> = {};
    for (const f of walk(APP_ROOT)) {
      const n = labelScan(readFileSync(f, 'utf8'), rel(f)).dynamic.length;
      if (n) actual[rel(f)] = n;
    }
    expect(actual).toEqual(DYNAMIC_BUTTONS);
  });
});

describe('T-S1-16 (T-440 A3): CheckedForm counts as a form, so the guards stay sighted (mutant: tag list reverted to form only)', () => {
  const F = 'app/x/page.tsx';
  const checked = (label: string) =>
    `export default function P() { return (<CheckedForm rules={R} action={act}><input name="name" /><button type="submit">${label}</button></CheckedForm>); }`;
  const checkedKit = (label: string) =>
    `export default function P() { return (<CheckedForm rules={R} action={act}><Input name="name" /><SubmitButton>${label}</SubmitButton></CheckedForm>); }`;
  const checkedRecord = `export default function P({ row }: any) { return (
    <CheckedForm rules={R} action={act}>
      <input type="hidden" name="id" value={row.id} />
      <input name="name" defaultValue={row.name} />
      <button type="submit">Save</button>
    </CheckedForm>); }`;

  it('G8: a <CheckedForm> ending in "Save item" is flagged, like a <form> would be; "Save" and "Save draft" pass', () => {
    expect(labelFindings(checked('Save item'), F).map((f) => f.detail)).toEqual(['submit label "Save item"']);
    expect(labelFindings(checkedKit('Save item'), F).map((f) => f.detail)).toEqual(['submit label "Save item"']);
    for (const ok of ['Save', 'Save draft']) expect(labelFindings(checked(ok), F), ok).toEqual([]);
  });
  it('G8: the LAST button of a <CheckedForm> is judged even without type="submit", and a COMMANDS verb still passes', () => {
    const lastBtn = `export default function P() { return (<CheckedForm rules={R} action={act}><button>Add room</button></CheckedForm>); }`;
    expect(labelFindings(lastBtn, F)).toHaveLength(1);
    expect(labelFindings(checked('Record payment'), F)).toEqual([]);
  });
  it('G7: a raw record-bound <CheckedForm> (hidden id + a default read from a record) is flagged; inside <EditableRecord> it is not', () => {
    expect(lockFindings(checkedRecord, F)).toHaveLength(1);
    const wrapped = `export default function P({ row }: any) { return (
      <EditableRecord action={act} label="x" hidden={{ id: row.id }}>
        <CheckedForm rules={R} action={act}>
          <input type="hidden" name="id" value={row.id} />
          <input name="name" defaultValue={row.name} />
        </CheckedForm>
      </EditableRecord>); }`;
    expect(lockFindings(wrapped, F)).toEqual([]);
  });
  it('an unbound add <CheckedForm> is not a G7 finding; a GET CheckedForm is not a form for G8', () => {
    expect(lockFindings(checked('Save'), F)).toEqual([]);
    expect(labelFindings(checked('Save item').replace('<CheckedForm rules={R}', '<CheckedForm method="get" rules={R}'), F)).toEqual([]);
  });
  it('the live scan really contains a <CheckedForm> once the pilots are converted (the guard is exercised on real source, not only fixtures)', () => {
    const seen = scan((src, f) => (/<CheckedForm\b/.test(src) ? [{ file: f, line: 1, detail: 'uses CheckedForm' }] : []), true);
    expect(seen.map((x) => x.file)).toContain('ap/suppliers/page.tsx');
  });
});

describe('G9: positive controls on literal fixtures', () => {
  const rawForm = `export default function P({ row }: any) { return (
    <form action={act}>
      <input type="hidden" name="id" value={row.id} />
      <input name="name" defaultValue={row.name} />
      <button type="submit">Save</button>
    </form>); }`;
  const wrapped = `export default function P({ row }: any) { return (
    <EditableRecord action={act} label="x" hidden={{ id: row.id }}>
      <form action={act}>
        <input type="hidden" name="id" value={row.id} />
        <input name="name" defaultValue={row.name} />
      </form>
    </EditableRecord>); }`;
  const addForm = (label: string) =>
    `export default function P() { return (<form action={act}><input name="name" /><button type="submit">${label}</button></form>); }`;
  const F = 'app/x/page.tsx';

  it('a bare record-bound form is flagged by G7', () => {
    expect(lockFindings(rawForm, F)).toHaveLength(1);
  });
  it('the same form inside <EditableRecord passes G7', () => {
    expect(lockFindings(wrapped, F)).toEqual([]);
  });
  it('a GET form and an unbound add form are not G7 findings', () => {
    expect(lockFindings(rawForm.replace('<form action={act}>', '<form method="get">'), F)).toEqual([]);
    expect(lockFindings(addForm('Save'), F)).toEqual([]);
  });
  it('a submit reading "Add tender" is flagged by G8; so are "Create", "Update", "Save tender"', () => {
    for (const l of ['Add tender', 'Create', 'Update', 'Save tender']) {
      expect(labelFindings(addForm(l), F).map((f) => f.detail)).toEqual([`submit label "${l}"`]);
    }
  });
  it('"Save" and "Save draft" pass G8', () => {
    expect(labelFindings(addForm('Save'), F)).toEqual([]);
    expect(labelFindings(addForm('Save draft'), F)).toEqual([]);
  });
  it('"Record payment" passes G8 only while it is in COMMANDS', () => {
    expect(labelFindings(addForm('Record payment'), F)).toEqual([]);
    const without = { ...COMMANDS };
    delete without['Record payment'];
    expect(labelFindings(addForm('Record payment'), F, without)).toHaveLength(1);
  });
  it('a toggle label passes; the LAST button of a form is judged even without type="submit"', () => {
    expect(labelFindings(addForm('Retire'), F)).toEqual([]);
    const lastBtn = `export default function P() { return (<form action={act}><button>Add room</button></form>); }`;
    expect(labelFindings(lastBtn, F)).toHaveLength(1);
  });
  it('G7: a version / code / slug hidden field makes a record form (audit round)', () => {
    for (const n of ['version', 'code', 'slug']) {
      const src = rawForm.replace('name="id"', `name="${n}"`);
      expect(lockFindings(src, F), n).toHaveLength(1);
    }
  });
  it('G7: defaults from a destructured variable count, literal defaults do not', () => {
    const destructured = `export default function P({ name }: any) { return (<form action={act}><input type="hidden" name="storeId" value="s" /><input name="n" defaultValue={name ?? ''} /></form>); }`;
    expect(lockFindings(destructured, F)).toHaveLength(1);
    const literal = destructured.replace("defaultValue={name ?? ''}", 'defaultValue="x"');
    expect(lockFindings(literal, F)).toEqual([]);
  });
  it('G7: a hidden storeId with value={storeId} (the top-bar store) is not a record id; value={store.id} still is', () => {
    const f = (value: string) => `export default function P({ store, storeId }: any) { return (<form action={act}><input type="hidden" name="storeId" value={${value}} /><input name="n" defaultValue={today()} /></form>); }`;
    expect(lockFindings(f('storeId'), F)).toEqual([]);
    expect(lockFindings(f('store.id'), F)).toHaveLength(1);
    expect(lockFindings(f('storeId ?? ""'), F)).toHaveLength(1);
  });
  it('G7: a raw record form inside the extra={...} prop of EditableRecord still counts', () => {
    const inExtra = `export default function P({ row }: any) { return (
      <EditableRecord action={act} label="x" hidden={{ id: row.id }} extra={
        <form action={act}><input type="hidden" name="id" value={row.id} /><input name="n" defaultValue={row.n} /></form>
      }><input name="n" defaultValue={row.n} /></EditableRecord>); }`;
    expect(lockFindings(inExtra, F)).toHaveLength(1);
  });
  it('G7: src/components/** is part of the scan (keys are prefixed)', () => {
    const seen: string[] = [];
    scan((_s, f) => (seen.push(f), []), true);
    expect(seen.some((f) => f.startsWith('components/ui/'))).toBe(true);
    expect(seen.some((f) => f.startsWith('settings/'))).toBe(true);
  });
  it('G8: a dynamic `{label}` button is reported, not skipped', () => {
    const dyn = `export default function P({ label }: any) { return (<form action={act}><button type="submit">{label}</button></form>); }`;
    const sc = labelScan(dyn, F);
    expect(sc.judged).toEqual([]);
    expect(sc.dynamic).toHaveLength(1);
  });
  it('a stale entry is detected by the live-set comparison (detector shape on literals)', () => {
    const live = new Set(lockFindings(rawForm, F).map((f) => f.file));
    expect(['app/gone/page.tsx'].filter((f) => !live.has(f))).toEqual(['app/gone/page.tsx']);
    expect([F].filter((f) => !live.has(f))).toEqual([]);
  });
});

/** Report helper for the orchestrator: set T384_REPORT=1 to print the per-file counts that seed the baselines. */
describe.skipIf(!process.env.T384_REPORT)('report', () => {
  it('prints counts', () => {
    const g7 = scan(lockFindings, true);
    const g8 = scan((s, f) => labelFindings(s, f));
    console.log('G7 total', g7.length, 'files', Object.keys(counts(g7)).length, JSON.stringify(counts(g7)));
    console.log('G8 total', g8.length, 'files', Object.keys(counts(g8)).length, JSON.stringify(counts(g8)));
    const byLabel: Record<string, number> = {};
    for (const f of g8) byLabel[f.detail] = (byLabel[f.detail] ?? 0) + 1;
    console.log('G8 labels', JSON.stringify(byLabel));
    if (process.env.T384_LABELS) {
      const fs = require('node:fs');
      const all: Record<string, string[]> = {};
      const dyn: string[] = [];
      for (const f of walk(APP_ROOT)) {
        const sc = labelScan(readFileSync(f, 'utf8'), rel(f));
        for (const j of sc.judged) (all[j.label] ??= []).push(rel(f) + ':' + j.line);
        for (const d of sc.dynamic) dyn.push(rel(f) + ':' + d.line);
      }
      fs.writeFileSync(process.env.T384_LABELS, JSON.stringify({ all, dyn }, null, 1));
    }
    if (process.env.T384_DUMP) {
      const fs = require('node:fs');
      fs.writeFileSync(process.env.T384_DUMP, JSON.stringify({ g7: counts(g7), g8: counts(g8), g8Detail: g8.map((f) => `${f.detail} @ ${f.file}:${f.line}`) }, null, 1));
    }
  });
});
