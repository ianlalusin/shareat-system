# WO-31 | T-785 | Supplier returns: pick the room the goods leave from (DEF-1104) | GO

## BOSS, 26 Dec
Why: a purchase saves every delivery line with no room, because goods wait in Receiving until they are counted into rooms. The page takes the room from the line, so its Return button is off for every new delivery.
1. The Return dialog gets a required "Room" choice, for every line. It lists the active rooms of the store that hold the item now (more than zero on hand), by name only, no amounts. The line's own room is chosen first when it is in the list; else the only room when there is one; else nothing is chosen and the person picks.
2. Receiving is in the list too when it holds the item: a line the person may see (not "Waiting") may go back from Receiving, and `recordReturn` already allows it. Do not weaken any refusal in `recordReturn`; it still judges the room, the store and the stock.
3. A line whose item is in no room shows the plain muted words "None in stock" instead of the button. No disabled Return button stays on the page.
4. A posted return goes out of the room the person picked, not the line's room. Prove it with a stock check in an integration test.
5. Use the shared `returnableLines` for the sum the page computes by hand today, if it is exported from @shareat/domain or can be with one line. Rooms are read once for the page, never one query per line.
6. The room gets its rule in INVENTORY_RETURN_RULES ("Choose the room the goods leave from."), so the action checks it like the other two fields. The hidden `locationId` field goes away.
7. The field sits in the dialog's FormGrid with the house Select. No arrows, compact, button words stay as they are. Ratchet baselines go down or stay; the two recount scripts (scripts/production-caller-census.mjs, scripts/form-grid-census.mjs) only if their guard asks.
8. Tests, each shown to fail first: a line with no room and the item in one room is returned through the action; the item in two rooms goes out of the picked one; the item in no room shows "None in stock"; a blank room is refused with the sentence; a room of another store is refused; a "Waiting" line still shows no button and its item's amount appears nowhere.
9. Docs: DEF-1104 becomes `fixed`, one sentence in docs/ask-erp-manual.md if it describes returns there, READMEs that describe the page. Leave DEF-1105 as it is.
