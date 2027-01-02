# Glossary — what the words actually mean

> ⛔ **NOTE, bible row 523 (T-686, 5 Dec 2026): "day feed", "linked store" and "unlinked store" below describe a POS v1 flow kept only as a testing aid until go-live. Tenders and the other terms stand.** Plan: `shareat-coord/specs/686-v2-together-retire-v1-bridges.md`.

> **Living document.** This exists because in this domain the obvious reading of a name is
> often wrong, and an agent that guesses writes confidently incorrect code.
>
> **Add an entry the moment a term surprises you.** That is the trigger — not "is this
> important", but "did I have to go read code to find out what this meant".

| Marker | Meaning |
|---|---|
| ⚠️ | **The name lies.** The obvious reading is wrong. Read before using |
| ✅ | Verified in code on the cited line |
| 🔸 | Business usage, from Ian — not a code artefact |

---

## ⚠️ The five that have already caused errors

### `dineInSales` ⚠️ ✅

**Means: unlimited-package sales only.** *Not* "all dine-in".

```ts
// POS/src/lib/analytics/daily.ts:263
const isDineIn = r.sessionMode === 'package_dinein';
const mode = isDineIn ? "dineIn" : "walkIn";
```

À la carte and online both fall into `walkIn`. ERP does not compute this field — it pulls it
from POS. Consequence: it maps straight to account **4100 (dine-in, unlimited)** with no
reconstruction needed.

### `takeOutSales` ⚠️ ✅

**A residual, not a measurement.** `Math.max(0, totalGross - dineInSales)`
(`POS/src/app/api/external/sales/route.ts:53`). It absorbs everything `totalGross` counts that
`dineInSales` does not — today that is à la carte only, because no online orders exist yet.
**Never treat it as a revenue figure on its own**; treat a non-zero value as a reconciliation
signal.

### `deliverySales` ⚠️ ✅ — **means neither delivery NOR one consistent thing**

**Two different meanings depending on which document wrote it**
(`ERP-rebuild/src/lib/financial/sales-report/derive-totals.ts:88-96`):

| Document | What `deliverySales` actually holds |
|---|---|
| **DAY doc** | *"the full channel sum + branchDelta (i.e. **it currently equals `totalSales`**)"* — a duplicate of the total, **not** delivery |
| **SHIFT doc** | `nonRemittedChannelsTotal` = `max(0, totalSales − remittedChannelsTotal)` — the channels whose money never reaches the till (Foodpanda, Grab, …) |

⚠️ The day-doc behaviour is a known wart frozen in place — *"preserved verbatim so create and
adjust agree."* **Never read this field as delivery revenue.** The useful concept underneath is
**non-remitted channels**, which is what `SalesChannel.isRemittedDaily` decides.

### `dineInSales` — ⚠️ ALSO means something different in the ERP than in POS

The entry above defines POS's meaning (unlimited-package sales). **The ERP's sales-report form
stores something else in the same field:** *"Stored `dineInSales` — the **remitted-daily
channels**"* (`derive-totals.ts:83-85`). **One field name, two meanings, depending on which system
wrote the row.** Anything reconciling ERP against POS must know which it is holding.

### `cashPayments` ⚠️ — a floored residual, not a measurement

*"cash is DERIVED: remitted channels − online − credit − other, floored at 0"* (`derive-totals.ts`).
**Flooring at zero hides a negative**, and a negative here would be a real signal that the tender
figures disagree. Same family as `takeOutSales`: a residual wearing a measurement's name.

### `creditCardPayments` ⚠️ — **always 0**

*"Always 0 — card tenders are captured through the online accounts."* The field exists; nothing
populates it. Do not build a card-tender breakdown on it.

### `sessionMode` ⚠️ ✅

Two values only: `'package_dinein' | 'alacarte'`. **Walk-in à la carte and in-store take-out
are the same value** — there is no take-out flag anywhere in POS. Online orders live in a
separate `onlineOrders` collection and get `sessionMode: 'alacarte'` hardcoded onto a
synthesised receipt. See DEF-004, DEF-005.

### `session` ⚠️

**A group of diners at a table**, from seating to payment. **Not** an auth session, not an HTTP
session. When you mean authentication, say *auth session* explicitly.

### `shift day` ✅

**05:00 → 05:00 Manila.** The attendance calendar, and **not** the financial business day, which is
midnight-based. A closing staffer who punches out at 01:30 belongs to the shift day they *started* —
so that one punch sits on the **previous shift day** and the **current business day** at the same
time.

⛔ Two calendars, one repo. `toShiftDay` lives in `packages/domain/src/attendance/shift-day.ts`,
`toBusinessDate` in `packages/core/src/datetime.ts`, and `ShiftDay` / `BusinessDate` are **separate
branded types** so passing one where the other belongs does not compile. v1 made the same
distinction and wrote down why it named the field `sessionDate` rather than `dayKey`
(`ERP-rebuild/src/lib/attendance/shift-day.ts:3-6`).

### `punch` ✅

**One raw credential presentation at a terminal** — "this person presented this credential at this
device at this time". A **fact**, never an outcome: a punch carries no hours, no lateness and no
pay. Postgres adjudicates (bible §5.1). The direction the staffer pressed is stored as
`assertedIntent`, and the name is the specification: the device asserts, the server decides.

### `attendance day` ✅ ⚠️

The **adjudicated** result for one person on one shift day — hours, breaks, night differential,
anomalies.

⛔ **Never called a "session".** `session` above already means *a group of diners at a table*, and
`packages/db/schema/sessions.ts` already took the second meaning for auth. v1's `attendanceSessions`
would be the **third** meaning of one word in one system.

### `receiptSeq` ⚠️ ✅

An integer written by **two different allocators from non-comparable sequence spaces** — a
server-arbitrated counter when online, a per-device daily counter when offline. Refunds write
`0`. **It is not a per-store monotonic key**, despite looking exactly like one. DEF-001,
DEF-002.

---

## Sales and service

| Term | Meaning |
|---|---|
| **unli / unlimited / package** 🔸 | The core product: unlimited samgyupsal, fixed price per head, variable consumption. Its margin moves with *how much people eat*, which is why it gets its own revenue account (4100) |
| **à la carte** 🔸 | Ordering individual items rather than the package. Sold both dine-in and take-out |
| **take-out** 🔸 | Always items / à la carte — **never unli**. Includes delivery: *delivery is a mode of take-out, not a third channel* |
| **refill** ✅ | A repeat serving within an unli session. Cooldown **60s, anchored on SERVE not order**, with two safety valves (10 min "still in kitchen", 20 min "first serving pending"). All magic numbers in app code today — DEF-021 |
| **addon** ✅ | An extra item bought during a package session. Counted into `dineInSales` via `dineInAddonSalesAmount` |
| **kitchen ticket** ✅ | The kitchen's copy of an order. `billOnServe: true` means **no bill line exists yet** |
| **billOnServe** ⚠️ ✅ | **The bill is created on SERVE, not on order.** Recognise revenue at order instead and unserved orders become revenue. `POS/src/lib/kitchen/customer-order-billing.ts` |
| **void** ✅ | Cancels the *sale*. In POS a void is a status flip on the same document, not a reversing entry |
| **refund** ✅ | A separate negative receipt referencing a parent. Currently mints colliding numbers — DEF-001 |
| **re-ring** ✅ | A corrected receipt replacing a voided one; consumes the retained void cash |
| **voidCashRetained** ⚠️ ✅ | Cash collected on a voided receipt and **not refunded**. It sits in the drawer backing no sale, so ERP carries it into expected remittance and books it to a suspense liability |
| **comps** 🔸 | Complimentary items. **Contra-revenue** (4950), confirmed by Ian — not marketing expense |
| **day feed** (T-375, testing aid until go-live, row 523) | The stored, immutable copy of one POS v1 response for one store-day (`pos_v1_day_feeds`): the exact text, its parsed form and a sha256. A sales day on a linked store is DERIVED from it and nothing else. Append-only: every fetch is a fact, none is edited or de-duplicated. Interim — retired per store at P2, when that store's sales reach Postgres directly (ADR-015) |
| **linked store** (T-375, testing aid until go-live, row 523; Lipa's row stays until 31 Dec 2026, do not unlink) | A store with a row in `pos_v1_store_links`. **That row is the whole switch** — no flag, no env var. Linked: its sales days are imported from POS and never typed. Unlinked: today's typed path, labelled "Typed — store not linked to POS" |
| **unlinked store** (T-382, testing aid until go-live, row 523) | A store whose `pos_v1_store_links` row has `unlinked_at` set. It takes typed sales days again; days already imported from POS stay as they are (verified ones frozen by the 0185 lock, hardened by 0187). Its row keeps its POS id, so no other store can link that POS store. An admin can relink it (an UPDATE of the same row). "Linked" means a LIVE row |
| **tender (master)** (T-375) | A store's tender definition (`tenders`): a name, `cash` or `wallet`, the money account a wallet pays into, and how POS v1 spells it. **Not** `sales_day_tenders`, which is one day's wallet rows (where that day's money went). The master is what a till will sell against; `sales_day_tenders` is what a day recorded |
| **payment option** (T-629) | One of the ORG's master list (`payment_options`): Cash, GCash, Maya, QRPH, Credit card, Debit card. It owns the NAME and the KIND (cash or wallet). A store switches it on by holding a `tenders` row for it (so a tender IS the store's switch); `tenders.name` / `tenders.kind` are a mirror a trigger keeps equal to the option. Group company-wide by `payment_option_id`, never by tender name |
| **platform sales** (T-375) | Foodpanda, Grab and similar: typed per day on the store's NON-remitted channels, kept outside the figures POS derives. One removable seam, until platforms are rung through POS |
| **side (refill) = "Other refill"** ⚠️ (T-682) | `items.refill_is_side` / `isSide`. ⚠️ Means **Other refill**: a refill not tied to a meat (rice, cheese, future non-meat refills) — the v1 term. A refill is a meat by default. **Never shown as "Side"** to a person (ERP menu, package Edit window, POS refill screen, customer app). Data and code names stay `isSide`/`side` — no migration. It is not a menu category called "Sides" (that is an unrelated item category) |
| **wholesale (item flag)** ⚠️ 🔸 (T-443) | `items.sellable_wholesale`. ⚠️ Not "sold in bulk": it means the item may be sold to **another store, a franchisee or an outside buyer (e.g. Xlice) — anyone who is not a diner**. The commonest case is the commissary (Lipa) selling to the company's own branches. The word is kept in code and in `soldAsLabel`; screens say "Sold to other stores or buyers (wholesale)". v1 called the own-branch case commissary → branch sales (`computeBranchPrice`) |
| **variation (item)** (T-443) | An item grouped under a top-level parent through `items.variant_of_item_id` (`Kimchi 250g` under `Kimchi`). ⚠️ **Each variation is a full item** — own code, stock, price history — not a pack size of one pool (Ian, R-A). One level only; a variation has the same kind as its parent. Not `purchase_unit` (the item's pack, T-795) and not `parent_slab_item_id` (slab to slices) and not `menu_item_variants` (the MENU side) |
| **store charge / `charge_total` / `amountDue`** ⚠️ (T-627) | An extra amount a cashier adds to a bill for things outside the menu (leftover food, an extra griller): pesos, or a percent of the bill after discounts, once per bill (T-776). ⚠️ **Not a service charge unless it is marked "Service charge for staff"** (none is collected for now) and **not part of `total`**: charges come AFTER discounts and VAT, outside the VAT base, never discounted, never in the senior/PWD base. On a receipt `total = subtotal - discount_total` still holds; `charge_total` sits beside it and **`amountDue` (priceSession) = total + charge_total** is what the customer pays. `pos_day_closes.gross_total` and the Z's `grossTotal` are what was BILLED (total + charges); the sales day books them as `other_charges` (4500), except a charge marked "Service charge for staff", which goes to `service_charge` (2160) |
| **reservation deposit / `deposit_applied` / `deposits_applied` / account 2170** ⚠️ (T-628) | Money a customer paid ahead to hold a table. ⚠️ **Not sales and not income** when taken: it is a liability (**2170 Customer deposits payable**) until it is applied to the bill, refunded or kept by a manager (then 4500). Its balance is **derived** from the append-only events (taken - voided - applied - refunded - kept), never stored. `pos_sales_receipts.deposit_applied` is the part of a bill paid from it (a payment line "Deposit", **not** a tender row); `sales_days.deposits_applied` is the Z total, posted `Dr 2170` by `routeSalesDay` as a tender of the sale. Taken / voided / refunded / kept post beside the Z of the till that moved the cash (`pos_deposit` entries), so the drawer matches the day the cash moved. A void is refused once applied; a cancelled or no-show reservation with money held cannot close until a manager refunds or keeps it, with a reason |
| **`voucher_discount`** ⚠️ (T-801) | What a percent or peso voucher took off a bill, after the line discounts and before a loyalty reward: `total = subtotal - discount_total - voucher_discount - loyalty_discount`. On receipts, the Z and the sales day; posts **Dr 4920** contra-revenue. ⚠️ **Not in `discount_total`**, and not a free-item voucher, whose lines are 0.00 and whose food cost is marketing (6650) |
| **pack** (`purchase_unit` + `purchase_factor`) ⚠️ (T-795) | A container an item is bought or sold in: "1 pack = 6 pcs". One per item. ⚠️ **Never a second stock figure**: stock, and every quantity on an order line, stay in the item's own unit, so 4 packs of 6 are stored as 24. Not a **variation**, which is a separate item with its own stock |
| **`pack_unit` / `pack_size` / `pack_rate` (trade order line)** ⚠️ (T-795) | Set only on a line sold by the pack: the kind of pack, how many units were in it, and the price of one pack, all as they were when the order was saved. ⚠️ On such a line **`rate` is only information** (the pack price divided by its size, rounded); the bill is packs x `pack_rate` |
| **refunds (sales day)** (T-375) | `sales_days.refunds`: POS refunds of the day, **contra-revenue 4950**, on a feed-sourced day only. **Never `comps`** — comps keep their meaning (complimentary items). Derived as the amount by which POS's method totals exceed its paid total, above the rounding band |

## Money and books

| Term | Meaning |
|---|---|
| **journal entry** | The whole transaction: a header plus **two or more** lines that balance. In the legacy ERP an "entry" was a *single leg* with no header — the root defect (DEF-006) |
| **leg / line** | One account movement. v2 stores explicit `debit` / `credit`; v1 stored `direction: in\|out` and derived the rest from an account-name prefix |
| **goods** (T-785) | Stocked items bought: typed once on the goods form, they go into Receiving (Dr 1310/1320/1330 · Cr 2120) with their bill and payment. Their cost counts when used, not when paid |
| **waiting** (T-785) | Goods on hand in a store's Receiving room: recorded, counted as the store's stock, but usable only after a second person counts them into a room. The number is shown only to a manager and to whoever recorded the goods |
| **put in a room** / `putAway` (T-785) | The count that moves waiting goods into a room. It is an ordinary transfer out of Receiving, the only one there is. Its tries are kept in `stock_putaway_counts` |
| **other expense** (T-785) | Everything that is not stocked items (rent, gas refill, repairs). Its expense debits its category's account as always |
| **nominal ledger** | The revenue and expense accounts. **The legacy system has none** — the P&L is a hand-maintained scan list. Building one is the reason this project exists |
| **control account** | A summary account (AP, AR, Inventory) that a subsidiary ledger must reconcile to. The legacy system has none: `ap__{supplierId}` *is* the account, so "AP total" is just a sum with nothing to check it against |
| **posted vs draft** | Draft is a worksheet; posted is a financial fact. **Posted records are immutable** — corrections are new reversing entries, never edits |
| **reversal** | A new, dated, opposite entry that unwinds a posted one. **Not** the same as a void, which cancels a document |
| **contra-revenue** | Reduces revenue rather than being an expense: discounts (4900), returns and comps (4950), loyalty points redeemed (4910), vouchers redeemed (4920) |
| **normal balance** | Whether an account naturally carries a debit or credit. **A declared column in v2** — never inferred from a code prefix, which is how the legacy system got it wrong |
| **fiscal period** | A dated window with status `open` / `closed` / `locked`. No posting into a closed period **by any ordinary path**, including crons and ETL. ⚠️ **The one way in is the admin override** (bible row 193): `admin` and `super_admin` only, a typed reason, an audit row, and the exemption dies with the transaction. The period stays `closed`; reopening is still not built |
| **trial balance** | The one-query check that total debits equal total credits. Must pass at any moment |
| **legacy_code** | The old system's account identifier, kept on the new account so migrated data can be traced back |
| **management ledger** 🔸 | What this system is. **Not a statutory filing basis.** VAT here is a label; reported sales are not all sales. Never label or export output as BIR-ready — bible §13 row 75 |
| **statutory payment** (T-193) | Paying SSS, PhilHealth, Pag-IBIG or BIR what payroll withheld and owes (the credit `postPayRun` leaves in 2210-2240). Stored in `statutory_payments` (+ `statutory_payment_lines`, one per store); what is owed is derived from posted payslips, never stored. **Not a remittance:** "remittance" is the cashier's handover of a day's takings (`packages/domain/src/remittance/`), and no statutory table or file is named with that word. Source type `statutory_payment`; penalty books to 6810 |
| **receipt** ⚠️ | **Two unrelated meanings across the reference repos.** In POS/CUSTOMER/a sale, a receipt is the customer-facing proof of a **sale** (`receiptSeq`, `receiptId` on a sale/kitchen ticket — see the entry above). In ERP-rebuild's AP module, `ReceiptPlain` (`types/index.ts:441`) is a **supplier invoice** — what a supplier bills you, broken into one or more `expenses` postings over time. **v2 never uses "receipt" for the supplier-invoice sense** — that table is `supplier_invoices` (T-130) precisely to avoid this collision. If you mean the sale-side document, say *sales receipt*; if you mean a supplier's bill, say *supplier invoice*. Never bare "receipt" in this codebase |
| **owed** (remittance) ⚠️ | What a store's cashier still has to hand over **for one date**, cash and online: the sum over the cashier's accounts (the drawer and each wallet) of that account's net movement that date, **never less than zero per account**, minus what posted remittances already allocated to it (T-777 WO-32). A drawer that paid out more than it took in lowers no wallet, on that date or another; `shortfall` is that amount, and `movement` stays the net of all accounts. Derived on read in `repo/remittance.ts`, never stored. A date can owe money whether or not anyone has verified its sales day |
| **remittable** ⚠️ ⛔ | **Not "this money may be remitted."** It is `sales_days.status = 'verified'` for that date (`repo/remittance.ts:99`): a statement about the **sales day**, not about the cash. A day that is not remittable can be holding real cash in the drawer right now, and the remittance screen shows that cash anyway |
| **settleable** | A date a handover can be applied to: `remittable` **and** `owed > 0`. `createRemittance` allocates oldest-first across settleable dates only, up to the day picked under Covers when one is picked, and refuses before any write when there are none |
| **variance** (remittance) ⚠️ | **Signed.** Handed over minus what the settleable days it covers owed: **negative is short, positive is over**, zero is an exact match (`remittance/allocate.ts`). `varianceDayId` says **where** the arithmetic put the difference (the last day that owed anything), **never who** caused it |
| **float** (till) | `money_accounts.float_target`: the amount a cashier drawer is meant to keep (at most one per store). At a float store a handover carries only what the verified days owe, and the float stays in the drawer; extra float goes back to the office as a transfer |
| **overdraft** (money account) | An outflow that would take an account below zero. A property of the **account**, not the feature (bible rows 154, 161): a **cashier** drawer is warned and still posts (its sales are not in the books until verify), down to a per-account cap admin sets; an **office** or **staff** account is refused |

## Identity

| Term | Meaning |
|---|---|
| **person** | One **human being**, independent of how they authenticate. A staff member who is also a loyalty customer is **one** person |
| **`display_name`** ⚠️ | A person's name as shown everywhere. Since T-438 (migration 0207) it is DERIVED when `last_name` / `first_name` / `middle_name` are set: `Last, First M.` (the CHECK `persons_name_parts_check` enforces it). Legacy rows, terminals and the usage author have NULL parts and keep a free-text `display_name`; parts are never guessed from it, they are retyped once on the staff page |
| **person_identity** | One way a person is recognised: `firebase_uid`, `phone`, `email`, `staff_no`, `device_hash`. Many per person. **Phone is an identity, never a primary key** — it changes. DEF-009 |
| **Employee ID** ⚠️ | T-464. What a staff member types on a PAIRED POS tablet: the NUMBER of the badge code `employments.staff_code`, 1-3 digits (`7`, `07`, `007` all mean `SE-007`). It is **not** `person_identities(kind='staff_no')` (nothing writes that kind; it is unique globally, not per store). The code is ALWAYS allocated by `allocateStaffCode` (never typed), always `SE-` + 3 or more digits (CHECK, migration 0212), and no two codes at one store share a number. It names an employment AT THAT STORE, so a person at two stores has two Employee IDs |
| **tablet** (was: paired tablet / pairing) | T-464, reworded by T-667 S5. A store tablet that a manager or admin set up ON the tablet (`pos_tablet_pairings`: one live row per store until S6). On screen it is always **tablet**; "pair", "pairing", "terminal", "device" are schema or code words only. The browser holds a random secret in the httpOnly cookie `shareat_pos_tablet`; the server stores only its keyed hash. **Removed** by a manager on the Tablets page (`/settings/tablets`, retype its name) or **replaced** at set-up; a tablet **not used for 30 days** stops working and shows the amber "Not used for 30 days" state until it is set up again. Gated by `pair_pos_tablet` (the capability word is unchanged) |
| **tablet job** | T-667 S5 (the word); S7 builds it. What a tablet is for: **Cashier** today; **Kitchen** and **Server** from S7 (one job per tablet, enforced on the server). A tablet's job only ever narrows what a signed-in person may do, never grants. The Tablets page shows who can use which job as chips (`record_sale` → Cashier) |
| **staff vs diner** | A *role*, not a table. Both are persons |
| **platformAdmin** ✅ | A Firebase custom claim granting cross-store admin. Distinct from `staff/{uid}.status === 'active'`; either passes CUSTOMER's admin gate |

## Places and structure

| Term | Meaning |
|---|---|
| **org / organization** | The legal entity. One row today; SEBN reserved as the second |
| **store / branch** | A trading location. `store` is the schema word — prefer it. Every store-scoped table carries `store_id` |
| **commissary** 🔸 | A store that produces and dispatches to other branches rather than serving diners. `storeKind === 'commissary'` |
| **branch sale** | Commissary → branch dispatch booked as revenue. System-booked, never typed into a form |
| **channel** | Where an order came from — walk-in, Grab, Foodpanda, branch sales. **A dimension (`channel_id`) on journal lines, not a set of accounts** |
| **Lane A / mirror** | Postgres → Firestore, server-written, **client read-only**. Staleness is expected and tolerated |
| **Lane B / inbox** | Device → Firestore, **append-only**. Raw facts only, never computed outcomes. The server adjudicates |
| **the four verbs** | How anything is carried across from a reference repo: **duplicate** what's good, **correct** what's wrong, **add** what's missing, **delete** what's redundant |
| **reference repos** | `ERP-rebuild`, `POS`, `CUSTOMER`, `Shareat Website`. **All four are READ-ONLY.** Nothing is ever fixed at the source — findings go to `DEFECTS-REGISTER.md` |

## Repo names — the trap

| You read | It means | Actual path |
|---|---|---|
| **v1**, **the legacy ERP**, **the old system** | The live production ERP being replaced | `webapps\ERP-rebuild` |
| **the reference repos** | All four read-only sources | `ERP-rebuild`, `POS`, `CUSTOMER`, `Shareat Website` |
| **this project**, **Shareat System** | The rebuild | `webapps\shareat-system` |

> **`ERP-rebuild` is the OLD system.** Its name says "rebuild" because it was itself a rebuild
> of something older. A cold agent reasonably reads that folder name as *this* project and
> starts editing a live production system. **It is read-only, like the other three.**

## Slicer pay (T-635)

| Word | Means |
|---|---|
| `performed_by_person_id` | who sliced a slice record; NOT `created_by` (whoever typed it) or `posted_by` |
| `confirmed_by_person_id` / `confirmed_at` | another staff member checked the slicing; never the slicer; cleared by an edit |
| `is_paid` (production line) | an OUTPUT line the slicer is paid per kg for; false = re-cut or trimming |
| `paid_by_pay_run_id` (production record) | the posted pay run that paid it; set on post, cleared on void; while set the record cannot be edited or voided |
| `slicer_pay` (payslip) | per-kg pay in gross, NOT in `basic_pay` |
| `worked_as` (punch / day / adjustment) | `regular` or `slicer`. The punch carries what the person chose at clock-in (null = no choice = regular); the day's value is DERIVED on every recompute (first clock-in, or a live `worked_as` adjustment); a `slicer` day pays 0 from the daily rate |
| `isSlicer` (roster mirror document) | the offline kiosk asks only these people "Working today as: Slicer / Regular staff" |
| `slicer_days` / `slicer_earlier_records` (payslip) | days paid as slicer days (`days_worked` is the REGULAR days); records paid that were confirmed late, from before the period |

## Words we deliberately avoid

| Don't say | Say | Why |
|---|---|---|
| "v1" for this project | **legacy ERP** / **Shareat System** | "v1" means the legacy ERP in ~170 places. This project has no version number |
| "dine-in" for a metric | name the account — 4100 unli, 4150 à la carte | "dine-in" is ambiguous exactly where it matters |
| "sync" between apps | **publish** (Lane A) or **ingest** (Lane B) | "Sync" implies bidirectional. Nothing here is bidirectional |
| "the API" | name the app and route | Four apps had eight cross-app routes. Ambiguity here caused real bugs |

## December 2026 additions

| Term | Meaning |
|---|---|
| **voucher** (T-729, T-801) | A one-time code for a promo or a complaint. It gives free à la carte items, a percent off or pesos off. ⚠️ **Two kinds in the books:** free items go on the bill at ₱0 and their food cost is marketing (6650); a percent or peso voucher is a discount (`voucher_discount`, 4920). Not loyalty. Used once; an unpaid void gives it back, a paid bill keeps it used. Issued on the Vouchers page |
| **loyalty points** (T-734) | Points a member earns on what they actually paid: the paid pesos divided by the pesos-per-point rule, rounded down (100 pesos a point by default). Earning posts nothing; points are units, not pesos |
| **reward code** (T-734) | A 6-character code a diner makes from points. The cashier types it on the bill as a bill-level discount, taken after other discounts. The points are held until the bill is paid. Different from a voucher |
| **card code** (T-758) | The code a cashier gives at the till so a customer can open or claim a loyalty card in the app, for their own phone number only. 8 characters and 15 minutes by default. Not the reward code, which takes points off a bill, and not the table code |
| **pending order** (T-787) | On a dine-in table, an order with something still to serve (refills included) or a phone order not yet confirmed or declined. While there is one, Pay and Void table are off. Take-out has none |
| **Supplier owes · Missing · Wrong entry · Add goods · Ignore** (T-785) | A manager's choices on the Deliveries Waiting tab when a count did not match: return the missing goods to the supplier, write them off, void the delivery and type it again, record the extra goods, or close the difference with no stock change |
| **lobby** (T-741) | The diner app's waiting line: a party checks in and the cashier seats them from the POS. Per store: on or off, paused, most waiting parties (60 by default), largest party (30), and the birthday-song and discount-claim switches |
| **table code** (T-721) | The 6-character code on a table's slip. A diner types it, or scans the QR, to join that table in the diner app |
| **From phones** (T-723) | The POS list of what tables asked for on their phones: orders, Call staff, Add griller and bill requests |
| **Settling** (T-738) | The POS table tag after the diner taps "Request bill" in the app. The payment screen shows "Bill requested" with the time |
| **price setup** (T-701) | A named rule (Fixed, Cost + ₱ or Cost + %) with optional per-item exceptions, for charging wholesale customers or the franchise. The default setup serves customers who have none. An item with no exception and no rule is refused |
| **kitchen station** (T-702) | The kitchen screen that receives an item's orders at a store. An item needs one before it can be switched on |
| **Last day on v1** (T-724) | One date per store (Settings, Old POS link). After it, sales are no longer copied from or sent to the old POS. Empty means the store is still on v1 |
| **review days** (T-699) | The Review days tab of Channel settlements: days that need work show first; booked days are folded and open on request, 50 a page |
| **salary advance** (T-678) | Cash given to a colleague, recorded at once, with no approval. Payroll takes the amount the person running payroll types for each person. It is not a loan (loans are separate) |
| **filed overtime** (T-743, T-744) | Overtime a manager enters by hand for a day with a written reason, 0 to 720 minutes. Paid in full, not capped at the clock. The clock's own overtime never pays. Slicer days cannot have it |
| **block (a permission)** (T-688) | Switching one permission off for one person while the rest of their job keeps it. Shown as "Off for this person" and needs a reason |
| **shared staff** (T-708) | One person employed at two stores: one staff code, no overlapping hours, and an advance owed at one store can be repaid at the other |
| **licensee** (T-693) | A separate company (Shareat Davao) that uses our system and pays a percentage of its gross sales each month, with no VAT. Not a branch or a franchise. We see its sales only. The monthly fee is a draft and posts nothing yet |
| **partner company setup** (T-694) | The super admin screen that sets up a Franchise or a Licensee in one guided form: it shows a plan first, then creates, and can finish a half-made company |
| **replay** (T-725) | Copying records from the old ERP into this system, record by record, so the two can be compared to the centavo. A record the old ERP changed afterwards shows as changed in v1 |
| **daily review** (T-717) | A morning list of what stores recorded the day before that deserves a human look. It only reports; it never changes anything |
| **waiter tab** (T-681) | The fourth POS tab, where the waiter counts guests blind, sends refills and add-ons, and asks for a change. The first count is locked |
| **Ask manager** (T-742) | The till button that sends a refund or deposit request to the POS fixes page, where a manager approves or declines it |
| **Admin bypass** (T-698) | An administrator's button to book a channel-settlement day before earlier days are decided. Only when that day balances to 0.00, and with a reason |
| **Not sending** (T-663) | The POS status when waiting sales cannot be sent for a reason other than lost internet. Tell a manager |
| **linked tablet** (T-766) | A tablet added under Settings, Tablets with Add tablet: a QR code, 4 digits a manager types, then Approve. Its POS switch allows cashier sign-in; its Clock switch makes it a clock-in tablet too |
| **wrong-passcode stop** (T-761) | Five wrong passcodes for one Employee ID at a store stop that ID on the clock and the till until a manager presses Clear on the person's staff page, or a day passes |
| **All stores** (T-764) | The top-bar store picker choice that shows every store you may see, on pages that can show several stores |
| **top-bar store** (T-771) | The store picked in the ERP's top bar. It is the working store of every page, report, list and form; no form has its own store box. On a tablet the working store is the store the tablet is linked to |
| **Knowledge document** (T-752) | A company document (such as a manual) the owner adds in Settings, AI hub, Knowledge for Ask ERP to answer from. Draft until approved; Retired ones are no longer read. Its audience is Everyone, Managers or Owner only |
| **attendance policy** (T-771) | A store's attendance and pay-period settings on Settings, Attendance & payroll. A store with none is set up by hand with the Set up button |
| **Staff pages switch** (PR #658) | On Settings, Staff pages, the two switches per page, Managers and Staff, that choose who sees it. Staff on means Managers on; admins always see the page. Today only Leave has one |
| **Covers / Has funds, short / Empty** (PR #654, #661) | The three groups of a Pay from list, by the account's live balance against the amount typed. Taking more than the balance gives a warning, or a block on accounts that may not go below zero |
| **More menu / Decide window** (T-767) | A row's extra buttons beyond the first three sit in its More menu. An approval opens in a Decide window that shows any refusal inside it |
| **seating counts** (T-775) | What the kitchen brings to a new table, such as Rice and Cheese, counted by the cashier when seating it. Each starts at the number of guests. The company list (at most 4 on) is in Settings, Reason lists. Not a refill and not the guest count |
| **Save all / draft count / blank** (T-783) | On a stock count each typed number is a draft that saves by itself and changes nothing in the books. A blank means not counted yet. Save all names the blanks, saves them as 0 and locks the count. The opening count and the everyday count both work this way |
| **Freeze hours / Cancelled (time limit)** (PR #660) | How long an open stock count may keep its rooms frozen (24 hours unless changed, at most 48). When the time runs out the system cancels the count, frees the rooms and posts nothing |
| **usual items** (T-784) | Up to 3 items shown first on a new delivery: the ones in most of the chosen supplier's deliveries in the last 180 days |
| **Top up / float shortfall** (T-777) | How far the cashier drawer is below its set float on Remittance. Top up opens a transfer from office cash for that amount |
| **Copy v1** (T-777) | The button on Money accounts that copies a store's cash and online accounts from the old system and links each to an account here |
| **No bill yet / Add bill** (T-785) | A delivery can be saved before its bill comes. The goods are in stock and the company shows them as received but not billed. Add bill on the delivery records the bill later; only the prices may differ |
| **price difference on a bill** (T-785) | The bill came at another price than the delivery. The part for goods still on hand changes their cost; the part for goods already used goes to purchase price variance |
| **Void delivery** (T-785) | Undoes a delivery: its goods leave stock and its entry is reversed. Only before any of the goods were used, sold or returned. The bill is voided after it |
| **Covers (a handover)** (T-777) | On Remittance, the last day a cash handover is for; older owed days are always included. A shortage is recorded on that day, and later days stay owed. Not the "Covers" group of a Pay from list |
| **shift checklist: Missing · Sent back · Sent · Accepted** (T-779) | The duties a shift ticks off each day at a store. Missing: not sent yet. Sent: waiting for a manager. Sent back: a manager wants some items done again. Accepted: finished, and it never changes |
| **Settled (a cash request)** (T-777) | Nothing of the cash is still out: it was all spent, handed back, or recorded as short. A request spent to zero reads Settled by itself, and opens again if one of its expenses is voided |
| **Service charge for staff** (a switch on a store charge) | Marks a charge as money held for staff (account 2160), not income. Off unless an admin turns it on. A refund of it lowers what is held for staff, not sales. Other store charges are other income (4500) |
| **manual cost / delivery cost** (Prices page) | Delivery: the cost the system knows for the item. Manual: a cost a person typed in Cost & price setup, used instead of it. Margin and the cost rule use whichever is in force |
| **Price setup (the column on Prices, Menu tab)** | An item's cost plus a markup in pesos or percent, rounded up to a whole peso. ⚠️ Not the Price setups tab, which holds the rules for wholesale customers and the franchise |
| **Inherits main** (Prices page) | A size that copies its main item's selling price and changes with it. A size with its own different price does not |
| **online order** (T-778) | An order from the website shop, for pickup or delivery, à la carte items only. On the till it is on the Online tab: Waiting, Preparing, Ready. Not a phone order from a table (From phones) and not Grab or Foodpanda |
| **Take back (an online payment)** (T-778) | Undoes a Confirm of a wallet payment on an online order, with a reason. It moves no money: send it back in the wallet app yourself |
| **Service speed: median, P90, on time** | Median: half were faster, half slower. P90: 9 of 10 were at least this fast. On time: served within the "Minutes to cook" of the order's own kitchen station |
| **Set aside** (T-792, POS fixes) | Something a tablet did with no internet that was refused later. It waits on POS fixes until a manager taps Try again or Discard. A discarded one is kept on record but not counted. Not the same as "Not sending", which is a sale still waiting on the tablet |
| **price while off** (T-797) | A price saved for the store or online while the item is not on sale there, shown in gray with "Off" or "Not online". ⚠️ Having a price does not mean it is on sale: only the On or Online switch, or saving on the Prices page, does that |
| **own online price / Same as store** (T-794) | Own: an online price a person typed; it stays when the store price changes. Same as store: the online price follows the store price. Emptying the online box on Menu gives Same as store |
| **taken off the bill** (T-800) | Guests a manager took off a package that was already served. The bill charges fewer guests, but what the kitchen served stays recorded. Not a void and not a discount |
| **Remitted / Partly remitted** (Remittance) | Remitted: no account, drawer or wallet, still owes for that day. Partly remitted: something was handed over and at least one account still owes |
