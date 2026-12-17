# T-738: Customer app v2, the approved look (rebuild the diner screens to the mockup)

Plan: docs/plans/customer-v2-january-plan.md (decisions 7–10, 17 Dec). Ian, 17 Dec: "start building the customer app".
Look reference, approved by Ian ("mockup is beautiful"): `docs/reviews/customer-v2-mockups/index.html`, the only design
source. Open it in a browser and copy every frame: 375 px first, then the 768 view.

The back end already exists and is live: T-721 join, T-722 menu, T-723 orders, T-733 status/bill/requests, T-731
feedback, T-727 ERP controls, T-734 loyalty. **This task changes screens, not rules.** Do not change API routes,
domain rules, migrations or RLS unless a ruling below says so.

## Rulings (BOSS, 17 Dec)
1. Diners only. No admin or manager screen in apps/customer (bible row 307).
2. Off at Lipa, so not built: games, ghost hunt, guest photos, TV ads. Leave no empty slots for them.
3. Light theme only (Ian 17 Dec). Shareat red + cream as in the mockup. This replaces the skeleton's orange `--primary` in
   apps/customer/src/app/globals.css. Fonts are Baloo 2 (headings) and Inter (body) via `next/font/google`, which
   self-hosts at build time, so there is no runtime call to Google and offline still works. Add no other dependency.
4. Motion: reuse the existing kit (apps/customer/src/lib/motion.ts and the globals.css motion blocks). Keep it to
   150–300 ms, ease-out, transform/opacity only, inside the prefers-reduced-motion gate, and never delay a tap.
   Extend the kit; do not add a second one.
5. Join: 6 big boxes, slashed zero, auto-submit on the 6th character, "Scan QR" one tap below. The wrong-try limits stay
   T-721's server constants (security, one file). **Do NOT add the mockup's client-side "5 tries then 30 s" lock**:
   show the server's "Too many tries" refusal as it is. No "000000" staff shortcut.
6. Menu: package refills first, with a live cooldown countdown on the refill button (the cooldown comes from the
   existing menu/requests data; never hard-code it). Category chips stay visible while scrolling. The promo banner can
   be closed (session only). The cart bar sits in thumb reach.
7. Item sheet replaces the current option sheet. The usual choice is pre-picked only where the menu data marks a default;
   never invent one.
8. Cart is its own screen with one red button and a line saying what happens next ("Your server confirms it").
9. Orders (Ian 17 Dec, plan decision 10): "In progress" and "Done" sections; a 4-step status line per order; who at the
   table ordered it; a cancelled order says why. **Free package refills leave the order rows.** One collapsed row closes
   the Done list: "Refills ×8", count only, no price, 44 px or taller, chevron icon. Tapping it expands to totals per
   item, summed over all served refills ("Pork ×5", "Beef ×3"), with a 200 ms fade. A refill not yet served stays in
   its own order's status line, tagged "refill", and joins the count once served. A cancelled refill never counts.
   Paid add-ons stay normal rows.
10. Bill: full read-only line list (refills grouped the same way as rule 9) and a cancellable "Request bill". No paying
    from the phone. The staff bill-out workflow (plan decision 11: cashier notified, server checks the table for leftovers, extra
    charges rung at the cashier) is NEVER shown or described on the diner's screen; show only the request and its
    state. Drop any "Ask your server to bill out" copy.
11. Feedback (Ian 17 Dec, plan decision 8): **the Google review link is offered to EVERY diner who sends feedback**, at
    every rating. 1–2 stars still alert the manager. This is the one domain change. Find where T-731 returns
    `googleReviewUrl` only for high ratings (packages/domain, feedback outcome) and return it for every rating when the
    store has a URL set. Update T-731's tests to the new rule; low-star copy adds "You can also review us on Google". One
    per phone per visit stays.
12. House rules: buttons 1–2 words (full name in title/aria-label), no arrow characters on any button or chip, 44 px
    taps, compact. Run the impeccable skill's audit and design-checklist parts A+B before calling a slice done.
13. Account/loyalty screens (T-734) are restyled to the new theme only; the layout stays as it is (a separate mockup
    comes later).

14. Bill out (Ian 17 Dec, plan decision 11; discovery 17 Dec: today "bill out" is only a Call-staff reason that the
    server acknowledges, and the cashier gets no alert). S3 builds the smallest change that gives Ian's workflow:
    a. "Request bill" becomes its own request kind (not a Call-staff reason). Remove `bill_out` from the Call-staff
       reasons. One open bill request per table session. The diner can cancel it until the bill is paid.
    b. The CASHIER sees it: on the POS table list/Orders, the table shows a "Settling" tag. On the payment screen
       for that table, a banner reads "Bill requested HH:MM". The server floor ("From phones") shows it as "Check
       table" so a server goes to check for leftovers and self-served display items.
    c. Extra charges stay as they are today: the server tells the cashier, and the cashier adds them with the
       existing charge sheet (T-627, record_sale). No new server charge route and no "table checked" flag
       (Ian: the server rings the cashier).
    d. The request closes by itself when the bill is paid (or voided/cancelled). Staff can also close it by hand
       with a reason. Audit open/close.
    e. The diner's screen shows only "Bill requested" plus Cancel, then "Paid" (rule 10). No staff steps.
    f. Follows T-733's pattern (diner_service tables, the PhoneRequests component, RLS). If it needs a migration,
       it is hand-authored (ADR-012), takes the next free number at build time, and its journal `when` is after
       main's newest.

## Slices (each merges on its own)
- **S1: shell, theme, join, menu, item sheet, cart.** Theme + fonts (rule 3), app shell, motion-kit additions, join,
  menu, item sheet, cart, and the empty/error/offline states those screens have in the mockup.
- **S2: orders, bill, feedback.** Rules 9–11, plus their empty/error/offline states and the 768 layout (menu + cart side
  panel, orders + bill). Starts after S1 merges and uses S1's kit.
- **S2a: logic.** Google link for every rating (rule 11) + `groupRefills` (rule 9). Built 17 Dec.
- **S3: bill request on POS.** Rule 14, plus the diner-side API change. Independent of S1/S2 screens. S2 wires the diner
  button to it.

## Tests
- Pure function for refill grouping (served only, cancelled excluded, per-item sum, add-ons untouched) with unit tests.
- Feedback: Google URL returned at ratings 1..5 when set, null when the store has none, and the manager alert still only at 1–2.
- Existing apps/customer guards (skeleton-guards, lobby guards) stay green; update a guard only where it documents how.
- Render proof: screenshots at 375 and 768 of every screen built, compared side by side with the mockup frames.

## Gates (laptop memory cap: no whole-repo tsc, no full suite locally)
`tsc -p apps/customer`, the apps/customer vitest files, the feedback domain tests touched, and the button-label,
touch-target, spacing guards that cover apps/customer. CI is the full gate.
