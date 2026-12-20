/** T-563 R4 - which waiting sales belong to another store, and what the drain remembers about them. Plain functions: the hook only schedules them. */
import type { DrainReport, PosEvent } from '@/lib/pos-device';

/** A drain that reached the end of the outbox knows exactly which pairings the server refused; one that stopped early keeps what it knew before. */
export function nextHeldOrigins(prev: string[], report: Pick<DrainReport, 'stopped' | 'heldOrigins'>): string[] {
  return report.stopped === 'empty' ? report.heldOrigins : [...new Set([...prev, ...report.heldOrigins])];
}

/** T-755 S2: the server's own sentence for why sales are held. A drain that reached the end knows it all (none = nothing held); one that stopped early keeps what it knew. */
export function nextHeldMessage(prev: string | null, report: Pick<DrainReport, 'stopped' | 'heldMessage'>): string | null {
  return report.stopped === 'empty' ? (report.heldMessage ?? null) : (report.heldMessage ?? prev);
}

/** The waiting sales the server refused to take under this tablet's current store. Events of the current pairing are never "another store". */
export function heldSalesCount(events: PosEvent[], heldOrigins: string[], currentPairingId: string | null): number {
  return events.length - sendableEvents(events, heldOrigins, currentPairingId).length;
}

/** T-621: the waiting events THIS till can send. Held ones (another store's pairing, refused by the server) never drain here, so the update gate and the unsent-total warning must not count them. */
export function sendableEvents(events: PosEvent[], heldOrigins: string[], currentPairingId: string | null): PosEvent[] {
  return events.filter((e) => !(e.pairingId !== undefined && e.pairingId !== currentPairingId && heldOrigins.includes(e.pairingId)));
}
