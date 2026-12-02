'use client';

/**
 * T-671 S4 - RECALL, in one removable piece (Ian is deciding whether to keep it: v1 has no recall). The Recall button and its server call live here and nowhere else on the
 * screen. To remove the feature: delete this file, the `<RecallButton>` use in RecentlyServed.tsx (and its `canRecall` / `onRecalled` props and the `quiet` ref in Kitchen.tsx),
 * `recallLineAction` in kitchen/actions.ts, and the RECALL block of packages/domain/src/pos/order.ts + `markLineRecalled`. No other feature depends on it.
 */
import { useState } from 'react';
import { recallLineAction } from '../kitchen/actions';

const RECALL = 'min-h-11 min-w-11 shrink-0 inline-flex items-center justify-center rounded-full border border-surface-border bg-surface px-4 text-sm font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
const NO_CONNECTION = 'That did not save. Check the internet and try again.';

/** Puts one served line back on the board. `onDone` after it worked, `onProblem` with the sentence to show when it did not. */
export function RecallButton({ storeId, lineId, label, onDone, onProblem }: { storeId: string; lineId: string; label: string; onDone: (lineId: string) => void; onProblem: (text: string | null) => void }) {
  const [busy, setBusy] = useState(false);
  const tap = async () => {
    if (busy) return;
    setBusy(true);
    onProblem(null);
    try {
      const r = await recallLineAction({ storeId, lineId });
      if (r.ok) onDone(lineId);
      else onProblem(r.error);
    } catch {
      onProblem(NO_CONNECTION);
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" data-erp-size="free" className={RECALL} disabled={busy} aria-label={`Recall: ${label}`} onClick={() => void tap()}>
      Recall
    </button>
  );
}
