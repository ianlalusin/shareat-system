'use client';

/**
 * T-742 (W-01 S2) - "Waiting approvals": the refunds and deposit refunds / keeps a cashier asked a manager to approve from the till. Approve (a confirm modal) or Decline (a modal that asks for the
 * reason, T-740 R2). Pure presentation: the server (`decidePostSaleApproval`) judges - the capability at the store, a request from a closed day, a request already decided - and answers with its own sentence.
 */
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Banner, Dialog, Table, Td, Th } from '@/components/ui';
import { peso } from '@/lib/format';
import { decideApprovalFixAction, type FixResult } from './actions';

export interface WaitingApproval {
  id: string;
  kind: 'refund' | 'deposit_refund' | 'deposit_keep';
  /** The receipt number (a refund) or the reservation's booked-for time and party size (a deposit). Never a person's name. */
  subject: string;
  amount: string;
  reason: string;
  /** Already formatted for the screen. */
  askedAt: string;
}
export type DecideApproval = (input: { storeId: string; id: string; decision: 'approve' | 'decline'; reason: string }) => Promise<FixResult>;

const KIND_WORDS: Record<WaitingApproval['kind'], string> = { refund: 'Refund', deposit_refund: 'Deposit refund', deposit_keep: 'Deposit kept' };

// Plain literals: the touch-target census reads them.
const SECONDARY = 'min-h-12 min-w-12 inline-flex items-center justify-center gap-2 rounded-full border border-surface-border bg-surface px-4 text-base font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50';
const PRIMARY = 'min-h-12 min-w-12 inline-flex items-center justify-center gap-2 rounded-full border border-transparent bg-brand px-4 text-base font-semibold text-white hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50';
const REASON_MIN = 3;

type Asking = { item: WaitingApproval; decision: 'approve' | 'decline' } | null;

export function WaitingApprovals({ storeId, items, decide }: { storeId: string; items: readonly WaitingApproval[]; decide?: DecideApproval }) {
  const router = useRouter();
  const [asking, setAsking] = useState<Asking>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const close = () => {
    setAsking(null);
    setReason('');
    setProblem(null);
  };
  const send = async () => {
    if (!asking || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const answer = await (decide ?? decideApprovalFixAction)({ storeId, id: asking.item.id, decision: asking.decision, reason: reason.trim() });
      if (answer.ok) {
        close();
        router.refresh();
      } else setProblem(answer.error);
    } catch {
      setProblem('The answer could not be saved. Check the internet and try again.');
    } finally {
      setBusy(false);
    }
  };
  const declining = asking?.decision === 'decline';
  const canSend = !busy && (!declining || reason.trim().length >= REASON_MIN);

  return (
    <section className="space-y-2" aria-label="Waiting approvals">
      <h2 className="text-lg font-semibold">Waiting approvals ({items.length})</h2>
      {items.length === 0 ? (
        <p className="text-sm text-muted">Nothing waiting.</p>
      ) : (
        <Table dense label="Waiting approvals">
          <thead>
            <tr>
              <Th>What</Th>
              <Th>For</Th>
              <Th numeric>Amount</Th>
              <Th>Reason</Th>
              <Th>Asked</Th>
              <Th>Answer</Th>
            </tr>
          </thead>
          <tbody>
            {items.map((i) => (
              <tr key={i.id}>
                <Td>{KIND_WORDS[i.kind]}</Td>
                <Td className="font-mono">{i.subject}</Td>
                <Td className="text-right tabular-nums">{peso(i.amount)}</Td>
                <Td>{i.reason}</Td>
                <Td>{i.askedAt}</Td>
                <Td>
                  <span className="flex flex-wrap gap-2">
                    <button type="button" data-erp-size="free" className={PRIMARY} onClick={() => setAsking({ item: i, decision: 'approve' })}>
                      Approve
                    </button>
                    <button type="button" data-erp-size="free" className={SECONDARY} onClick={() => setAsking({ item: i, decision: 'decline' })}>
                      Decline
                    </button>
                  </span>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      <Dialog
        open={asking !== null}
        onClose={close}
        title={declining ? 'Decline this request' : 'Approve this request'}
        description={asking ? `${KIND_WORDS[asking.item.kind]} of ${peso(asking.item.amount)} for ${asking.item.subject}. ${declining ? 'The cashier sees your reason.' : 'The cashier can then pay it out at the till.'}` : ''}
        size="sm"
      >
        <div className="space-y-4 p-4">
          {declining ? (
            <label className="block space-y-2">
              <span className="block text-sm font-semibold">Reason</span>
              <input type="text" data-erp-size="free" maxLength={200} autoComplete="off" className="min-h-12 w-full rounded-2xl border border-field-border bg-field px-4 text-base text-ink" value={reason} onChange={(e) => setReason(e.target.value)} />
            </label>
          ) : null}
          {problem ? <Banner tone="error">{problem}</Banner> : null}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" data-erp-size="free" className={SECONDARY} onClick={close}>
              Cancel
            </button>
            <button type="button" data-erp-size="free" className={PRIMARY} disabled={!canSend} aria-disabled={!canSend} onClick={() => void send()}>
              {busy ? 'Saving…' : declining ? 'Decline' : 'Approve'}
            </button>
          </div>
        </div>
      </Dialog>
    </section>
  );
}
