/**
 * T-672 S5 - the pure words and ordering of the Hours and Kitchen stations tabs (unit tested, with mutants).
 *  - `routingOrder`: items with NO station come first (they stay off the POS, so they are the needs-setup list), then by category and name.
 *  - `pricedWords`: "3 items priced" for a menu hour; a slot nothing is priced in says so (a price tied to it would never show).
 *  - `stationWords`: the one muted line of a station row.
 *  - `moveIds`: the ticked items that actually change station (moving an item to where it already cooks is not a change).
 */
import type { RoutingRow } from './one-page-data';

export function routingOrder<T extends Pick<RoutingRow, 'name' | 'categoryName' | 'stationId'>>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => Number(a.stationId !== null) - Number(b.stationId !== null) || a.categoryName.localeCompare(b.categoryName) || a.name.localeCompare(b.name));
}

export const pricedWords = (n: number): string => (n === 0 ? 'No item priced in it' : n === 1 ? '1 item priced' : `${n} items priced`);

export function stationWords(s: { slaMinutes: number; printOnOutage: boolean; sortOrder: number; itemCount: number }): string {
  const order = s.sortOrder < 0 ? ' · shows first' : s.sortOrder > 0 ? ` · order ${s.sortOrder}` : '';
  const items = s.itemCount === 0 ? 'no items' : s.itemCount === 1 ? '1 item' : `${s.itemCount} items`;
  return `${s.slaMinutes} min · ${s.printOnOutage ? 'prints if the screen is down' : 'no printing if the screen is down'} · ${items}${order}`;
}

/** The ticked ids that do not already cook at `stationId`. */
export function moveIds(rows: readonly Pick<RoutingRow, 'itemId' | 'stationId'>[], ticked: ReadonlySet<string>, stationId: string): string[] {
  return rows.filter((r) => ticked.has(r.itemId) && r.stationId !== stationId).map((r) => r.itemId);
}

export const movedWords = (n: number, station: string): string => (n === 0 ? `Nothing changed: those items already cook at ${station}.` : `${n} ${n === 1 ? 'item' : 'items'} now cook${n === 1 ? 's' : ''} at ${station}.`);
