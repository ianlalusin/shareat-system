# T-736: Design checklist, applied to ERP, POS and the diner app

Status: SPEC (BOSS, 16 Dec 2026).
- Ian approved the cross-project design checklist on 16 Dec (skill `design-checklist`, `~/.claude/skills/design-checklist/SKILL.md`).
- Ian scoped it the same day: website parked; ERP, POS and customer app now.
- The sweep was done by ADVISOR (Haiku, static, origin/main fa0403909). Items 1-8 were re-read on main; 9-10 are unverified.

## Goal
Lock in what the apps already do right, using guards, and fix the handful of places they don't. Where checklist and project rules conflict, the project rules win: compact UI, 44px taps, no arrows on buttons, motion on customer screens.

## Rulings (BOSS)
1. **Crash-screen hex stays.** `apps/erp/src/app/global-error.tsx:31,50` uses inline hex on purpose: the crash screen cannot rely on the stylesheet. It gets a reason line in the hex allowlist.
2. **Middle dots (" · ") and arrows in data text stay.** In a dense staff tool they are a compact separator. Ian's no-arrows rule covers buttons, chips, cards and back links, not data labels like "A → B" (`commissary/orders/page.tsx:143`, `SettlementForm.tsx:607`). No sweep.
3. **Part D (persuasion) is allowed only in `apps/customer`, never in ERP or POS.**
4. **Customer motion:** keep motion on tap and state change (Ian 15 Dec, "animate all customer-facing UX"). No decorative scroll fades (none exist today; the guard keeps it that way). All motion respects `prefers-reduced-motion`.

## Slices
### S1: Guards (Sonnet). These lock the current near-zero state.
Add them beside the no-arrows guard in `tests/unit/`, each with a closed allowlist and a reason per entry:
- **A7:** no `text-[9px]`, `text-[10px]` or `text-[11px]` in `apps/erp/src` or `apps/customer/src`. Item 1 below is fixed in this same slice so the list starts empty.
- **A9:** no `min-h-screen`, `h-screen` or `100vh` in `apps/customer/src` or the ERP full-screen pages (sign-in, setup, POS shell). Use `dvh`/`svh`. Items 3-4 are fixed in this slice.
- **A5:** no `outline-none` without a `ring`/`focus-visible` replacement on the same element. Allowlist the 3 known cases with reasons, including `DocumentEditor.tsx:103` once item 9 is checked.
- **A3:** no raw hex colour outside the token files, print/receipt/QR/canvas files and `global-error.tsx` (ruling 1). About 20 print lines are allowlisted by file, with reasons.
- **A11:** every `@keyframes` and `animate-` in `apps/erp/src` and `apps/customer/src` sits inside a reduced-motion gate (`motion-safe:` or an `@media (prefers-reduced-motion: no-preference)` block). Fix any that aren't.

### S2: Fixes (Sonnet)
1. **A7:** `apps/customer/src/components/app-shell.tsx:62`, cart badge `text-[10px]` → 12px. Keep the badge round and its tap target unchanged.
2. **A2:** `apps/customer/src/components/ui.tsx:27`, customer Button gets `whitespace-nowrap` (labels never wrap). Check the longest label at 360px.
3. **A9:** `apps/customer/src/components/app-shell.tsx:80`, `min-h-screen` → `min-h-dvh`.
4. **A9:** `apps/erp/src/app/sign-in/page.tsx:65,81` and `apps/erp/src/app/setup/page.tsx:69`, → `min-h-dvh`. POS already does this (`PosShell.tsx:215`).
5. **A10:** `apps/erp/src/app/pos/_payment/ReceiptScreen.tsx:22`, receipt number in the title gets `tabular-nums` with the mono face, matching the body.
6. **A6:** raw `<table className="w-full">` without a scroll wrapper. Wrap these in the house overflow wrapper:
   - `apps/erp/src/app/fixed-assets/[id]/page.tsx:306`
   - `apps/erp/src/app/trade/returns/page.tsx:160,219`
   - Add a guard: a raw `<table>` must sit in the wrapper (or use the shared Table).
7. **A6:** render-check at 768px (tablet) and 375px. Fix only what actually scrolls sideways on the page body; a table scrolling inside its own wrapper is fine. Pages: `settings/tablets/StaffList.tsx`, `channel-settlements/review/page.tsx`, `review/DayDetail.tsx`, `customers/page.tsx:142` (min-w 1000px), `cash-requests/page.tsx:142` and `channel-settlements/page.tsx:404` (min-w 900px). Before/after screenshots go in the PR.
8. **A5:** `apps/erp/src/components/documents/DocumentEditor.tsx:103`. The ProseMirror area must show a visible focus ring on its wrapper (`focus-within:ring`).

### S3: Builder brief line (BOSS, docs only)
- Add one line to the builder/impeccable brief template and `docs/RULES.md` (UI section): "Read the `design-checklist` skill before UI work. Part C when designing; Part D only in apps/customer; project rules win."
- Add the bible §13 row: Ian 16 Dec approved the checklist and scoped it to ERP/POS/customer, website parked, plus rulings 1-4.

## Done when
- All five guards are green with closed allowlists.
- Fixes 1-8 have landed, with phone and tablet screenshots for 2, 3, 4 and 7 in the PR.
- No new sub-12px text, `100vh`, bare `outline-none`, raw hex or ungated animation can merge.

## Not in scope
- The Shareat Website (parked by Ian, 16 Dec).
- `apps/pos-shell` (not swept).
- The 23 inline `width >= 400` hits (inspect only if S2 item 7 shows a problem).
