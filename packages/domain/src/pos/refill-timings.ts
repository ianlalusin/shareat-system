/**
 * T-670 S3 - the store's refill pacing timings, read through ONE function.
 * shortcut: defaults until T-669 S2 lands; then import its getRefillTimings (same name and signature) and delete this file, so the merge swaps one import.
 * v1 customer app (lib/refill-cooldown.ts): 60 s after a meat's last SERVE, blocked while its refill is still in the kitchen (max 10 min), and no refills until the
 * first serving (package line) is served, max 20 min. At the POS these only WARN (Ian: "Warn staff, let them send").
 */
import type { Tx } from '@shareat/db';

export interface RefillTimings {
  /** Seconds a meat waits after its last serve before the next refill is asked for. */
  cooldownSeconds: number;
  /** Minutes a meat's refill still in the kitchen holds the next one back. */
  stillInKitchenMinutes: number;
  /** Minutes the table waits for its first serving before refills open. */
  firstServingMinutes: number;
}

export async function getRefillTimings(_tx: Tx, _orgId: string, _storeId: string, _at: Date): Promise<RefillTimings> {
  return { cooldownSeconds: 60, stillInKitchenMinutes: 10, firstServingMinutes: 20 };
}
