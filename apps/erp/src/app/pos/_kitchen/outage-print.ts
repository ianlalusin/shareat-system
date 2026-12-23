/**
 * T-529 R3 - the outage backstop. While the store tablet is OFFLINE, an order sent to the kitchen also goes out on paper: one kitchen ticket per station (only
 * stations whose `printOnOutage` is true in the snapshot) and one slip per refill. While ONLINE nothing prints: the kitchen screen is the source of truth.
 * The device store, the printer and the menu are injected, so this is plain logic with no browser in it. A print failure never loses the order (it is
 * already saved): the paper comes back as a job the screen offers to Reprint.
 */
import { standShortLabel } from '@shareat/domain/pos/stand-label';
import { refillLineName, refillText } from '@shareat/domain/pos/refill-text';
import { formatKitchenTicket, formatRefillSlip } from '@/lib/pos-print';
import type { KitchenTicketView, PrintLayout } from '@/lib/pos-print';
import { asStoreMenu, type MenuLike } from '../_orders/menu-filter';
import { seatingLines } from './cards';
import type { SeatingCount } from '@shareat/domain/pos/rules-leaf';

export const KITCHEN_TICKET_SEQ_KEY = 'app.kitchenTicketSeq';
/** The ticket label when the till number is unknown: an honest blank, never `K-0-…`. */
export const NO_TICKET_NO = 'K-—';
/** The ticket for a line with no station, or a station this tablet does not know: no station means no rule to skip it, so it always prints. */
export const CATCH_ALL_STATION = 'Kitchen';
export const UNKNOWN_ITEM = 'Unknown item';
export const PRINT_FAILED_NOTE = 'Kitchen ticket did not print. Tap Reprint.';

export interface PrintJob {
  lines: string[];
  copies: number;
}
export interface OutageResult {
  printed: number;
  failed: PrintJob[];
  message: string | null;
}
type Printer = (lines: string[], o: { copies: number }) => Promise<'printed' | 'fallback' | 'failed'>;
type MetaGet = <T>(key: string) => Promise<T | null>;
type MetaSet = <T>(key: string, value: T) => Promise<void>;
export interface TableSeating {
  counts?: readonly SeatingCount[] | null;
  note?: string | null;
  /** The time of the table's earliest order; absent = it has none yet. */
  firstAt?: string;
}
export interface OutageDeps {
  /** T-775: the counts and note of tables that are already open, by session id: a `lines.added` payload carries only the id. */
  seating?: Record<string, TableSeating>;
  online: boolean;
  menu: MenuLike;
  stands: { id: string; number: number; /** T-655: the optional table name. */ name?: string | null }[];
  /** Null when the cached snapshot does not carry the till number yet: the ticket then prints `K-—` and uses no counter. */
  terminalNo: number | null;
  layout: PrintLayout;
  copies: number;
  /** Already formatted by the caller. */
  sentAtLocal: string;
  /** The label of a table that is ALREADY open, by session id: a `lines.added` payload only carries the session id. */
  tableLabels: Record<string, string | null>;
  printLines: Printer;
  /** C-10: why the last print failed (the adapter's reason), said ahead of the Reprint line. */
  lastPrintFailure?: () => string | null;
  getMeta: MetaGet;
  setMeta: MetaSet;
}

// Calls that overlap (two events in one tick) must not read the same counter: they queue here, and each writes its number back before the next reads.
let counterQueue: Promise<unknown> = Promise.resolve();

/** `K-<terminal>-<n>`: a print reference kept on the device, never sent to the server. The number is written BEFORE it is returned, so a crash cannot reuse it. */
export function nextKitchenTicketNo(d: { terminalNo: number; getMeta: MetaGet; setMeta: MetaSet }): Promise<string> {
  const run = counterQueue.then(async () => {
    const next = ((await d.getMeta<number>(KITCHEN_TICKET_SEQ_KEY)) ?? 0) + 1;
    await d.setMeta(KITCHEN_TICKET_SEQ_KEY, next);
    return `K-${d.terminalNo}-${next}`;
  });
  counterQueue = run.catch(() => undefined);
  return run;
}

interface EventLine {
  menuItemId?: unknown;
  variantId?: unknown;
  qty?: unknown;
  note?: unknown;
  optionValueIds?: unknown;
}

/** The name the server stores on the line (domain `addLines`): the item, then its size, then the chosen options. The note travels apart. */
function lineName(menu: ReturnType<typeof asStoreMenu>, l: EventLine, refill = false): { name: string; stationId: string | null; isSide: boolean } {
  const item = menu.items.find((i) => i.id === l.menuItemId);
  if (!item) return { name: UNKNOWN_ITEM, stationId: null, isSide: false }; // an order is never dropped because this tablet's menu is older than the order
  const variant = item.variants.find((v) => v.id === l.variantId) ?? item.variants.find((v) => v.isDefault) ?? item.variants[0];
  const chosen = new Set(Array.isArray(l.optionValueIds) ? (l.optionValueIds as string[]) : []);
  const options = (variant?.optionGroups ?? []).flatMap((g) => g.values.filter((v) => chosen.has(v.id)).map((v) => v.name));
  // T-670: a refill reads "Pork - Bulgogi" (the flavour after a dash, no size), exactly as the server stores it.
  if (refill) return { name: refillLineName(item.name, options), stationId: item.stationId, isSide: item.refillIsSide === true };
  return { name: `${item.name}${variant?.label ? ` - ${variant.label}` : ''}${options.length ? ` + ${options.join(', ')}` : ''}`, stationId: item.stationId, isSide: false };
}

async function send(printLines: Printer, job: PrintJob, tally: OutageResult): Promise<void> {
  let outcome: 'printed' | 'fallback' | 'failed';
  try {
    outcome = await printLines(job.lines, { copies: job.copies });
  } catch (err) {
    console.error('[pos outage print] the printer threw', err);
    outcome = 'failed';
  }
  if (outcome === 'failed') tally.failed.push(job);
  else tally.printed += 1;
}

const settle = (t: OutageResult, reason?: string | null): OutageResult => ({ ...t, message: t.failed.length > 0 ? [reason, PRINT_FAILED_NOTE].filter(Boolean).join(' ') : null });

export async function printOutageForEvent(deps: OutageDeps, event: { kind: string; payload: Record<string, unknown> }): Promise<OutageResult> {
  const tally: OutageResult = { printed: 0, failed: [], message: null };
  if (deps.online) return tally;
  const p = event.payload as { sessionId?: unknown; standId?: unknown; mode?: unknown; lines?: unknown };
  const lines = (Array.isArray(p.lines) ? p.lines : []) as EventLine[];
  const menu = asStoreMenu(deps.menu);

  if (event.kind === 'refill.requested') {
    const items = lines.flatMap((l) => {
      const n = lineName(menu, l, true);
      return typeof l.qty === 'number' ? [{ name: n.name, qty: l.qty, text: refillText({ name: n.name, qty: l.qty, isSide: n.isSide }), note: typeof l.note === 'string' && l.note !== '' ? l.note : null }] : [];
    });
    if (items.length === 0) return tally;
    const label = (typeof p.sessionId === 'string' ? deps.tableLabels[p.sessionId] : null) ?? '-';
    await send(deps.printLines, { lines: formatRefillSlip({ tableLabel: label, sentAtLocal: deps.sentAtLocal, items, offline: true }, deps.layout), copies: deps.copies }, tally);
    return settle(tally, deps.lastPrintFailure?.());
  }

  if (event.kind !== 'stand.opened' && event.kind !== 'lines.added') return tally;
  const tableLabel =
    event.kind === 'stand.opened'
      ? p.mode === 'take_out' || typeof p.standId !== 'string'
        ? null
        : (() => { const st = deps.stands.find((s) => s.id === p.standId); return st ? (standShortLabel({ number: st.number, name: st.name }) ?? '-') : '-'; })()
      : ((typeof p.sessionId === 'string' ? deps.tableLabels[p.sessionId] : null) ?? null);
  const known = new Set(menu.stations.map((s) => s.id));
  const byStation = new Map<string | null, KitchenTicketView['items']>();
  for (const l of lines) {
    const n = lineName(menu, l);
    if (typeof l.qty !== 'number') continue;
    const key = n.stationId !== null && known.has(n.stationId) ? n.stationId : null;
    byStation.set(key, [...(byStation.get(key) ?? []), { name: n.name, qty: l.qty, note: typeof l.note === 'string' && l.note !== '' ? l.note : null }]);
  }
  // The stations in menu order (only those that print on an outage), then the catch-all for lines with no known station, which always prints.
  const tickets = [...menu.stations.filter((s) => s.printOnOutage).map((s) => ({ key: s.id as string | null, name: s.name })), { key: null, name: CATCH_ALL_STATION }];
  // Phase 1: reserve every number and build every job. A throw here means nothing is on paper yet, so the caller may safely retry the whole event (a number
  // already reserved is simply skipped: a gap in K-numbers is harmless). Phase 2 only sends, and `send` never throws, so once any paper may be out the
  // event always comes back as a result (T-561 audit F3): unsent or uncertain jobs are in `failed` for Reprint, never replayed automatically.
  const jobs: PrintJob[] = [];
  // T-775: only the table's first order carries the counts and the note.
  const open = typeof p.sessionId === 'string' ? deps.seating?.[p.sessionId] : undefined;
  const at = (lines[0] as { addedAtDevice?: unknown } | undefined)?.addedAtDevice;
  const payload = event.payload as { seatingCounts?: SeatingCount[]; seatingNote?: string };
  const seating = seatingLines(event.kind === 'stand.opened' ? { counts: payload.seatingCounts, note: payload.seatingNote } : open && (open.firstAt === undefined || open.firstAt === at) ? open : null);
  for (const t of tickets) {
    const items = byStation.get(t.key);
    if (!items) continue;
    const ticketNo = deps.terminalNo === null ? NO_TICKET_NO : await nextKitchenTicketNo({ ...deps, terminalNo: deps.terminalNo });
    jobs.push({ lines: formatKitchenTicket({ stationName: t.name, tableLabel, ticketNo, sentAtLocal: deps.sentAtLocal, items, offline: true, ...(seating.length > 0 ? { seating } : {}) }, deps.layout), copies: deps.copies });
  }
  for (const job of jobs) await send(deps.printLines, job, tally);
  return settle(tally, deps.lastPrintFailure?.());
}

/** Prints the same paper again. It uses no ticket number: the number is in the lines already. */
export async function reprintOutage(deps: { printLines: Printer; lastPrintFailure?: () => string | null }, jobs: PrintJob[]): Promise<OutageResult> {
  const tally: OutageResult = { printed: 0, failed: [], message: null };
  for (const job of jobs) await send(deps.printLines, job, tally);
  return settle(tally, deps.lastPrintFailure?.());
}
