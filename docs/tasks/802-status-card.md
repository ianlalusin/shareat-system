# T-802 One status card, and page descriptions behind "!"

Ian, 1 Jan 2027, on /sales-days: four grey status sentences push the page down, name no store, and show other stores' lines when one store is picked. He chose: important ones in ONE box, black with white text, in a part that does not push the page's content down, one line per store; he approved a drawing of an expandable card. Then: apply it to every page that has this, as a shared component for status messages, "except for pages that are really for logs".

## 1. Shared part: `StatusCard` (apps/erp/src/components/ui)
- Props: `summary` (short text when closed), `short` (phone text, e.g. "4 to verify"), `lines: { name?: string; text: string; href?: string }[]`. No lines: renders nothing.
- `PageHeader` takes it as a new `status` prop and draws it in the title row, between the title and the buttons, at every width; the row does not get taller on desktop. A header without buttons gets the same row. On a phone it sits beside the buttons and shows `short`.
- Closed: one strip, `bg-ink text-canvas`, square-ish corners, 44 px, one line, cut with "…" when too long, a chevron at the right end. One store picked: its line IS the summary. All stores: a total ("21 days to verify at 2 stores").
- Pressed: the list opens OVER the page (absolute, under the title row, above the table and below dialogs). Nothing below moves. One line per store, the store's name first, then general lines (the import line) last. Esc, a second press and a press outside close it. A button with `aria-expanded` and `aria-controls`; the closed text is readable by a screen reader.
- Words: short, no ISO dates, no "cron", no dots between parts: use commas. Counts say what to do ("4 days to verify").

## 2. SchedulerStatus (sales-days, prepaid, fixed-assets)
- Healthy: gives lines to the card instead of drawing paragraphs: "Import: ran today, 1 new day, no errors".
- Never run, stopped, unfinished, failed: stay the full warning banners they are.
- Lines are only for the store picked in the top bar; All stores shows the viewer's own stores. The existing permission filter (`visibleSubjectIds`) and id redaction stay.
- Days to verify: counted live per store when the page opens (`countUnverifiedFeedDays`), never read from the saved job text. The job's own saved notice and BACKLOG_NOTICE_OVER stay as they are; the page does not repeat that saved line. Show the line from 1 day up, linking to the "Waiting for verification" filter for that store.
- Dates with no POS sales come from the saved run. A date that has a sales day by now is dropped.

## 3. Page descriptions
- The explanation under a page title goes behind `SignalTip kind="note"` right after the title, done once in `PageHeader` (and for the pages that draw `PageDescription` themselves, by moving them to `PageHeader` or to the same small shared part).
- A description that carries something from the record (store, date, count, status, amount, who) stays visible; if it is mixed, the live part stays and the explanation goes behind the circle.
- `h1` keeps only its own words as its accessible name.

## 4. Every other page
- Make the list first: `docs/reviews/2027-01-01-status-messages.md`: page, file:line, first words, "card" or "stays: reason".
- Goes in the card: a page-level sentence or yellow banner that tells what the system did, or what is waiting for somebody, and does not stop the thing the person is doing. That includes the two `AttentionDisclosure` buttons on Remittance only if the forms inside them can stay where they are; if not, they stay.
- Stays: errors, refusals, saved/flash messages; a warning that explains why a button or form on the page is blocked; figures of the record itself; text inside a form, a window or a table row; the line of an empty list; privacy and legal texts; anything printed.
- Not touched at all: pages that are really logs or work queues of messages (`findings/**`, `inbox/**`, `franchise/access-log`, `replay`, audit and history views), `/pos`, `/clock`, `/stockroom`, sign-in, set-up, `dev`.
- One card per page. No page builds its own black box: a guard test fails when `StatusCard` is drawn outside `PageHeader`.
- The yellow "December 1 is still open and its revenue is not counted yet" banner on /sales-days becomes part of that store's line in the card ("17 days to verify, oldest Dec 1", linking to that day): it is built in part 1, with section 2.

## 5. Sales day page, Platform sales (part 1)
With no saved rows the form still stacks: box, "No sales" switch, Save. On desktop and tablet put each channel's box and switch on one line and Save at the end of the last line; the warning sentence stays under them. Phone may wrap.
