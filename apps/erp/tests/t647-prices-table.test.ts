/**
 * T-647 - /menu/prices is a table from tablet (md) up (each price is the button that opens its form), cards at phone width.
 *
 * Page-level checks read the page SOURCE (the data layer needs a database; the shape does not). Every check is a function of
 * the source; each mutant runs THE SAME function on the source with one keep removed and must get the opposite answer, so a
 * guard that cannot fail cannot pass.
 *
 * T-767 S2b: a price panel is now built by `panelParts` (it returns the cell AND the controls that sit behind the row's ⋯), so the checks that named `<Panel>` read
 * `panelParts({...})`, and "Withdraw is reachable" reads "Withdraw is built into the ⋯ list (`danger`)". Each check still asks the same question.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const APP = resolve(__dirname, '..', 'src', 'app');
// Windows checkouts are CRLF; the source regexes below are written for LF.
const src = (rel: string) => readFileSync(resolve(APP, rel), 'utf8').replace(/\r\n/g, '\n');
const s = src('prices/page.tsx');

/** The wide-screen block: from the `hidden md:block` wrapper to the `md:hidden` cards. */
const tableBlock = (source: string): string => source.match(/<div className="hidden md:block">[\s\S]*?<div className="space-y-4 md:hidden">/)?.[0] ?? '';
/** The card block: from the `md:hidden` wrapper to the end of the category section. */
const cardBlock = (source: string): string => source.match(/<div className="space-y-4 md:hidden">[\s\S]*?<\/section>/)?.[0] ?? '';
/** The links row: the flex wrapper holding the store link, the hours link and the copy dialog. */
const linksRow = (source: string): string => source.match(/<div className="flex[^"]*">\s*<Link href=\{`\/menu\/stores\/[\s\S]*?<CopyFromStoreDialog[^>]*\/>\s*\}?\s*<\/div>/)?.[0] ?? '';

const tableOk = (source: string): boolean => {
  const block = tableBlock(source);
  return block.includes('<Table') && block.includes('<Th>Item / variant</Th>') && block.includes('CHANNEL_LABEL[ch]') && /const CHANNEL_LABEL[^\n]*Store \(counter and tables\)[^\n]*Online/.test(source);
};
const cardsOk = (source: string): boolean => {
  const cards = cardBlock(source);
  return cards.includes('panelParts({ label: name,') && !cards.includes('panelParts({ cell: true') && tableBlock(source) !== '';
};
const triggerOk = (source: string): boolean =>
  tableBlock(source).includes('panelParts({ cell: true,') &&
  source.includes('{cell && canAdd ? (') &&
  // the cell's trigger is the figure itself, and its accessible name starts with those words (WCAG 2.5.3)
  source.includes('cellForm(figure, `${figure} — set the ${CHANNEL_SHORT[channel]} price for ${label}`, FIGURE_TRIGGER)') &&
  // PriceForm hands that trigger to FormModal, the one modal every price form uses
  /<FormModal trigger=\{trigger\} [^>]*triggerLabel: accessibleName/.test(source);
const withdrawOk = (source: string): boolean =>
  source.includes('const showAdd = canAdd && !(cell && !dayparted);') &&
  // the plain all-day Withdraw stays (for both Store and Online channels), built into the row's ⋯ list (`danger`, so it sits last)
  source.includes('if (canPrice && !dayparted && row && !row.withdrawn) {\n    danger.push({') &&
  // each row (and phone card) has the ⋯ that lists them, Withdraw after everything else
  source.includes('<RowActions more={{ name, items: moreOf(parts) }} />') &&
  source.includes('[...parts.flatMap((p) => p.more), ...parts.flatMap((p) => p.danger)]') &&
  // each Withdraw asks first (tier="confirm") and keeps its distinguishing accessible name (the button's visible words stay "Withdraw")
  source.includes('name={`Withdraw the ${CHANNEL_SHORT[channel]} price for ${label}`}') &&
  source.includes("name={`Withdraw the ${info?.name ?? ''} price`}") &&
  source.includes('name={`Withdraw the ${slotName} price`}') &&
  (source.match(/<ConfirmDestructive\s+tier="confirm"\s+quiet\s+label="Withdraw"/g) ?? []).length === 4 &&
  // UX-P1b: the option-price Withdraw asks first too (its own form, same action, withdraw=1)
  source.includes("name={`Withdraw the ${CHANNEL_LABEL[ch]} price of ${o.label}`}");
const statusOk = (source: string): boolean =>
  // a withdrawn / no-price status is plain text beside a small "Set price", never a pill
  source.includes('const isStatus = row !== undefined && (row.withdrawn ||') &&
  source.includes("cellForm('Set price',") &&
  /<span className="text-muted">\{figure\}<\/span>/.test(source);
const offBlock = (source: string): string => source.match(/if \(!isOn \|\| off\) \{[\s\S]*?\n  \}\n/)?.[0] ?? '';
const isOnOk = (source: string): boolean =>
  source.includes("const isOn = !sellOnline || (row !== undefined && !row.withdrawn) || data.slots.some((r) => r.variantId === variantId && r.channel === 'online' && !r.withdrawn);");
/** OFF online shows "Not online" (clickable to set an online price rule when permitted), fault, and any future-dated price: no Withdraw. */
const offOnlyNotOnlineOk = (source: string): boolean => {
  const off = offBlock(source);
  return off.includes("Not online") && off.includes('{laterLines}') && !/Withdraw|\{figure\}|<Panel/.test(off);
};
/** A fault is drawn before the OFF early return as well, so it is never hidden. */
const faultOk = (source: string): boolean => {
  const decl = source.indexOf('const faultBlock = fault && (');
  const early = source.indexOf('if (!isOn || off) {');
  return decl !== -1 && early !== -1 && decl < early && offBlock(source).includes('{fault && faultBlock}');
};
// setBranchPriceAction: T-701 S2 Branch tab
const ACTIONS = ['cancelScheduledOptionPriceAction', 'cancelScheduledPriceAction', 'setBranchPriceAction', 'setOptionPriceAction', 'setPriceAction', 'withdrawPriceAction'];
const exportedActions = (source: string): string[] => [...source.matchAll(/export async function (\w+)/g)].map((m) => m[1] ?? '').sort();
const actionsOk = (page: string, actions: string): boolean =>
  JSON.stringify(exportedActions(actions)) === JSON.stringify(ACTIONS) && !/from '@shareat\/db\/schema/.test(page);
const gapOk = (source: string): boolean => {
  const row = linksRow(source);
  return /className="flex [^"]*\bgap-x-\d+\b/.test(row) && row.includes('Change the menu hours');
};

describe('T-647 menu prices table', () => {
  it('a table shows only from tablet (md) up, with the three headers', () => {
    expect(tableOk(s)).toBe(true);
    // mutant: the table loses its md-only wrapper -> it would show on phones too
    expect(tableOk(s.replace('<div className="hidden md:block">', '<div className="block">'))).toBe(false);
    // mutant: a header dropped
    expect(tableOk(s.replace('<Th>Item / variant</Th>', ''))).toBe(false);
  });

  it('the card layout is hidden from tablet (md) up and still draws a panel per channel', () => {
    expect(cardsOk(s)).toBe(true);
    // mutant: cards left visible on wide screens beside the table
    expect(cardsOk(s.replace('space-y-4 md:hidden', 'space-y-4'))).toBe(false);
    // mutant: the cards draw the cell layout
    expect(cardsOk(s.replace('panelParts({ label: name,', 'panelParts({ cell: true, label: name,'))).toBe(false);
  });

  it('a table cell is a panel in cell mode, and the price figure is the FormModal trigger', () => {
    expect(triggerOk(s)).toBe(true);
    // mutant: the cell falls back to plain text -> the price is no longer the way in
    expect(triggerOk(s.replaceAll('{cell && canAdd ? (', '{false ? ('))).toBe(false);
    // mutant: the accessible name no longer carries the visible figure
    expect(triggerOk(s.replace('`${figure} — set the ', '`Set the '))).toBe(false);
    // mutant: the table draws plain Panels, not cells
    expect(triggerOk(s.replace('panelParts({ cell: true,', 'panelParts({'))).toBe(false);
  });

  it('Withdraw is still reachable from the table path (all-day and time-of-day cells)', () => {
    expect(withdrawOk(s)).toBe(true);
    // mutant: the all-day Withdraw gated on showAdd alone would lose it (the Store channel's)
    expect(withdrawOk(s.replace('if (canPrice && !dayparted && row && !row.withdrawn) {', 'if (canPrice && showAdd) {'))).toBe(false);
    // mutant: the plain Withdraw is gone altogether
    expect(withdrawOk(s.replace('if (canPrice && !dayparted && row && !row.withdrawn) {', 'if (false) {'))).toBe(false);
    // mutant: the row loses its ⋯, so nothing lists the Withdraw
    expect(withdrawOk(s.replaceAll('<RowActions more={{ name, items: moreOf(parts) }} />', ''))).toBe(false);
    // mutant: Withdraw is listed before the other items
    expect(withdrawOk(s.replace('[...parts.flatMap((p) => p.more), ...parts.flatMap((p) => p.danger)]', '[...parts.flatMap((p) => p.danger), ...parts.flatMap((p) => p.more)]'))).toBe(false);
    // mutant: the per-slot Withdraw label gone
    expect(withdrawOk(s.replace("name={`Withdraw the ${info?.name ?? ''} price`}", ''))).toBe(false);
    // mutant: a Withdraw loses its confirm step
    expect(withdrawOk(s.replace(/tier="confirm"(\s+quiet\s+label="Withdraw")/, 'tier="retype"$1'))).toBe(false);
  });

  it('a status (Withdrawn, Offered with no price) is plain text with a small Set price beside it', () => {
    expect(statusOk(s)).toBe(true);
    // mutant: the status becomes the pill again
    expect(statusOk(s.replace("cellForm('Set price',", "cellForm('Withdrawn',"))).toBe(false);
    expect(statusOk(s.replace('<span className="text-muted">{figure}</span>', '{figure}'))).toBe(false);
  });

  it('OFF online shows "Not online" and any scheduled price, with no Withdraw', () => {
    expect(offOnlyNotOnlineOk(s)).toBe(true);
    // mutant: the OFF cell also draws the price figure
    expect(offOnlyNotOnlineOk(s.replace('{laterLines}', '{figure}{laterLines}'))).toBe(false);
    // mutant: the scheduled line is hidden when OFF
    expect(offOnlyNotOnlineOk(s.replace('          {laterLines}\n        </div>\n      ),', '        </div>\n      ),'))).toBe(false);
  });

  it('online ON/OFF is "a live online price that is not withdrawn", by the day or by time of day', () => {
    expect(isOnOk(s)).toBe(true);
    // mutant: a withdrawn row counts as ON
    expect(isOnOk(s.replace('(row !== undefined && !row.withdrawn)', '(row !== undefined)'))).toBe(false);
    // mutant: time-of-day prices no longer count
    expect(isOnOk(s.replace(' || data.slots.some(', ' || [].some('))).toBe(false);
  });

  it('a fault is drawn even when OFF online', () => {
    expect(faultOk(s)).toBe(true);
    // mutant: the OFF return forgets the fault
    expect(faultOk(s.replace('          {fault && faultBlock}\n', ''))).toBe(false);
    // mutant: the fault block is built after the early return
    expect(faultOk(s.replace('  const faultBlock = fault && (', '  const faultBlockLate = fault && ('))).toBe(false);
  });

  it('Sell online adds no server action and no schema import', () => {
    const actions = src('prices/actions.ts');
    expect(actionsOk(s, actions)).toBe(true);
    // mutant: a new action appears
    expect(actionsOk(s, `${actions}\nexport async function sellOnlineAction() {}`)).toBe(false);
    // mutant: the page reaches into the schema
    expect(actionsOk(`${s}\nimport { x } from '@shareat/db/schema/menu';`, actions)).toBe(false);
  });

  it('the links row has a gap, so the links are not run together', () => {
    expect(gapOk(s)).toBe(true);
    // mutant: the gap removed
    expect(gapOk(s.replace('flex flex-wrap items-center gap-x-4 gap-y-2', 'flex flex-wrap items-center'))).toBe(false);
    // mutant: the hours link falls out of the row
    expect(gapOk(s.replace('Change the menu hours', 'Hours'))).toBe(false);
  });
});
