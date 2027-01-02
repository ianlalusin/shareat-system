# Lipa switch day: Monday 1 February 2027

One dated list for all three apps: ERP, POS (with the clock) and the customer app. **Owner:** Ian decides go or no-go. Written 23 Dec 2026 (BOSS).

Last day on the old system: **Sunday 31 January 2027** (bible row 583). Lipa moves ERP, POS and customer app together (row 523).

This list says **what, when and who**. The detailed clicks stay in the older runbooks and are linked. Where a date here differs from `pos-lipa-switch.md` or `pos-go-no-go.md` (both written for December), **this file wins**.

"Admin" = Ian or a super admin. "Manager" = the Lipa store manager. "Server" = a command on the production server, which Ian runs with ASSISTANT.

## 1. By Fri 8 January: everything is switched on
| # | Step | Who | Done when |
|---|---|---|---|
| 1.1 | Server settings for the customer app: `DINER_JOIN_SECRET` (32+ characters, the same on ERP and customer app), `DINER_ORG_ID`, `DINER_BASE_URL` = `https://order.shareat.net`. **Only after T-758 is live**: set earlier, sign-up opens without a card code | Server | A table QR shows on the POS |
| 1.2 | Check which timers are on: `systemctl list-timers 'shareat-*'`. Needed: attendance sweep, fiscal period seed, month end and its retry, lobby nightly, tablet nightly, sold-out day start, orphan file sweep, Firestore relay, count expiry sweep (new, PR #660) | Server | Each shows a next run time |
| 1.3 | Backups: the nightly database backup and the weekly restore drill (`docs/ops/README.md`, "Backups") | Ian says yes, then Server | One backup file AND one restore drill passed, with dates |
| 1.4 | Memory: run `free -m` in a busy hour | Server | At least 500 MB available |
| 1.5 | Lipa's menu, prices, tables, stations, payment options and discounts are loaded and checked (`pos-lipa-switch.md` A2 to A3b) | BOSS + Manager | `pos:setup-check` says OK on every line |
| 1.6 | Pre-flight is green: Admin > Stores > Lipa > POS pre-flight | Admin | No blocking item |
| 1.7 | Every Lipa person has an Employee ID, a PIN and the right access. Admin > Access defaults has Lipa filled in | Manager | One cashier, one server and one kitchen person each sign in and see their tiles |
| 1.8 | Clock: Settings > Attendance & payroll and Settings > Face clock-in are set for Lipa; the tablet is linked (Settings > Tablets) | Manager | A clock-in and a clock-out show on Attendance |

## 2. Sat 9 to Sun 24 January: prove it on real devices
Lipa's POS mode is **Test**. Test sales never reach the books.

| # | Test | Pass mark | Sheet |
|---|---|---|---|
| 2.1 | **Printing** on the real tablet with the Android app and the Bluetooth printer | Every slip prints once, readable, with the right totals | `pos-lipa-switch.md` B |
| 2.2 | **24-hour soak** on two tablets, including turning the internet off | 0 sales lost, 0 sales doubled | `pos-soak-plan.md`, `docs/ops/pos-v2-soak.md` |
| 2.3 | **Clock**: camera in good and dim light, one wrong PIN, one reload with the internet off (needs T-774) | Every punch arrives once | T-774, T-761 |
| 2.4 | **Customer app** with two real phones: scan the table QR, order, refill, call staff, bill, feedback. Then the lobby waiting line | Each request reaches the POS; the bill matches | `docs/ops/customer-lobby-runbook.md` |
| 2.5 | **Pay run**: one real Lipa pay period, compared with the old one | Same people, same hours; every difference explained | |

A failed test is fixed and run again. Write the result and date into `pos-go-no-go.md`.

## 3. Mon 25 to Sat 30 January: last week
| When | Step | Who |
|---|---|---|
| Mon 25 | Run the January replay and read the match page (`/replay`). Fix reds; repeat every day | BOSS + Ian |
| From Mon 25 | Upload the January Grab and Foodpanda files in v2 (Channel settlements, Upload files), then approve the days. The replay does not copy payouts. Files that arrive after 1 Feb go in v2 only | Whoever uploads them in v1 today |
| Wed 27 | **Go / no-go.** Go needs: 2.1 to 2.5 passed, pre-flight green, backup and restore proven, replay reds explained | Ian |
| Thu 28 | Settings > Old POS (v1) link > Lipa > Edit: **Last day on v1 = 31 January 2027** | Admin |
| Fri 29 | Staff briefing (`pos-staff-sheet.md`). Print the roll-back card (section 6) | Manager |
| Sat 30 | Final test sale and refund in Test mode, then no more test sales | Manager |

If the answer is no-go: Lipa stays on the old system, **clear** "Last day on v1", and pick the next Monday.

## 4. Sunday 31 January: closing night
In this order.
1. Close or pay every table on the old POS. (Cashier)
2. Wait until nothing is waiting to send on every old tablet. (Cashier)
3. Print the last Z on the old POS and count the drawer. (Cashier + Manager)
4. Enter and verify the day in the old ERP as usual, with the remittance. (Manager)
5. Count the stock. Keep the sheet; it is the starting stock check for v2. (Manager)
6. Sign the old POS app out on **every** tablet. (Manager)
7. Close every open loyalty visit; no more points on the old app. (Cashier)
8. Run the last replay for 31 January and read the match page: sales, cash, loyalty points, staff advances. (BOSS)
9. Take a database backup by hand. (Server)

## 5. Monday 1 February: opening morning
| # | Step | Who |
|---|---|---|
| 5.1 | `erp2.shareat.net/api/health` says ok; `order.shareat.net` opens | BOSS |
| 5.2 | Admin > Stores > Lipa > New POS > **Change POS mode** = **Live**, live from **1 February 2027**, with a reason | Admin, only after Ian's go |
| 5.3 | Customer app: turn it on for the company (Settings > Business rules > Customer app) and for Lipa (Settings > Customer app). Take the old table codes off the tables | Admin |
| 5.4 | Everyone clocks in on the new clock | All |
| 5.5 | Cashiers sign in with Employee ID + PIN; enter the opening cash | Cashier |
| 5.6 | Watch the **first real table** from seating to receipt: right price, kitchen slip, printed receipt, right payment | Manager + BOSS |
| 5.7 | Closing: Z on the new POS, then **a different person** verifies the sales day | Manager |

⛔ No test sales on 1 February. They would count as real.

## 6. Roll-back card
- **Before the first real sale:** set the POS mode back to Test, clear "Last day on v1", reopen the old app. Nothing is lost.
- **After real sales, before the first Z:** the same steps, but the morning's sales must be typed into the old POS from the printed receipts. Ian decides.
- **After the first Z:** the screen refuses to go back for that day. Stay on v2 and fix forward, or go back from the next business day.
- One business day never mixes two systems.

## 7. First week, every morning
1. The number of receipts and the total match the drawer count.
2. No sale is stuck: the status pill at the top of every tablet does not say "waiting to send", and shows no refused sale.
3. Yesterday's Z is closed and its sales day is verified.
4. Clock-ins match who was on shift.
5. Low-star feedback was read.
6. The nightly backup ran.
7. Anything odd: write the receipt number and tell BOSS.
