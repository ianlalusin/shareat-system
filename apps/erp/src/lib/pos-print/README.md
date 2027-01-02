# pos-print — the POS v2 paper documents as plain text

Pure functions that turn already-computed figures into fixed-width lines for a thermal printer:
`formatReceipt`, `formatKitchenTicket` and `formatRefillSlip`, one string per paper line.
No React, no database, no clock (`Date.now()`) and no money arithmetic — every figure and every
formatted date arrives in the arguments, which is what makes each document testable line by line.
Column counts (32/42 for 58 mm, 48/64 for 80 mm) are the only constants here: they are the printer's
file format, not a business value. The ESC/POS byte encoding and the screens that call this come later.
The VAT block under TOTAL prints from `ReceiptView.vat` (VATable, VAT-exempt, the SC/PWD discount, VAT; computed by `priceSession` and the caller); the rate arrives as a label, never typed here. VATable + VAT + VAT-exempt - SC/PWD discount = TOTAL.
`adapter.ts` sends lines to `window.ShareatPrinter` (APK plugin) or falls back to the browser's print dialog.
`table-slip.ts` (T-805) makes the table's slip: words above and under the QR for the tablet app's `printPinSlip`, or text only. Print jobs on the tablet app go through one queue in `native.ts`.
