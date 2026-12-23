# WO-22 | T-785 S1 | Goods: one entry for the bill, the payment and the delivery | GO | before 1 February
Ian, 23 Dec 2026: "when delivery or purchase arives cashier records it in expense and the inventory is recorded as floating waiting for room", then "yes to both".
Goal: the cashier types a purchase of goods once. The money is recorded, the goods are in stock in the store's **Receiving** room ("waiting for a room"), and the cost is counted once.
Builder: BOSS's own (money posting, row 617). Branch `feat/t785-s1-goods-one-entry` from origin/main, after WO-21 and after 0362 is merged. Migration: next free number when you start (0363 expected).

## The money fault this closes (DEF-1089, read in the code, 23 Dec)
Today a bill and a delivery never meet:
- the expense debits its category's cost account (`expenses/approve.ts:286`, seed 5110 to 5170);
- the delivery debits stock and credits 2120 (`stock/receipt-posting.ts`), and using the goods debits cost again;
- `linkInvoiceToReceipt` has one caller, the franchise path (`deliveries/inter-entity.ts:396`). Nothing else clears 2120.
So goods entered on both screens are cost twice and 2120 only grows. T-165 section 4 planned the fix for expenses; only trade orders were built. Row 168 already rules the target: goods are an asset until used.
**First test, red on main:** record one purchase both ways, use all of it, and show cost is twice the bill.

## Rule
A delivery may name its bill: `deliveries.supplier_invoice_id`, nullable, same-org key, one live delivery per bill. **The link decides the posting, never the item's kind.**

| Case | Entry |
|---|---|
| Goods recorded | Dr 1310/1320/1330 · Cr 2120 (as today) |
| Expense of a LINKED bill, goods part | **Dr 2120** · Cr cash, bank or 2110 |
| Expense of a linked bill, fees part | Dr its category · Cr the same (as today) |
| Expense of a bill with NO delivery | unchanged: Dr its category |

- Bill first or goods first, 2120 ends at exactly 0.00 for that delivery.
- The expense keeps its category for lists, budgets and purchase reports. Only the debit account changes.
- Bill and delivery entered together have one price, so no difference. A bill added later with another price: the difference follows `splitVariance` (open share to stock, used share to 5450) in the same entry, and the open layers take the new unit cost. The stock-to-ledger tie-out must stay as exact as today; if it cannot, stop and ask.
- Close DEF-124 here: a supplier return must know the goods were billed (credit 1240) or not (2120). Derive it from the linked bill's posted expense, not from `is_provisional`.
- Bills with no delivery stay as they are. The January replay (T-777) makes no deliveries, so nothing changes there; prove it with its own tests.

## Screen
1. The New delivery form (WO-21's) gains **Bill** (number, date, official receipt, VAT type, fees: the same fields and rules as `/ap`) and **Payment**: the existing money lines, or **Pay later**, or **No bill yet**.
2. `/expenses/new` opens with two choices: **Goods** (this form) and **Other expense** (today's form). One form, two doors; do not copy it.
3. Only stocked items on a goods line. Anything else is an Other expense, said in words.
4. One save, one transaction: `recordInvoice` + its lines + `createDeliveryDocument` + `receiveDeliveryDocument` into Receiving + the expense. All or nothing. A form request id makes a double tap one purchase.
5. Every existing right is still checked by its own function. A default cashier already holds all of them. The bill still waits for a manager's check exactly as today.
6. "No bill yet" shows **Add bill** on the delivery page.
7. The room choice leaves this form. A store with no Receiving room is told so and sent to Rooms.

## Void
**Void delivery** (manager up, new function; none exists): undoes its moves, layers and entry in one transaction, then the bill can be voided. Refused in words if any of it was used, sold or returned. A bill whose goods are in stock cannot be voided first.

Not: purchase orders, matching three documents, commissary or franchise deliveries (they have their own check of sent against received), barcode.

Tests first: the double count above; bill first and goods first both leave 2120 at zero; cash, bank, pay later and split payments; mixed goods and fees; bill later at a higher and a lower price, before and after some is used; double tap; one failing part saves nothing; void before use, refused after; a return of billed goods gives 1240 and of unbilled 2120; another store and another company refused; trial balance balanced and tie-out clean in every case.
Also update: POSTING-PATTERNS (the table above), GLOSSARY ("goods" and "other expense"), classification, RLS registry, field rules, READMEs, ledgers. List every report that reads goods spend from expense categories (`budgets`, `commissary`, `daily-review`, `expense-alerts`, `expense-items`, `findings`) and say what each one shows after this.

## Built (24 Dec 2026): what each goods-spend report shows now

All read the expense rows, which are unchanged: they show **purchases** (money spent or owed), goods and fees, by category.
Cost in the books (P&L) now comes only from usage, sales, waste and the `5450` price difference.

| Report | Shows after this |
|---|---|
| `budgets` | posted expense totals by category and store: purchases, as before |
| `expense-alerts` | weekly category spikes and large expenses from expense rows: purchases, as before |
| `expense-items` | posted expense parts per bill and item: purchases, as before |
| `daily-review` | self-approved and large expenses: the same rows |
| `findings` | ledger checks read the journal; `expenseCategoryUnpostable` unchanged (a linked bill's goods part does not use the category account) |
| `commissary` | reads categories only to label the branch item map; no spend totals |
