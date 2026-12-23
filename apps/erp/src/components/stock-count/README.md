# stock-count

The shared pieces of the two count screens (everyday count and opening count).

- [draft-row.ts](./draft-row.ts) — the draft behind one row: one save in flight at a time, failed typing kept across room changes. No React.
- [CountBox.tsx](./CountBox.tsx) — the one number box (text with a decimal keyboard, so a blank is only ever a real blank; Enter goes to the next).
- [CountList.tsx](./CountList.tsx) — the list with search, "Blank only" and "Counted X of Y".
- [SaveAll.tsx](./SaveAll.tsx) — finishes unsaved boxes, shows the blanks that become 0, then locks.
- [PrintLink.tsx](./PrintLink.tsx) — the "Print" button at the top of a count; it opens the sheet and does not print.
- [CountSheet.tsx](./CountSheet.tsx), [sheet-model.ts](./sheet-model.ts) — the blind A4 sheet and the one item order of screen and paper.
