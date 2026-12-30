'use client';

/**
 * T-792 (DEF-1117) - "Set aside": what a tablet did offline and the server refused. "Try again" re-runs it; "Discard" asks for a reason and keeps the record.
 * Pure presentation: the server (`replayQuarantinedEvent`, `discardQuarantinedEvent`) judges and answers with its own sentence. The event's payload never reaches this component.
 */
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Banner, Dialog, Input, Table, Td, Th, EmptyNote } from '@/components/ui';
import { actionFailureSentence } from '@/lib/action-failure';
import { peso } from '@/lib/format';
import { discardSetAsideFixAction, replaySetAsideFixAction, type FixResult } from './actions';

export interface SetAsideEvent {
  id: string;
  /** Device time, already formatted for the screen. */
  when: string;
  what: string;
  who: string;
  /** The sale's total; null for anything that carries none. */
  amount: string | null;
  why: string;
}
export type TrySetAside = (input: { storeId: string; eventId: string }) => Promise<FixResult>;
export type DiscardSetAside = (input: { storeId: string; eventId: string; reason: string }) => Promise<FixResult>;

// Plain literals: the touch-target census reads them.
const SECONDARY = 'min-h-12 min-w-12 inline-flex items-center justify-center gap-2 rounded-full border border-surface-border bg-surface px-4 text-base font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50';
const PRIMARY = 'min-h-12 min-w-12 inline-flex items-center justify-center gap-2 rounded-full border border-transparent bg-brand px-4 text-base font-semibold text-white hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50';
const REASON_MAX = 200;

export function SetAside({ storeId, items, tryAgain, discard }: { storeId: string; items: readonly SetAsideEvent[]; tryAgain?: TrySetAside; discard?: DiscardSetAside }) {
  const router = useRouter();
  const [discarding, setDiscarding] = useState<SetAsideEvent | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const close = () => {
    setDiscarding(null);
    setReason('');
    setProblem(null);
  };
  const send = async (id: string, call: () => Promise<FixResult>) => {
    if (busy) return;
    setBusy(id);
    setProblem(null);
    try {
      const answer = await call();
      if (answer.ok) {
        close();
        router.refresh();
      } else setProblem(answer.error);
    } catch (err) {
      setProblem(actionFailureSentence(err));
    } finally {
      setBusy(null);
    }
  };
  const canDiscard = busy === null && reason.trim().length > 0;

  return (
    <section className="space-y-2" aria-label="Set aside">
      <h2 className="text-lg font-semibold">Set aside ({items.length})</h2>
      {problem && !discarding ? (
        <Banner tone="error" full>
          {problem}
        </Banner>
      ) : null}
      {items.length === 0 ? (
        <EmptyNote>Nothing set aside.</EmptyNote>
      ) : (
        <Table dense label="Set aside" card={{ title: 'What', subtitle: 'Why it was refused', keys: ['Amount'] }}>
          <thead>
            <tr>
              <Th>When</Th>
              <Th>What</Th>
              <Th>Who</Th>
              <Th numeric>Amount</Th>
              <Th>Why it was refused</Th>
              <Th>Answer</Th>
            </tr>
          </thead>
          <tbody>
            {items.map((row) => {
              const retry = `Try again: ${row.what}, ${row.when}`;
              const drop = `Discard: ${row.what}, ${row.when}`;
              return (
                <tr key={row.id}>
                  <Td>{row.when}</Td>
                  <Td>{row.what}</Td>
                  <Td>{row.who}</Td>
                  <Td className="text-right tabular-nums">{row.amount === null ? '—' : peso(row.amount)}</Td>
                  <Td>{row.why}</Td>
                  <Td>
                    <span className="flex flex-wrap gap-2">
                      <button type="button" data-erp-size="free" className={PRIMARY} title={retry} aria-label={retry} disabled={busy !== null} onClick={() => void send(row.id, () => (tryAgain ?? replaySetAsideFixAction)({ storeId, eventId: row.id }))}>
                        {busy === row.id && !discarding ? 'Trying…' : 'Try again'}
                      </button>
                      <button
                        type="button"
                        data-erp-size="free"
                        className={SECONDARY}
                        title={drop}
                        aria-label={drop}
                        disabled={busy !== null}
                        onClick={() => {
                          setProblem(null);
                          setDiscarding(row);
                        }}
                      >
                        Discard
                      </button>
                    </span>
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}
      <Dialog
        open={discarding !== null}
        onClose={close}
        title="Discard this record"
        description={discarding ? `${discarding.what} from ${discarding.when}. The record is kept, but the sale will not be counted.` : ''}
        size="sm"
      >
        <div className="space-y-4 p-4">
          <label className="grid gap-2">
            <span className="text-sm font-semibold">Reason</span>
            <Input type="text" autoComplete="off" maxLength={REASON_MAX} value={reason} onChange={(e) => setReason(e.target.value.slice(0, REASON_MAX))} />
          </label>
          {problem ? (
            <Banner tone="error" full>
              {problem}
            </Banner>
          ) : null}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" data-erp-size="free" className={SECONDARY} onClick={close}>
              Cancel
            </button>
            <button
              type="button"
              data-erp-size="free"
              className={PRIMARY}
              disabled={!canDiscard}
              aria-disabled={!canDiscard}
              onClick={() => {
                if (discarding) void send(discarding.id, () => (discard ?? discardSetAsideFixAction)({ storeId, eventId: discarding.id, reason: reason.trim() }));
              }}
            >
              {busy ? 'Saving…' : 'Discard'}
            </button>
          </div>
        </div>
      </Dialog>
    </section>
  );
}
