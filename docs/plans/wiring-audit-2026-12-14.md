# ERP / POS / Customer wiring audit — 14 Dec 2026 (Sonnet, read-only, origin/main 1a8dd63)

Asked by Ian: "the 3 apps must agree all the time, no loose ends, no stray control on POS and customer app that should belong to ERP".
Verdict: writes are well fenced (all through packages/domain + authorize(), store from tablet pairing). Real problems: control gaps, missing ERP doors, hard-coded values, a few two-source disagreements.

## Ranked findings
1. STRAY CONTROL (needs Ian ruling, row 307): post-sale manager approvals exist ONLY on POS, no ERP screen: refund after Z (api/pos/refunds/route.ts), tender correction (api/pos/tender-corrections/route.ts), deposit void/refund/keep/close (api/pos/deposits/route.ts), wallet "Checked" (pos/receipts/actions.ts:17), resend day to v1 (api/pos/day-close/resend-v1/route.ts). ERP pos-reservations/page.tsx:15 read-only ("Editing stays on the POS").
2. NO ERP DOOR: lobby settings (lobby_stores: enabled, paused, max_live_entries, birthday_enabled, claims_enabled) only seeded by runbook SQL; no lobby report.
3. HARD-CODED lobby limits, duplicated: checkin.ts:11-17 (5 check-ins/h/IP, 3 h entry life, 5 min POS-stale, 5 code tries); cookie.ts:9 repeats 3 h; lobby-view.ts:9-13 repeats refusal.ts:78-81; rate-limit.ts:51 60/min.
4. HARD-CODED reason lists, no ERP screen: pos/_orders/payloads.ts:30,112,136,139; pos/_lobby/claims.ts:13; birthday.ts:10; _refills/ChangeSheet.tsx:13 duplicates domain change-requests.ts:17.
5. DISAGREEMENT printer: device paper width/font (PrinterScreen.tsx, lib/pos-print/native.ts:72) vs ERP terminal receiptPaperMm + fixed 'normal' font (_payment/logic.ts:380-381).
6. DEAD WIRING lobby order-ahead: needs a table session a waiting diner lacks; pre-order variants checked per org only (repo/lobby.ts:199), not per store/sold-out; fixture ids hit a uuid column.
7. DEAD WIRING hand-off: pos/lobby/actions.ts:122 always joinUrl: null.
8. SIZE limits conflict: lobby party 30; POS claim diner 30 (claims.ts:35) vs heads/payment 200 (logic.ts:19, order.ts:54, payloads.ts:25); reservation 500. Party of 45 cannot give diner #31 a senior claim.
9. POS copies domain rules line for line (_payment/logic.ts:10): MAX_TENDERS 20, heads max; TillPanel.tsx:143 matches the 2-day Z limit by sentence text (limit hard-coded domain/pos/day-close.ts:472); DEPOSIT_MAX_CENTAVOS (_reservations/logic.ts:33) — domain enforcement unchecked.
10. HARD-CODED security/format: SwitchCashierDialog.tsx:16-17 (ID 3, PIN 6); _shell/constants.ts:22-23 lockout 5 / 5 min mirrors a separate server value.
11. Two definitions of "manager": till/page.tsx:32 role AND capability; Reservations.tsx:76, Orders.tsx:331 capability only.
12. Duplicated "lobby is open" rule: customer handlers.ts:355 vs domain checkin.ts:149-151.
13. No caller: GET /api/pos/x-reading.
14. Customer fixtures have no production guard (provider.tsx:101-102); Google-review link + 4-star threshold (fixture-data.ts:242) have no ERP field.
15. Low: LOBBY_TEST_IP_STANDIN env; only /api/lobby/store rate-limited; Asia/Manila hard-coded PrinterScreen.tsx:65.

## Clean (checked)
POS server actions + /api/pos require session + pairing, store from pairing; all writes via domain authorize(); no SQL writes in POS/customer; /api/pos/events 16 kinds = 16 handlers, shift events only; pricing/VAT/senior-PWD single source (priceSession + business rules); sold-out single writer; snapshot menu/tenders/presets/charges/rules have ERP owners; all 30 business-rule keys have a reader; no admin capability checked in POS/customer; pos-shell has no logic; neither POS nor customer touches Firestore.

## Not checked
ThermalPrinterPlugin.java, customer Android code, server PIN lockout value, domain re-enforcement of deposit/heads caps, /settings/pos-tablet dead-setting sweep, ERP-only screens, tests.

## Ian's rulings (14 Dec 2026)
- Finding 1: OPTION A. Refund after Z, tender correction, deposit void/refund/keep/close, wallet "Checked" and resend-day-to-v1 move to ERP (approve from anywhere, capability-gated, audited). POS keeps the Z close (shift act) and the manager PIN tap inside a live order.
- Finding 5: the thermal printer setting (paper width, font) stays ON THE DEVICE (POS tablet). POS receipt formatting must use the device's values, never the ERP terminal's receiptPaperMm. ERP's printer settings are only for ERP's own printed documents (if any). Remove or repurpose the ERP terminal receiptPaperMm so there is one source per printer.
- Findings 2-4, 6-15: one wiring-cleanup task before the February switch (BOSS recommendation; ERP doors for lobby settings and reason lists, one shared constant or ERP setting per limit, size limits aligned, dead wiring fixed or removed).
