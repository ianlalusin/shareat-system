'use client';

/**
 * T-644 S4 - the cashier's side of one senior / PWD discount claim (docs/tasks/644-lobby-in-erp-pos.md, S4 and ruling 6). It is mounted ONLY while a claim is open, so closing it drops
 * everything. ⛔ The name and ID number live ONLY in this component's state: never localStorage, never a prop handed up, never a log line. The cashier compares them with the card, ticks
 * "I have seen the card", picks the diner number at the party's seated table and approves; or declines with one of the fixed reasons (no typing). Approving records the claim only: the
 * discount itself is added at payment, where the claim is offered to the cashier (`DiscountSheet`). A lost answer is checked with the server before anything is said.
 */
import { useEffect, useRef, useState } from 'react';
import { nativeAttrs, POS_CLAIM_DINER_RULES } from '@shareat/domain/field-rules';
import { Banner, Checkbox, Dialog } from '@/components/ui';
import { actionFailureSentence, isNavigating } from '@/lib/action-failure';
import { approveClaimAction, claimStatusAction, openClaimAction, rejectClaimAction } from '../lobby/actions';
import { DINER_BUTTONS_MAX, claimApproveBlock, dinerCount, decideWithRecheck, type OpenedClaimView } from './claims';

// Plain literals: the touch-target census reads them.
const PRIMARY = 'min-h-16 inline-flex w-full items-center justify-center rounded-full border border-transparent bg-brand px-6 text-base font-semibold text-white hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:bg-surface-border disabled:text-muted disabled:cursor-not-allowed';
const CHIP = 'min-h-12 inline-flex w-full items-center justify-start rounded-2xl border border-surface-border bg-surface px-4 py-2 text-left text-base font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50';
const DINER = 'min-h-12 min-w-12 shrink-0 rounded-2xl border px-3 text-lg font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50';
const STEP = 'min-h-12 min-w-12 shrink-0 rounded-2xl border border-surface-border bg-surface px-4 text-base font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50';
const NUMBOX = 'min-h-12 w-24 rounded-2xl border border-surface-border bg-surface px-2 text-center text-lg font-semibold text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50';
/** The diner number box's live check (the ceiling is the server's; the clamp in setDiner holds it to this table's heads). */
const DINER_ATTRS = nativeAttrs(POS_CLAIM_DINER_RULES.dinerNo);
const idle = 'border-surface-border bg-surface text-ink hover:bg-canvas';

/** `changed` is true after an approve or a reject, so the strip re-reads at once; `notice` is the sentence for the strip. */
export function ClaimDialog({ claimId, reasons, onClose }: { claimId: string; /** The company's reject reasons (id and sentence) from the snapshot; empty in a snapshot cached before they existed. */ reasons: readonly { id: string; label: string }[]; onClose: (changed: boolean, notice?: string) => void }) {
  const [opened, setOpened] = useState<OpenedClaimView | null>(null);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);
  const [dinerNo, setDinerNo] = useState<number | null>(null);
  const [cardSeen, setCardSeen] = useState(false); // always starts OFF: the cashier sees the card every time
  const [busy, setBusy] = useState(false);
  const busyNow = useRef(false);
  const started = useRef(false); // one "open" per mount: every open writes an audit row

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void (async () => {
      try {
        const r = await openClaimAction({ claimId });
        if (isNavigating(r)) return;
        if (r.ok) setOpened(r.claim);
        else setProblem(r.error);
      } catch (err) {
        setProblem(actionFailureSentence(err));
      } finally {
        setLoading(false);
      }
    })();
  }, [claimId]);

  // Closing wipes the name and ID number from memory (the dialog unmounts with it).
  const close = (changed: boolean, notice?: string) => {
    setOpened(null);
    setCardSeen(false);
    onClose(changed, notice);
  };

  const block = claimApproveBlock({ sessionRef: opened?.sessionRef ?? null, dinerNo, cardSeen });
  const kindLabel = opened?.kind === 'pwd' ? 'PWD' : 'Senior';
  const dinerMax = opened ? dinerCount(opened) : 1; // W-08: the seated table's heads, else the lobby party size
  const diners = opened && dinerMax <= DINER_BUTTONS_MAX ? Array.from({ length: dinerMax }, (_, n) => n + 1) : [];
  const setDiner = (v: number) => setDinerNo(Number.isFinite(v) ? Math.min(Math.max(1, Math.trunc(v)), dinerMax) : null);

  /** One move at a time (a ref, so a second tap in the same moment sees it). */
  const run = async (wanted: 'approved' | 'rejected', act: () => ReturnType<typeof approveClaimAction>) => {
    if (busyNow.current) return;
    busyNow.current = true;
    setBusy(true);
    setProblem(null);
    try {
      const r = await decideWithRecheck(wanted, { act, status: () => claimStatusAction({ claimId }) });
      if (r.done) close(true, wanted === 'approved' ? 'Discount claim approved. Add the discount when the table pays.' : 'Discount claim declined.');
      else setProblem(r.message);
    } finally {
      busyNow.current = false;
      setBusy(false);
    }
  };
  const approve = () => {
    if (!opened || opened.sessionRef === null || dinerNo === null || block !== null) return;
    const sessionId = opened.sessionRef;
    void run('approved', () => approveClaimAction({ claimId, sessionId, dinerNo, cardSeen: true }));
  };
  const reject = (reasonId: string) => {
    if (!opened) return;
    void run('rejected', () => rejectClaimAction({ claimId, reasonId }));
  };

  return (
    <Dialog open onClose={() => close(false)} title="Senior / PWD discount claim" description="Check the card against what the diner typed. Approving does not take any money off: add the discount when the table pays." size="md">
      {loading ? (
        <p className="text-base text-muted">Opening the claim…</p>
      ) : !opened ? (
        <Banner full tone="error">{problem ?? 'Could not open this claim.'}</Banner>
      ) : (
        <div className="flex flex-col gap-4">
          {problem ? <Banner full tone="error">{problem}</Banner> : null}
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-base text-ink">
            <dt className="text-muted">Kind</dt>
            <dd className="font-semibold">{kindLabel}</dd>
            <dt className="text-muted">Name</dt>
            <dd className="font-semibold break-words">{opened.holderName}</dd>
            <dt className="text-muted">ID number</dt>
            <dd className="font-semibold break-all">{opened.idNumber}</dd>
          </dl>
          {opened.sessionRef === null ? (
            <Banner full tone="info">Seat the party first, then approve the claim. You can still decline it.</Banner>
          ) : (
            <section aria-label="Diner" className="flex flex-col gap-2">
              <h3 className="text-sm font-semibold text-muted">Diner number at the table</h3>
              {dinerMax <= DINER_BUTTONS_MAX ? (
                <div className="relative flex flex-nowrap gap-2 overflow-x-auto pb-2 [scrollbar-width:thin]">
                  {diners.map((n) => (
                    <button key={n} type="button" className={`${DINER} ${dinerNo === n ? 'border-ink bg-ink text-canvas' : idle}`} aria-pressed={dinerNo === n} aria-label={`Diner ${n}`} disabled={busy} onClick={() => setDinerNo(n)}>
                      {n}
                    </button>
                  ))}
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <button type="button" className={STEP} disabled={busy || (dinerNo ?? 1) <= 1} onClick={() => setDiner((dinerNo ?? 2) - 1)}>
                    Less
                  </button>
                  <input {...DINER_ATTRS} className={NUMBOX} aria-label={`Diner number, 1 to ${dinerMax}`} value={dinerNo ?? ''} disabled={busy} onChange={(e) => (e.target.value === '' ? setDinerNo(null) : setDiner(Number(e.target.value)))} />
                  <button type="button" className={STEP} disabled={busy || (dinerNo ?? 0) >= dinerMax} onClick={() => setDiner((dinerNo ?? 0) + 1)}>
                    More
                  </button>
                  <span className="text-sm text-muted">of {dinerMax}</span>
                </div>
              )}
            </section>
          )}
          <Checkbox checked={cardSeen} disabled={busy} onChange={(e) => setCardSeen(e.target.checked)} label="I have seen the card" />
          {opened.sessionRef !== null && block ? <p className="text-sm text-muted">{block}</p> : null}
          <button type="button" className={PRIMARY} disabled={busy || block !== null} aria-disabled={busy || block !== null} onClick={approve}>
            {busy ? 'Saving…' : 'Approve'}
          </button>
          <div className="flex flex-col gap-2 border-t border-surface-border pt-3">
            <p className="text-sm text-muted">Or decline. The diner reads the sentence you pick.</p>
            {reasons.map((r) => (
              <button key={r.id} type="button" className={CHIP} disabled={busy} onClick={() => reject(r.id)}>
                {r.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </Dialog>
  );
}
