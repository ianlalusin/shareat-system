# T-740 — Reason goes inside the confirm modal; the form summary names the field and the button

Status: SPEC (BOSS, 17 Dec 2026). Source: Ian, 17 Dec, on /channel-settlements (screenshot: every row carries a
"Reason…" box, a red * and "To save, fix the field marked above." beside a Void button; the table is tall; the page bottom is blank).

Ian's words: "hide reason input box it is only needed when voiding is initiated so move it to a confirm void modal called by
void button. the text at the end To save, fix the field marked above is not helpful at all it does not tell the user which one
to fix exactly and there is no save button that is disabled, fix that and make that table compact. once logic is understood
apply to whole app."

## Rules
R1. **No reason box on the page.** A destructive action that needs a reason (void, cancel, reverse, reject, write off…) shows only
    its button (ConfirmDestructive, 1-2 word face). Pressing it opens a **modal** (the house dialog, square corners,
    `--erp-dialog-pad`) that says what will happen, holds the required **Reason** box (and the PIN / retype field when the tier
    needs one), and the real submit button. Cancel closes it; nothing is sent.
R2. **One component.** ConfirmDestructive gains an optional `reason` prop (field name, rule, label default "Reason"). When set, the
    reason input renders inside the modal and is submitted with the form, under the same field name the server already reads.
    Server actions do not change. The reason's validation (required, length) shows inside the modal, next to the box.
R3. **The confirm step becomes a modal for every tier**, not an inline panel that grows the table cell. Focus moves in, Tab is
    trapped, Escape closes, focus returns to the button (same contract as the customer app's use-sheet-a11y, built in ERP's own
    dialog component if it has one).
R4. **The summary names the field and the button.** check-state.ts / CheckSummary: instead of "To save, fix the field marked
    above." say "To <button word>, fill in <Field label>." (one field) or "To <button word>, fix: Reason, Amount." (several).
    <button word> is the form's submit label lower-cased (Save, Void, Post…), never "save" when the button says something else.
    A field with only an sr-only label still has a name for this sentence (pass it). The summary shows ONLY where a submit button
    is actually disabled by it; if no button is disabled, no summary.
R5. **Sweep the whole app.** Every page that puts a reason/notes input beside a destructive button (grep `Reason…`, `<Field` with a
    `reason` rule next to `ConfirmDestructive`; 42 files reference a reason input) moves to R1-R2. List every file changed in the
    PR body. A page whose reason box is a real form field (not tied to a destructive button) is left alone; say which.
R6. **/channel-settlements**: the settlements table is compact (STANDING compact UI: stacked numbers, minimal padding, 44px taps
    kept, square corners, rows no taller than one line plus the reference line) and the page has no blank band at the bottom
    (find the cause: fixed-height scroll box, min-height, or empty footer).

## Tests
- ConfirmDestructive with `reason`: the button alone renders on the page (no input in the row); the modal holds the input; submit
  is disabled until the reason passes its rule; the form posts the reason under the same name; Escape/Cancel sends nothing.
- check-state summary: one failing field -> "To void, fill in Reason."; two -> lists both labels; a form with no disabled button
  -> no summary. Mutants: generic "fix the field marked above" text returns; button word hard-coded to "save".
- A census/guard: no page renders a reason input as a sibling of ConfirmDestructive (ratchet at 0 after the sweep).
- /channel-settlements: rows render without the inline reason; void still refuses without a reason on the server.

## Gates
t412 confirm-destructive tests, t440 checked-form tests, t663, action-link-sweep (CENSUS_WRITE=1), t687 spacing, t690, t736,
page-container, button guards (1-2 words, no arrows), tsc apps/erp. Screenshots 1280 + 390 of /channel-settlements before/after
and one other swept page, on a throwaway _test DB.

## Slices
- S1: ConfirmDestructive `reason` + modal (R2, R3), check-state summary (R4), /channel-settlements (R6), guard at the current count.
- S2: the sweep (R5), guard ratchet to 0. Also (AUDIT #568 LOW): every hand-rolled `overflow-x-auto` / `overflow-auto`
  box that holds table rows gets `relative` (or moves to the kit Table), with a guard so a new unpositioned one fails —
  the blank-band cause is any unpositioned overflow box with sr-only (absolute) children.
