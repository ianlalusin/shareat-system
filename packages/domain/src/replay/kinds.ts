/** T-725 R0 - the registry of replay kinds. R1-R5 add one line each. */
import { salesDayKind } from './sales-day';
import type { ReplayKind } from './types';

export const REPLAY_KINDS: Readonly<Record<string, ReplayKind>> = { [salesDayKind.kind]: salesDayKind };

export function kindsByName(names: readonly string[]): ReplayKind[] | { unknown: string } {
  const out: ReplayKind[] = [];
  for (const n of names) {
    const k = REPLAY_KINDS[n];
    if (!k) return { unknown: n };
    out.push(k);
  }
  return out;
}
