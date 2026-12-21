# Ask ERP manual

Plain-words notes for people who use the ERP. Ask ERP reads this file, the glossary and the posting patterns when it answers. If an answer is wrong or missing, fix it in the document it came from.

## What Ask ERP is

Ask ERP answers questions about how the ERP works and about the company's own figures. It answers only from the approved documents and from the screens you are allowed to see. It cannot change anything. It does not show pay, ID numbers or private logins. If it does not know, it says so. Ask one store and one period at a time for the best answers. Questions may be in English or Taglish.

## Who sees what

Each person sees only the stores they are assigned to, and only the screens their role allows. A manager sees the reports for their own stores. Staff see their own screens. If Ask ERP says it cannot show something, the same screen is closed to you in the ERP: ask an admin if you think you need it. An admin can open a screen for one person, or for a whole position under Position access defaults (/admin/access-defaults). To block one permission for one person, open Setup, Users and roles (/admin/users), then the person: the Permissions table has columns Permission, This store, All stores and What it means, and switching off something the job gives blocks it for that person only. Any exception asks for a reason of at least 8 characters, and you cannot change your own. Some screens have their own owners. Vouchers and Adjust points on loyalty: the owner only. Loyalty (/loyalty) and Loyalty members: admin and super admin. Daily review (/daily-review): admin and super admin (a manager only if given). Replay (/replay): admin and super admin only; it cannot be given to anyone else. Licensees: super admin and admin; Licensee sales and Set up a partner company: super admin. Payroll: admin and super admin (others only if their position is given it). Ask ERP reads only what the asker can open, so a manager who cannot open the Balance Sheet or Trial Balance is told they have no access to them. After sign-in everyone lands on Home (/), which shows only the tiles their permissions allow.

## Recording an expense

Open Expenses, then New expense (/expenses/new). Choose the store, the date, the supplier and the category, then the amount. An expense that is a bill to pay later is booked to accounts payable. An expense paid by a staff member out of their own pocket is a reimbursement (/expenses/reimbursements). Bills that repeat every month are set up under Recurring expenses (/expenses/recurring) and drafted for you. A budget cap on a category only warns; it never blocks an expense.

## Cash requests

A cash request (/cash-requests) is money given out ahead of a purchase. It must be liquidated afterwards: the receipts are recorded and any change is returned. A cash request not liquidated for a long time shows up in Findings.

## Suppliers and bills

Suppliers are under Accounts payable (/ap/suppliers). The bills still owed are on /ap. Everything the company still owes in one place (bills, loans, other obligations) is on /liabilities/unpaid. Wages are not part of what Ask ERP shows.

## Reading the money: reports

- Income Statement (/reports/income-statement): sales, cost of sales, expenses and profit for the dates you pick, for one store or all of yours.
- Store Comparison (/reports/store-comparison): the income statement of several stores side by side.
- Sales Rollup (/reports/sales-rollup): sales by day, month or store, and by channel (walk-in, Grab, Foodpanda).
- Spending by Item (/reports/expense-items): where the expense money went, by group, category and item. This is the report to ask about cost drivers.
- Balance Sheet, Cash Flow, Trial Balance, AP Aging and AR Aging are under Reports too.
- Budgets (/budgets): the cap per category per period against what was actually spent.

A figure always belongs to a period and a store. When Ask ERP gives a figure it names both.

## Stock

Stock on hand and the moves are under Inventory (/inventory). Low stock (/inventory/low-stock) lists the items at or below their threshold, worst shortage first. An item with no threshold set does not appear there; it shows as a finding so a manager sets one. Physical counts are at /inventory/counts and moves between rooms or stores at /inventory/transfers.

## Cash, till and remittance

The till and its counts are at /till. Cash kept at a store that must be handed over to the office is tracked under Remittance (/remittance). A counted shortage on a closed shift is a finding until someone resolves it.

## Sales days

Each store's sales for a day are recorded and verified under Sales days (/sales-days). A sales day that was changed after it was verified is flagged.

## Findings

Findings (/findings) is the list of things the system noticed: books that do not tie, cash not remitted on time, unusual spending, a store with items that have no reorder threshold, and more. Unusual spending is checked per store: a category far above its usual week, one expense far above its usual, many more expenses than usual, a possible duplicate, an expense approved by the person who recorded it, and spending over a budget cap. These only warn; nothing is blocked. A finding stays on the list while it is still true. Accepting a finding for a while does not make it disappear from the count.

## People and attendance

Staff, attendance and payroll have their own screens (/staff, /attendance, /payroll). Pay and personal details are private and are not available through Ask ERP.

## Clocking in with the camera

A store can clock people in with a camera instead of a badge or fingerprint scanner. The person types their Employee ID, then their six-digit passcode, then looks at the camera and does one small thing it asks for (blink, turn their head, or smile). The picture is taken by itself. If the face matches the one enrolled for that person the clock-in is simply recorded. If it does not match, or no face was found, the clock-in is still recorded and a manager is asked to check the photo on the Attendance review screen (/attendance): Approve keeps it, Reject means it does not count for pay. A person who cannot or will not use the camera asks a manager, who types their own Employee ID and passcode to clock them in. A person cannot approve their own clock-in. Photos are personal data: only a manager of that store can open one, every opening is recorded, and photos are deleted after the number of days set in business rules (90 by default). Anyone who may change store settings (managers and up) switches a store between the scanner and the camera, and reads how the trial is going, under Settings, Face clock-in (/settings/face-clock). A store on the camera still accepts the scanner. Before anyone can clock in with the camera their face must be enrolled, on the clock tablet: a manager taps "Manager: enrol or change a face", types their own Employee ID and passcode, picks the person, the person reads the privacy notice and types THEIR OWN passcode to agree, then three pictures are taken, each with a different small step (blink, turn, smile). A picture that is not clear enough is asked for again. A manager can also remove a person's face from the same screen, with a reason; the person must then agree to the notice again before being enrolled. An administrator writes the privacy notice under Settings, Face clock-in (/settings/face-clock): publishing a new version keeps the old ones, and each person's agreement records the version they read. If the tablet has no network, clock-ins are saved on the tablet in a sealed form that only the ERP can open, and are checked when the network is back; an offline clock-in is always shown to a manager to check.

## Clock in with Employee ID and passcode
The clock tablet (/clock) asks for the Employee ID first (1 to 3 digits, the number on the badge), then the six-digit passcode. Badges still work. A passcode alone no longer finds anyone. After a wrong passcode the screen says how many tries are left, and the same ID must wait 5 seconds: "Wait 5 seconds, then try again." Five wrong passcodes for one Employee ID at a store, on the clock and the till together, stop that ID on both. The stop lifts by itself after a day (24 hours), or a manager clears it sooner: open the person's staff page and press Clear. A correct passcode resets that person's count. A passcode that is too easy to guess (one digit six times, or a straight run like 123456 or 654321) is refused. These numbers are fixed by the company, not settings.

## Settings

Stores, access, business rules and the AI hub are under Settings (/settings). Only a super admin can use the AI hub, which holds the AI keys and the monthly spending cap. The number of questions one person may ask a day is also set there.

## Salary advances
Open Daily, then Salary advances (/salary-advances). It shows the store picked in the top bar. Cash handed to a colleague against their pay is recorded as it is handed over; there is no approval step. Under "Record an advance" choose "Who gets the cash", type the Amount, "What it is for" (at least 8 letters) and "Pay from", then press "Record advance". You cannot record one for yourself. A cashier pays only from the cashier till; a manager may also pay from an office or bank account. Open a person to see what they still owe, to press "Void" (only while nothing has been paid back) or to record "They pay some back in cash". Everyone can open My salary advances (/salary-advances/mine) to see their own advances and "Still owed on advances".

## Salary advance limits
On the "Limits for this store" card a manager presses "Edit limits". There are three: "Most for one advance", "Most a person may owe in all" and "Days advances may be given". Empty means no limit ("No limit set"). A cashier who goes past a limit is refused and told to ask a manager. A manager may go past it by writing why in "Why go past a limit"; the reason is saved and shown to the owner.

## How payroll takes an advance back
On the Payroll preview (/payroll), the card "Salary advances to take from this pay" has an "Amount to take" box for each person. It starts at the lower of what they owe and 20% of their pay. The person running payroll can type any amount from 0 up to what is owed, press "Update preview", then post. What is in the box is what is taken. A payslip never goes below zero; the rest stays owed.

## Overtime
Overtime pays only when a manager files it by hand with a reason. Open the day on Attendance (/attendance), find the card "Overtime" (it reads "Overtime - Xh recorded" when the clock shows time past the shift), type "Minutes to pay" (0 to 720) and a "Reason" (5 to 200 letters), then press "Decide". Filed overtime is paid in full, even if the clock shows less. The clock's own overtime never pays by itself: the card says "Not paid unless you file it here." The most for one day is 12 hours. Filing 0 clears it. A slicer day shows "Slicer days do not earn overtime." and no form; changing a day to slicer clears any overtime filed on it.

## One person at two stores
A person may work at two stores with the same staff code at both. They cannot be paid for the same hours at two stores: a manager entering such a day is refused ("One person cannot work two stores at the same time"), and an overlapping clock-in is flagged for review and not paid until a manager fixes one day. A salary advance lent by one store is paid back to that store, oldest first, even when another store collects it. Another store's payroll preview shows only "Also owes at another store", with no amount.

## The top bar and the switches
The store picker in the top bar is the only store switcher; pages show the store picked there. It has an "All stores" choice: pages that can show several stores then show every store you may see, and pages that need one store still ask you to pick one. Every on/off control in the ERP is the same switch: red when on, gray when off. The top-bar switch "Freeze table headers" keeps table headings in view while scrolling; it is on by default. Every button is one or two words; the full name shows when you hover.

## Changing a person: rank and every store they work at
Changing a person's account, jobs, name or permissions is checked against every store where they have an open job, not only the store on screen. You cannot change someone whose role is above yours. If they also work at a store you do not manage, you see "This person also works at another store, so only someone who manages staff at all of their stores can do this." If they have left the store: "This person no longer works at this store." Buttons you cannot use are hidden.

## Inviting someone to sign in by email
Open Users (/admin/users) and the person. On the Sign-in accounts card, a manager, admin or super admin (never yourself) can get an Email box and Invite. Invite makes their sign-in and a one-time link: "Send this to the person. It works once and runs out in about an hour." Copy link copies it. New link, beside an email account already linked, makes a fresh one. Every link made is recorded in the audit log. "Link by hand" links an account that already exists by its Account ID.

## Position access defaults
Open Position access defaults (/admin/access-defaults). Pick the store in the top bar and a job, then switch on what everyone in that job can do. A switch in "All stores" sets it at every store. "Apply to everyone in this job" resets each person's exceptions, after a list you can untick and a reason. "Reset to job defaults" on one person's page does the same for that person.

## Licensees
Licensees (/licensees), under Franchise, is for a separate company that uses our system and pays a percentage of its gross sales (Shareat Davao). Set "Percentage of gross" and "Starts from" (a month; a month already begun is never re-priced), choose a "Billing day" (1 to 28), and press "Prepare fee" for a finished month. The fee is a Draft made from the licensee's verified days, with no VAT. It is not in the books yet. "Void draft" lets you prepare that month again. Licensee sales (/licensees/sales) shows their sales day by day and nothing else; each look is logged.

## Set up a partner company
Set up a partner company (/partners/setup) is for a super admin. Choose Licensee or Franchise, fill in the company, first store, owner and staff, then press "Show plan". It lists what will be created and what already exists. Nothing is written until you press "Confirm". Running it again on a finished company writes nothing; on a half-finished one it adds only what is missing.

## Loan paid by another store
On a Grab day in Channel settlements, Review days (/channel-settlements/review), when part of a loan payment was taken from another store's payout that has no file yet, the day shows the button "Other store" (hover text: "Other store pays the rest"); the window is titled "Rest paid by another store". Only an administrator sees this button and Reverse. Choose the store, write why, press "Record". The amount is worked out, never typed. "Reverse" undoes it. Review days lists the days that need work; booked days fold into "Booked days (N)" and load only when opened, 50 a page.

## Prices page
Open Prices (/prices). It has up to three tabs: Menu, Branch and Price setups; you see a tab only if you hold its right. The Menu tab shows, for one store, what each item and variant sells for at the counter and tables ("Store (counter and tables)") and "Online", plus Cost and Margin. Margin is the store price minus the cost, in pesos and as a percent of the price; it reads "No cost yet" when no cost is known. A new price starts right now unless you open "Schedule for later" and pick a date and time (Manila time). Tap a price to set or change it. An online price can be "A fixed price" or follow the store price by pesos or a percent. "Withdraw" stops selling on that channel; a "Scheduled" price can be cleared before it starts. The old /menu/prices address sends you here.

## Prices page: Branch and Price setups
Branch (/prices?tab=branch) lists what the commissary charges your own stores. Each row reads Item, Base, Rule, Final, Cost, Margin and Source. A price is "Fixed", or the item's cost plus a percent or a peso amount; "Base" is always the item's cost. An item with no rule reads "No rule yet" and its Edit button sets the first price. An item appears only if it is sold wholesale. Price setups (/prices?tab=setups) are named rules for what wholesale customers and the franchise are charged: "+ Setup" asks Name, Rule ("Fixed ₱", "Cost + ₱" or "Cost + %") and an amount; a negative amount on a Cost rule is a discount. Inside a setup, "+ Exception" gives one item its own price, which wins over the rule. "Make default" uses the setup for any customer with no setup of their own. With no rule, any item without an exception is refused. A setup can be renamed with its Edit button. Wholesale order forms (/trade/orders) list only items that have a price today; "Item missing? Set up its price here" opens the setup.

## Menu page and kitchen stations
Open Menu (/menu). Tabs: Packages, Refills, Flavours, "À la carte & add-ons", Hours, "Kitchen stations" and Categories. The old /menu/catalogue address lands on the matching tab. Packages and Refills are built in and are not categories you manage; Categories shows only your own, for à la carte items. An item is not switched on (given its first store price) until it has a kitchen station at that store, so its orders reach the kitchen screen; otherwise the refusal reads "Pick a kitchen for ... first". Set stations on the Kitchen stations tab. For a stock item under "Not on the menu yet", "Add to the menu" asks for a station, then you set the price.

## Menu: à la carte items and categories
The "À la carte & add-ons" tab shows Store price, Online price, Stock, Kitchen, Category, Sold out and Status for each item. Change an item's category in the row with the Category box, or tick several rows and use "Move to category". An item has one category. There is no add-on switch: every active à la carte item can be ordered by an unlimited-package table, paid extra. On Categories, "Add items to [category]" moves ticked items there in one go. A category with active items cannot be retired; it is retired by typing its name.

## Items list and items at this store
Items (/items) is the shared catalogue for every store: Code first, then Item, Barcode and Category. Search by name, code or barcode; a scanner types the code and presses Enter, and if one item matches its page opens. "Change" in a row edits the expense category. "Print labels" prints QR labels for the rows on the page. "Edit item" on an item page is one button and one Save for all its details. Items at this store (/items/at-store) has ticks for "Bought from supplier", "Sold à la carte" and "Sold to other stores"; each tick saves at once.

## Customers
Customers (/customers) lists who the business sells to on terms; a diner who pays at the counter is not listed. Chips: Active, Retired, All. "Sort by": Name (A to Z), "Owed, highest first", "Orders, most first", "Last order, most recent first", "Newest added". On a profile, "New wholesale order" starts an order, "See this customer's orders" lists them, and Price list shows their setup. "Retire customer" asks to confirm: they drop out of new orders, what they owe can still be collected, and draft orders stay open. "Reactivate" brings them back.

## Vouchers
Vouchers (/vouchers) are one-time codes that give one free menu item, for a promo or a complaint. The cashier types the code on the bill; the item goes through at ₱0 and what it cost to make is booked as marketing. "+ Issue vouchers" asks Why (Promo or Complaint), Name or note, Free item (a single menu item, never a package or refill), How many codes (1 to 500), Last day to use and Stores. The table shows Issued, Used, Expired, Cancelled and Food cost per batch. Open a batch to "Print the cards", "Download the list (CSV)", or cancel one code or "Cancel all unused".

## The diner app: what a diner does
A diner opens the Shareat phone app and sees "Join your table". They type the 6-character table code from the slip, or tap "Scan QR". No account is needed, and the diner sees only their own table. Then comes the live menu with photos; a promo banner shows once and can be closed. Diners can add add-ons or tap "Order refill". An order is a request: it waits on the POS under "From phones", and staff press Confirm (it joins the bill then) or Decline with a reason the diner reads. An unconfirmed request expires (default 15 minutes) and can be sent again. Orders shows each one as "In progress" or "Done". Free package refills show as one count row, "Refills", with no price. The refill button counts down the wait before the table may ask again.

## When a diner can join
All three must be true: the company switch is On, the store's own switch is On, and the store's POS is running (test or live). The table must be an open dine-in table. A code lasts "Hours a table code stays valid" (default 2), or until the table is paid or voided or a new code is made. Ending a code, or switching the store off, signs joined phones out on their next tap.

## Diner bill, Call staff, Add griller
"Your bill" shows the table's bill as the POS shows it; nothing is paid from the phone. "Request bill" alerts the cashier: the POS table shows a "Settling" tag and the payment screen "Bill requested". The diner can Cancel until it is paid, then it reads "Paid". "Call staff" offers the reasons Water, Utensils and Something else; one call can be open per table. "Add griller" asks first; staff confirm on the POS with "Griller is set, add", charged at the store's griller price.

One phone that sends too many bill requests or staff calls in a short time sees "Too many tries. Wait a few minutes, then try again." The other phones at the table are not affected.

## Diner feedback
A diner taps 1 to 5 stars, may add a comment and name, and presses "Send". It is one feedback per phone per visit; other phones at the table may send their own. It is allowed while the table is open and for "Hours a diner may still send feedback after the table is paid" after (default 2). Feedback at or below "Stars up to which feedback alerts the manager" (default 2) shows on the store's POS, Feedback tab, until a manager acknowledges it. If the store has a Google review link, every diner who sends feedback is offered it, at any star rating. The report is at Diner feedback (/settings/customer-app/feedback): filters Store, From, To (default last 30 days) and Stars, then "Show feedback"; it shows the count, average stars and a count per star, and "Download CSV" gives the same rows.

## Settings: Customer app
Settings, Customer app (/settings/customer-app) is one page for the store picked in the top bar and needs the Customer app permission. Panels: "Diner app at (store)", "Lobby check-in", "Banners", "Feedback and Google review" and "Table codes". The top panel says why the diner app works or not, for example "Off at this store." The switch "Diner app on at this store" starts Off. Banners ("+ Add banner"): Image (under 1 MB), "When a diner taps it" (Close the banner, the default, or Open a link), "Link (only for Open a link)", "Order" (0 shows first) and "Shown to diners" (On by default); "Delete" only hides it. "Google review link" must start with https://; blank means none. Table codes lists live codes with Table, Code, Issued by, Issued, Ends and Phones; "End code" stops one now and signs its phones out.

## Settings: Lobby check-in
On the Customer app page, Lobby check-in has one Edit and an all-or-nothing Save. A store with no record reads "Check-in has not been set up at this store yet."; the first Save creates it. Fields and defaults: "Check-in on at this store" Off; "Paused (no new check-ins)" No (the POS Pause button changes it too); "Most waiting parties" 60 (1 to 500); "Check-ins from one network, an hour" 5 (1 to 50), because guests on one Wi-Fi share a network; "Hours a waiting party is kept" 3 (1 to 12), which applies to parties already waiting; "Largest party" 30 (1 to 30); "Birthday songs on" On; "Discount claims on" On. A diner stopped by a limit reads "Please check in at the counter." A senior or PWD claim from the lobby picks a diner number from 1 up to the heads seated at the table (up to 200), not the lobby cap of 30.

## Business rules for the diner app
In Settings, Business rules: "Diners can order from their phone" Off; "Hours a table code stays valid (hours)" 2 (1 to 12); "Minutes a phone order waits for staff (minutes)" 15 (1 to 120); "Phone orders one diner may have waiting at once (count)" 5 (1 to 20); "Stars up to which feedback alerts the manager (stars)" 2 (1 to 4); "Hours a diner may still send feedback after the table is paid (hours)" 2 (1 to 24). Refill rules (/menu/refill-rules), per store: "Seconds between refills" 60, "Minutes in the kitchen" 10, "Minutes for the first serving" 20. The griller price is the charge marked "This is the griller charge" under Settings, POS tablets, Charges; only one charge can be.

## Loyalty
Diners earn points on paid bills and spend them on rewards, with one balance across stores. Business rules: "Loyalty points are on" Off; "Pesos of a paid bill that earn one point (pesos)" 100; "Minutes a reward code stays good (minutes)" 60; "Delete members who have been inactive for 3 years" Off. Each store must also be On in the Stores table. On Loyalty (/loyalty), "+ Add reward" or Edit asks "Name (up to 80 letters)", "Takes off" (Pesos off, the default, or Percent off), "Amount (pesos, or percent)", "Points needed" (1 to 1,000,000), "Most per visit" (default 1), "Most claims per store" (empty means no limit), "Note for staff (optional)" and "Status" (On by default). Tick "Only at these stores" (none means every store) and "Not at these stores" (always wins). Rewards are switched Off, never deleted.

## Loyalty members, and loyalty at the till
Loyalty members (/loyalty/members): search "Phone or name"; columns Member, Phone, Points, Held and Last active. A member page shows Live codes and Points history, "Adjust points" (a reason of 3 to 200 characters), a reset button that shows a temporary sign-in code once, and "Delete member" (retype the name; it cannot be undone). A diner signs up in the app (My loyalty card), picks "Use my points at this table" and gets a 6-character reward code; those points are held. The cashier types it in "Reward code" on the bill; points are spent when the bill is paid, and an unused code lapses by itself. "Find a member (phone, name, or scan their card)" links a card so the bill earns points. Points show on the receipt.

## Reason lists
Settings, Reason lists (/settings/reasons) needs the Business rules permission. There is one list each for "Cancel a line", "Void a table", "Kitchen cancel", "Unlock a bill", "Decline a birthday song" and "Reject a discount claim". The first four also offer "Other", where the cashier types words. Columns: Reason, Order (0 to 999), Status. Edit changes the words, the order and "Offered on the POS"; add with "New reason" then "Save". Reasons are switched off, never deleted. Birthday-decline and claim-reject must keep one reason on.

## POS waiter tab: guest count and refills
The fourth tab of the POS (/pos/refills) is the waiter's page. Every open table with a package is a card. A table nobody has counted is a red card: "Waiting to be counted", "Tap to count". The waiter counts the guests alone, on a number pad that starts blank (the cashier's number is never shown), then taps Verify. That first count is locked; a second try is refused: "This table has already been counted. Ask the cashier to change it." A counted card shows the guest count, the package and how long they have been seated, with the buttons Refill, Add-on and Request change. On Refill there are two tabs, Meats and Other refill. Pick a quantity for each item; a meat that needs a flavour asks "Choose a flavour" first, and a flavour with no stock shows "Sold out today". A note for the cook is optional. "Send refill" reaches the kitchen at once. Refills carry no price. Add-on sends extra à la carte items to the kitchen.

## POS: Request change and the cashier's approval
If the guest count or package is wrong after the lock, the waiter taps Request change: Guest Count (1 to 200) or Package (packages on sale now). A reason is required: Guest Request, Guest Left, Additional Guest Arrived, Item Unavailable or Other (Other needs a note). "Send request" changes nothing yet, and a table can have only one waiting request of each kind. On the Orders tab (/pos) the cashier sees "Change requests (n)" with the table, "Guests: 4 to 6" or "Package: A to B", who asked and why. Approve (then "Yes, approve") applies it; Reject (then "Yes, reject") changes nothing. If it cannot be applied, for example the package was already served, it stays waiting and the reason is shown. The cashier also has "Correct guest count" on a counted table and "Manager unlock" when the count is locked.

## Several cashier tablets in one store
A store can have more than one cashier tablet, each with its own cash register number. The usual way to add one is Add tablet (see the next section). The older set-up on the tablet itself at /tablet-setup still works: pick the store, type "Name for this tablet", then choose "Another tablet (adds a cash register)" or replace an old one by typing its name. How many cashier tablets can be signed in at once is set per store under Settings, Tablets (/settings/tablets): "Cashier tablets signed in at once", 1 to 10, default 1. When one more signs in, the one that signed in first is signed out and shows "Signed in on Tablet 2 instead." Receipt paper width and font come only from the printer saved on the tablet (POS, Printer screen); under Settings, Tablets, "Printer paper" on a cash register keeps only Copies (1 to 3) and "Print automatically at payment".

## Settings, Tablets: Add tablet, POS and Clock switches
Open Settings, Tablets (/settings/tablets). Each store has a table of its tablets: No., Name, POS, Clock, Last used, and Edit and Remove. To link a new tablet press Add tablet. A QR code shows for 5 minutes. On the tablet, open the POS app, press Scan code and point the camera at the code. The tablet shows 4 digits and "Waiting for approval". On the ERP the panel says "A tablet is waiting": type the "4 digits on the tablet" (check you are holding that tablet), keep or change "Name for this tablet" (it starts as "Tablet" and the next number), set the switches, and press Approve, or Decline. Wrong digits show how many tries are left; too many wrong codes cancel the request. If the code runs out, press Add tablet again. The POS switch, "POS (cashier sign-in)", is on by default: off means no cashier sign-in and no POS data on that tablet. The Clock switch, "Clock (staff clock in and out)", is off by default: on makes the tablet a clock-in tablet too, and /clock opens on it already signed in. Managers can link tablets; only an administrator can switch Clock on. On a tablet with both switches on, the Clock in and Cashier sign-in buttons move between the two screens. Edit changes the name and printer paper together. Remove "Removes this tablet. Staff are signed out at once. Nothing is deleted." The older ways are under "Advanced: cash registers and earlier tablets".

## POS fixes, and refunds approved from the office
POS fixes (/pos-fixes) is for a person allowed to approve POS corrections; choose the store in the top bar. Sections: Waiting approvals, "Wallet payments to check" (button Checked), "Days not sent to v1" (button Resend) and "Wrong payment method" (type the receipt number; only for a receipt not yet in a closed day; after the Z, refund it and ring it again). A cashier who cannot approve a refund, a deposit refund or a kept deposit taps "Ask manager" at the till and sees "Waiting for a manager". Waiting approvals lists the kind (Refund, Deposit refund, Deposit kept), the amount, the reason and when asked. A manager taps Approve or Decline; a decline needs a written reason the cashier sees. After approval the till shows "A manager approved this." and "Complete" pays it. A request from a closed day is refused: the cashier starts again. A manager at the till can still approve there.

## When POS sales are stuck
If sales are waiting and the tablet cannot send them for a reason that will not fix itself, the status shows "Not sending · N waiting" instead of "Online", and a banner says "N sales not sent" with the reason and "Tell a manager." Only a real loss of internet shows the offline band. Keep selling; nothing is lost.

## Reservations
Reservations are taken, seated and settled on the tablet (/pos/reservations). The office list is read-only at /pos-reservations (customer, guests, when, status, deposit held). A reservation larger than the limit is refused: "A reservation can hold at most 200 people. Split it into two bookings." The limit is the business rule "Most people one reservation or table can hold" (default 200). Deposit refund or keep is approved as in POS fixes above. Vouchers work at the till: on an open bill the Voucher button asks for the code and "Use voucher" gives one free à la carte item at 0 pesos, once.

## Sales days and the receipts list
Sales days (/sales-days) shows 50 rows a page (Previous and Next) and opens on this month; filter by Store, Status (All, Waiting for verification, Open, Submitted, Verified, Voided) and From and To. Waiting-for-verification days show across all dates. Verifying a day is what counts its revenue. POS receipts (/sales-days/receipts) is also paged: type a receipt number like LIP-01-000123 to find one from any month. Long lists in the ERP page and search in the database, 50 a page. Under Settings, Old POS (v1) link (/settings/pos-link), open a linked store and press Edit to set "Last day on v1": after that day sales are no longer copied from or sent to the old POS for that store. Leave it empty while the store is still on v1.

## Channel settlements
Channel settlements (/channel-settlements) has the tabs Overview, Upload files and Review days. Overview lists "What the platforms owe us" (channel, store, payout account, owed); the payout account has its own Edit (admin only) beside the account name. "Days waiting to be settled" lists verified days with a Settle button; days waiting 14 days or more are highlighted. Recent settlements keep a Void button; its reason is typed inside the confirmation box. On Review days a day is held back while earlier days of the same channel are undecided ("Waiting for earlier days"). An administrator sees "Admin bypass", which asks "Why are you booking this day first?" (at least 8 characters). "Book day" works only if the day balances to exactly 0.00 on its own; the reason is shown on the day.

## Wastage paid by Grab or Foodpanda
On Order wastage (/wastage), "+ Record wastage" for a Grab or Foodpanda channel requires "Order number" (Grab: the Short Order ID; Foodpanda: the Order Code). Without it: "Type the Grab or Foodpanda order number. It is how the payout pays this wastage back." Nobody marks platform wastage "paid by the platform" by hand: when the channel settlement day is booked, the system marks it, order by order. Others show "Waiting for the platform's payout"; voiding the settlement reopens them. Under Settings, Old POS (v1) link, a linked store has "Grab and Foodpanda totals from the old ERP" ("Old ERP store id" and which old channel is which here); the day import then also reads those typed totals and never overwrites what was typed here.

## Replay v1 and the nightly check
Replay v1 (/replay, admins only) copies what stores recorded in the old ERP into this system so the two can be compared to the centavo. Pick From and To (at most 92 days; it stops at each store's Last day on v1), then "Replay days"; nothing is copied twice. "Wipe these days" removes only what the replay made. The Match tab shows each store, day and kind as Match, Differs or Waiting for another kind of record; the Gaps tab shows old-ERP money this system has no place for. "Verify old bills" has a Turn on and Turn off button (Off by default). The top of the page lists records the old ERP added, edited or deleted after they were copied; "Check now" runs it at once. Replay the days again to take in an added or edited record; a deleted one needs a person to keep or void it, then "Set aside" with a reason. The nightly check (2:30 a.m.) is Off until an admin sets "Run the nightly v1 check" to On in Business rules.

## Daily review
Daily review (/daily-review) lists, for one day, what the stores recorded that deserves a human look, biggest first. It only reads; nothing is changed, approved or voided. Pick a day and press Show. Each line has the store, what happened, amount, who, "Open record" and "Mark seen" (it needs a note, "Why is this fine?", and hides the line for 30 days). Kinds include going past a limit, approving their own, platform pay entered by hand, big wastage, big expense, cash short or over, many refunds or voids, an old record changed today, and a salary advance to look at. It runs each morning after the day import. "Change the limits" opens Business rules. The page does not yet write a summary: it says "summary not written yet (rules only)".
