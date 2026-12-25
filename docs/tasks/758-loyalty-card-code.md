# T-758 — a loyalty card needs a card code from the cashier (security audit S-09)

**Status (25 Dec 2026):** built on `fix/t758-loyalty-code-current` (e226f654f brought up to date), not merged. Both choices were answered by Ian on 24 Dec (bible row 624). Do not build it again.
**Order:** this merges and deploys FIRST; only then are `DINER_JOIN_SECRET`, `DINER_ORG_ID` and `DINER_BASE_URL` set on the server. All three were missing there on 24 Dec, so sign-up is closed; setting them before this is live would open sign-up without a card code.
**Earlier:** spec. **Branch:** `fix/t758-loyalty-card-code`. **Register:** DEF-1047. **Owner ruling (Ian, 19 Dec):** a cashier-issued
claim code, no SMS; the code's length and lifetime are ERP settings.

## What is wrong today
`signUpMember` (`packages/domain/src/loyalty/members.ts:59-119`) asks for a phone number and nothing that proves it. Typing a number
that matches a parked v1 card (`source = 'v1_legacy_unclaimed'`, no login row; about 106 cards) claims its points (`:86-87`). Typing
any other free number takes it, and the real owner is later told the phone already has a card (`:86`, `:99`). v1 let only a manager
claim a parked card at the counter (`POS\src\app\api\loyalty\legacy\claim\route.ts:36`).

## The goal
A card is opened or claimed only by someone who stood at the counter and got a code for THAT phone number from staff.

## Rulings
1. **The code is bound to the phone.** The cashier types the customer's number; the code works for that number only, in this
   organisation, for a short time. A code for one number never opens another.
2. **Derived, not stored (no table, no migration).** The code is
   `HMAC-SHA256(DINER_JOIN_SECRET, "loyalty-card-code:v1:" + orgId + ":" + phone + ":" + minutes + ":" + window)` mapped onto
   `LOYALTY_CODE_ALPHABET` (`packages/domain/src/loyalty/codes.ts:9`), cut to the set length. `phone` is the `normalizePhone` form
   (`+639XXXXXXXXX`); `window = floor(now / minutes)`; `now` is the server's clock. The check accepts the current window and the one
   before it, so a code lives between one and two lifetimes. Compare with `timingSafeEqual` after `cleanLoyaltyCode`.
   - Why `DINER_JOIN_SECRET`: it is the one secret both apps are known to share (the ERP signs table QR links with it, the customer
     app verifies them, `packages/domain/src/diner/qr.ts:15-17`, `apps/customer/src/server/diner/config.ts:15`). It is passed in as a
     dependency the same way `JoinLinkDeps.secret` is. Not configured or too short = issuing is refused with the existing
     "not set up" answer of the QR link, and sign-up is refused closed.
   - One use comes for free: after a successful sign-up or claim the phone has a card, and issuing for it is refused (ruling 5).
   - Same minimum-length check as the QR path (`DINER_SECRET_MIN_LENGTH`). Known and accepted (AUDIT, 20 Dec): a leaked join secret
     now also forges card codes; changing `card_code_minutes` kills codes already handed out (the minutes are in the HMAC); the ERP
     that gives the code and the customer app that checks it must share a clock (same host today; the previous window covers skew).
   - `// shortcut: derived code has no revoke and a fuzzy lifetime (1 to 2 windows); upgrade to a stored one-use row if a code must be cancelled.`
3. **Two new business rules** (registry `packages/domain/src/business-rules/registry.ts`, namespace `loyalty`, capability
   `RULE_ADMIN_CAPABILITY`, no seed row, no migration; read in `packages/domain/src/loyalty/rules.ts`):
   - `loyalty.card_code_minutes`: label "Minutes a card code from the cashier stays good", unit `minutes`, default `15`, min `5`, max `120`.
   - `loyalty.card_code_length`: label "Characters in a card code from the cashier (count)", unit `count`, default `8`, min `6`, max `10`.
   A derived code exists for every phone at all times, so the wrong-try limit is the only brake on guessing: at 6 characters a
   non-stop attacker has about a 2 to 3 in 100 chance a year of claiming one of the 106 old cards; at 8 it is about 7 in 100,000
   (AUDIT's sums, 20 Dec). Default 8 (the voucher length, which staff already read out); 6 is the floor.
4. **Check order in `signUpMember`** (nothing above the existing limiter moves):
   phone shape, name, password, consent, **no code sent** (thrown before the limiter: it is not a guess), the existing `signup:`
   limiter and its recorded try (`:67-78`), **then the card code**, then `lockPhone` and everything that depends on the phone's
   state. So wrong codes are throttled by the limiter that exists (rules `loyalty.login_max_tries` / `login_window_minutes` /
   `login_pause_minutes`), and nobody learns whether a phone has a card without holding a good code for it.
   - No code sent: `CARD_CODE_NEEDED` = "Ask the cashier for a card code, then type it here." (thrown, counts nothing).
   - Wrong or run out (one sentence for both): `CARD_CODE_BAD` = "That card code is not right or has run out. Ask the cashier for a new one."
   - ⛔ **`CARD_CODE_BAD` is a RETURNED answer, never a throw** (AUDIT blocker, 20 Dec). A thrown refusal rolls the transaction back
     and takes its own recorded try with it (`members.ts:67-68` says so of sign-up; sign-in solves it with `missed()`, `:149-157`),
     so a thrown wrong-code answer would allow unlimited guessing. `signUpMember` returns
     `{ ok: true, memberId, claimed, epoch } | { ok: false, sentence }`, the same shape as `SignInResult`; the try recorded at
     `:77-78` commits; `handleMemberSignUp` maps `ok: false` to the same refusal response a thrown refusal gets. Every other
     refusal in the function stays thrown.
   - `signInMember`, the password change and the temporary-password path are untouched.
5. **Who gives the code: anyone who may `record_sale` at the store, on the POS loyalty dialog; for an OLD card with points, a
   manager.** New domain action
   `issueLoyaltyCardCode(actor, { storeId, phone })` beside `lookupMembersForCashier` (`packages/domain/src/loyalty/redeem.ts:59`):
   `authorize('record_sale')` at the store, loyalty on at the store, `normalizePhone`.
   - Phone already has a card with a login: refused, "That number already has a card. They can sign in on their phone."
   - The number matches a parked v1 card and the actor does not hold `approve_pos_correction` at the store (the capability the
     POS already uses for manager approval): refused, "This number has an old card with points. A manager must give this code:
     ask one to sign in on this tablet." v1 asked for a manager here too. Without this the dialog is a tool for finding old cards
     and claiming them oneself (AUDIT, 20 Dec).
   - Otherwise it returns `{ code, minutes, parked }`. When `parked` is true the dialog adds one line for the manager: "This
     number has an old card with points. Check that the customer is its owner first."
   - Audit, new action `loyalty.card_code_issued` (security, actor staff, source `pos`): store, the member id when parked, `parked`.
     Never the phone and never the code (`members.ts:5`).
   - POS wrapper beside `findLoyaltyMembers` in `packages/domain/src/pos/loyalty-bill.ts`; server action in
     `apps/erp/src/app/pos/loyalty/actions.ts` (online only, like the rest of that file).
6. **Screens.**
   - POS `LoyaltyDialog` (`apps/erp/src/app/pos/_orders/OrderDialogs.tsx`, wired at `Orders.tsx:432-442`): a "Card code" button. It
     asks for the phone number, then shows the code in large type with "Good for N minutes". Button face two words, no arrows,
     44px taps. Nothing else in the dialog moves.
   - Customer app sign-up form (`apps/customer/src/app/account/page.tsx:91-152`): a "Card code" field directly after the phone
     field, hint "Ask the cashier for your card code." `memberApi.signUp` and `handleMemberSignUp`
     (`apps/customer/src/server/diner/member-handlers.ts:96-116`) pass `cardCode` through. The sign-in tab is untouched.
7. **Not in this task.** Cashier member lookup by two letters and "link a card to any member" (audit S-22) are in T-760. No SMS.
   No change to how a signed-in member links their own card.

## For Ian to confirm: answered
Ian, 24 Dec 2026: "Yes ok" to both (bible row 624).
- Any cashier gives a code for a NEW card. Only a manager gives it for an old v1 card with points.
- The code is 8 characters. The default lifetime stays 15 minutes. Both remain ERP settings.
- What is left open after the fix: the staff member's own judgement at the counter is the only proof that the customer owns the
  number. And, as today, anyone can pause sign-up for a phone number for a few minutes by sending wrong tries for it.

## Files the builder must reach
- `packages/domain/src/loyalty/{codes,members,redeem,rules,refusal,index}.ts`, `packages/domain/src/pos/loyalty-bill.ts`,
  `packages/domain/src/business-rules/registry.ts`.
- `apps/erp/src/app/pos/loyalty/actions.ts`, `apps/erp/src/app/pos/_orders/{OrderDialogs,Orders}.tsx`.
- `apps/customer/src/app/account/page.tsx`, the `memberApi` client, `apps/customer/src/server/diner/member-handlers.ts`.
- `packages/db/src/audit/catalogue.ts` (+1 action) and both ceilings: `packages/db/tests/t402-s1b-catalogue.test.ts:95` and
  `packages/db/tests/t453-item-audit-catalogue.test.ts:23` (456 on main; +1 here. T-754 adds 2 and T-755 S2 adds 1 on other
  unmerged branches: report the number set so the merge can add them up).
- `packages/domain/tests/unit/t512-registry.test.ts` (:31 key list and :69 min list), and any other t512 test that counts keys.
- `tests/unit/domain-actions-have-callers.test.ts:426-430` (the new action and its caller).
- `docs/decisions/CAPABILITY-MATRIX.md:213`: add "Giving a card code at the till needs only `record_sale`; for an old v1 card it
  also needs `approve_pos_correction`."
- `docs/DEFECTS-REGISTER.md`: DEF-1047 row, `fixed`, with the residual of the last bullet above.
- Existing sign-up tests are UPDATED to send a good code, never weakened: `packages/domain/tests/integration/t734-loyalty-s1.test.ts`
  (:439-463, :671-676), `t734-diner-member.test.ts` (:511, :543), `apps/customer/src/server/diner/__tests__/diner-member-routes.test.ts`.

## Tests (new)
- Pure: same phone, org, window = same code; another phone, another org or a window two back = refused; the previous window =
  accepted; length follows the rule (6 and 10); lower case and spaces are cleaned.
- `signUpMember`: no code = `CARD_CODE_NEEDED` and no try recorded; wrong code on a FREE phone, on a PARKED phone and on a TAKEN phone = the same
  `CARD_CODE_BAD` (nothing about the phone leaks); a code issued for phone A refused on phone B; good code + free phone = new card;
  good code + parked phone = claim keeps the v1 points; **wrong codes count against the existing limiter and end in the pause
  sentence (each call in its own transaction, as the route runs them)**.
- `issueLoyaltyCardCode`: refused without `record_sale`, refused at a store out of scope, refused when loyalty is off at the
  store, refused for a phone that already signs in; a parked card refused for a cashier without `approve_pos_correction` and given
  (with `parked` true) to a manager who holds it; exactly one `loyalty.card_code_issued` row
  with no phone and no code in it.
- Customer route: `cardCode` reaches `signUpMember`; a body without it gets the needed sentence.
- POS dialog: the button is there, shows the code and the minutes.
- Fail-before by mutation: remove the code check (the wrong-code tests go red); THROW `CARD_CODE_BAD` instead of returning it (the
  limiter test goes red); take the phone out of the HMAC (the A-to-B test goes red); accept any window (the two-back test goes
  red); remove the manager gate (the parked-card cashier test goes red).

## Gates
`npx tsc --noEmit -p apps/erp` and `-p apps/customer` exit 0; the files above; `t734-*` loyalty tests; t512 registry tests;
t402-s1b and t453; the customer unit project; new package test files typechecked with a temporary tsconfig.

## Deploy note
The POS button and the customer-app form ship in ONE merge. If the two apps ever deploy apart, the ERP goes first: a customer app
that asks for a code nobody can give stops all sign-ups. A phone holding an old cached sign-up page gets the "ask the cashier"
sentence and works after a reload.
