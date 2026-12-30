# On-demand end-to-end order-shape replay (Customer v2 → POS v2 → ERP v2)

## Goal
Prove that **Customer App v2**, **Kitchen**, **POS v2**, and **ERP v2** (sales days, stock depletion, and ledger postings) are wired cleanly together by replaying **10 anonymized real transaction shapes** on demand against a **scratch database** (never a recurring v1→v2 hourly copy job).

## Non-negotiable safety rules
- **Scratch DB / test store only** (`pos_stores.mode = 'test'` on a throwaway `*_test` database). Never write test/replay orders into live production books or real `receipt_seq`.
- **Anonymize all real fixtures:** strip real diner names, phone numbers, SC/PWD IDs, and exact production amounts (`shareat-system` is a public repo).
- **One-way test aid only:** no recurring v1→v2 bridge or cron (`docs/RULES.md` §1 rule 15).

## The 10 order shapes to replay
| # | Shape | Path exercised | Key check |
|---|---|---|---|
| 1 | Dine-in package + meat/side refills | Customer v2 → Kitchen → POS v2 → Z → ERP | Refills tagged, meats without qty, sides keep qty, stock drops |
| 2 | À la carte dine-in | POS v2 Orders → Kitchen → Pay → Z → ERP | Variant depletion rule fires (`sale-usage.ts`), line totals exact |
| 3 | Take-out order | POS v2 Orders → Kitchen → Pay → Z → ERP | `standNumber: null`, receipt tag shown, no table held |
| 4 | SC/PWD per-diner discount | POS v2 Pay → Z → ERP | Per-diner VAT-exempt math exact, statutory register row created |
| 5 | Split payment (Cash + GCash) | POS v2 Pay → Z → ERP | Cash hits drawer `1110`, GCash hits wallet `1140` separately |
| 6 | Partial serve + kitchen cancel | Kitchen (`serveLine` / `cancelLine`) → POS v2 | Remaining qty updates live; cancelled qty not billed |
| 7 | Unpaid void (pending-order guard) | POS v2 Void | Refused while orders pending (T-787); allowed after cleared |
| 8 | Paid refund | POS v2 Receipts → Refund → Z → ERP | Cash vs wallet split exact, `serviceCharge` field present |
| 9 | Online website order + wallet QR | Website/Online tab → Accept → Pay → Handover | Wallet guard blocks unconfirmed sale; online price used |
| 10 | Offline outbox sale + reconnect | POS v2 offline queue → drain → server | Sale replays idempotently; offline actor preserved; X-slip works |

## Existing modules exercised
- `packages/domain/src/pos/`: `sale.ts`, `order.ts`, `price.ts`, `discounts.ts`, `refund.ts`, `day-close.ts`, `sale-usage.ts`, `depletion-source.ts`, `inbox.ts`, `reservations.ts`
- `apps/erp/src/app/pos/`: Orders (`_orders/`), Kitchen (`_kitchen/`), Server/Refills (`_refills/`), Online (`_online/`), Receipts (`receipts/`), Till (`_till/`)
- Existing replay helpers: `scripts/replay.ts`, `scripts/replay-field-check.ts`

## Verification checks (after running all 10 shapes)
1. Trial balance / every journal entry balances to `0.00` (integer centavos / Postgres `numeric`).
2. `endDayReports` drawer vs wallet owed amounts match expected per-account totals (no cross-account netting).
3. Stock depletion matches direct + recipe rules of live offered variants (`menuRuleCoveredItemIds`, `DEF-1105`).
4. No pending kitchen tickets remain on closed/voided dine-in tables.
5. Scratch DB is dropped cleanly after the run.

## Out of scope
- No recurring timer / hourly cron from POS v1.
- No production data changes or live `receipt_seq` writes.
