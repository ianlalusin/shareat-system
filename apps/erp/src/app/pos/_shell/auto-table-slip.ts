/**
 * T-805 - the table's QR slip prints by itself when the server says a dine-in table of this tablet has started. The shell calls this from its one results handler,
 * so every way of starting a table (seat a party, a lobby party, a reservation) is covered by the `stand.opened` they all send. It never holds up the cashier,
 * never opens a browser's print dialog, and never logs the code or the link.
 */
import { getMeta, setMeta, type PosEvent, type PosEventResult } from '@/lib/pos-device';
import { isNavigating } from '@/lib/action-failure';
import { printFailedNotice, printTableSlip, printerMode } from '@/lib/pos-print/adapter';
import { layoutOfDevice } from '@/lib/pos-print/device-layout';
import { loadSavedPrinter } from '@/lib/pos-print/native';
import { tableCodeAction } from '../table-code/actions';

/** A table started offline prints when it reaches the server; older than this, it does not, so reconnecting never prints a burst of slips nobody is waiting for. */
export const AUTO_SLIP_MAX_AGE_MS = 15 * 60 * 1000;
export const AUTO_SLIP_LINK_WAIT_MS = 6_000;
export const TABLE_SLIP_FAILED = 'The table QR did not print. Open Table code to print it.';

/** The tables already handled on this tablet, newest last. */
const PRINTED_KEY = 'app.tableSlipsPrinted';
const PRINTED_KEEP = 200;

export interface AutoSlipNow {
  storeId: string | null;
  /** This cash register's switch. */
  on: boolean;
  /** Signed in online as a person: the table code needs their own session. False when signed out or under an offline sign-in. */
  signedIn: boolean;
  notify: (message: string) => void;
}

let claiming: Promise<unknown> = Promise.resolve();

/** True the first time a table is asked for, remembered BEFORE anything prints. In turn, so two answers at once cannot both win. */
function claim(sessionId: string): Promise<boolean> {
  const run = claiming.then(async () => {
    const done = (await getMeta<string[]>(PRINTED_KEY)) ?? [];
    if (done.includes(sessionId)) return false;
    await setMeta(PRINTED_KEY, [...done, sessionId].slice(-PRINTED_KEEP));
    return true;
  });
  claiming = run.catch(() => undefined);
  return run;
}

/** The dine-in tables the server now holds (`duplicate`: it already had them, as after a lost answer) that were started recently. */
function startedTables(sent: readonly PosEvent[], results: readonly PosEventResult[], nowMs: number): string[] {
  const held = new Set(results.filter((r) => r.status === 'applied' || r.status === 'duplicate').map((r) => r.seq));
  return sent
    .filter((e) => e.kind === 'stand.opened' && held.has(e.seq) && e.payload.mode === 'dine_in' && nowMs - Date.parse(e.occurredAtDevice) <= AUTO_SLIP_MAX_AGE_MS)
    .map((e) => String(e.payload.sessionId));
}

async function codeOf(storeId: string, sessionId: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('table code not answered in time')), AUTO_SLIP_LINK_WAIT_MS);
  });
  try {
    return await Promise.race([tableCodeAction({ storeId, sessionId }), late]);
  } finally {
    clearTimeout(timer);
  }
}

async function printOne(storeId: string, sessionId: string, notify: AutoSlipNow['notify']): Promise<void> {
  try {
    if (!(await claim(sessionId))) return;
    const answer = await codeOf(storeId, sessionId);
    if (isNavigating(answer)) return;
    if (!answer.ok) {
      if (!answer.noSlip) notify(TABLE_SLIP_FAILED); // the diner app is off, or the table is already closed: there is nothing to hand over
      return;
    }
    const saved = await loadSavedPrinter().catch(() => null);
    if ((await printTableSlip(answer.view, layoutOfDevice(saved))) === 'failed') notify(printFailedNotice(TABLE_SLIP_FAILED));
  } catch (err) {
    console.error('[pos table slip] could not print by itself', err instanceof Error ? err.name : 'unknown');
    notify(TABLE_SLIP_FAILED);
  }
}

export async function autoPrintTableSlips(sent: readonly PosEvent[], results: readonly PosEventResult[], now: AutoSlipNow): Promise<void> {
  const { storeId, on, signedIn, notify } = now;
  if (!storeId || !on || !signedIn || printerMode() !== 'plugin') return;
  for (const sessionId of startedTables(sent, results, Date.now())) await printOne(storeId, sessionId, notify);
}
