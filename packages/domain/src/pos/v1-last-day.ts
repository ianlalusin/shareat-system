/**
 * T-724 (DEF-1031) - a store's "Last day on v1": the last business day its sales still live in the old POS / old ERP. NULL = still on v1, no end.
 * ONE rule for both directions: the day-feed import (v1 -> v2) and the POS bridge (v2 -> v1) skip or refuse a business date AFTER it. The date is a
 * per-store setting (`pos_v1_store_links.v1_last_day`, edited on Settings > Old POS link), never a constant: stores move to v2 on different days.
 */
import { parseBusinessDate } from '@shareat/core/datetime';
import { humanDate } from '../shared/refusal-leaf';

/** True when `businessDate` (`YYYY-MM-DD`) is after the store's last day on v1; string order is date order. Null = no limit. */
export function isAfterV1LastDay(businessDate: string, v1LastDay: string | null): boolean {
  return v1LastDay !== null && businessDate.localeCompare(v1LastDay) > 0;
}

/** What a person is told for a date after the store's last day on v1. Names the store's date. */
export function v1LastDaySentence(v1LastDay: string): string {
  return `After ${dateWords(v1LastDay)}, the last day on the old POS for this store, sales are no longer copied from or sent to the old POS.`;
}

function dateWords(d: string): string {
  try {
    return humanDate(parseBusinessDate(d));
  } catch {
    return d;
  }
}
