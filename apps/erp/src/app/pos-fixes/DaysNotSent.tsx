'use client';

/**
 * W-01 S1 - "Days not sent to v1": a closed day whose copy to v1 failed (or has not gone yet) with a Resend button. A resend rewrites the whole day, so pressing it twice is harmless.
 * Pure presentation: the server (`resendV1Bridge`) judges and answers with its own sentence.
 */
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Banner, Table, Td, Th } from '@/components/ui';
import { actionFailureSentence } from '@/lib/action-failure';
import { peso } from '@/lib/format';
import { resendV1FixAction, type FixResult } from './actions';

export interface UnsentDay {
  businessDate: string;
  zNo: number;
  grossTotal: string;
  /** 'failed' = tried and refused; 'pending' = not yet tried. */
  status: 'failed' | 'pending';
}
export type ResendDay = (input: { storeId: string; businessDate: string }) => Promise<FixResult>;

// Plain literal: the touch-target census reads it.
const SECONDARY = 'min-h-12 min-w-12 inline-flex items-center justify-center gap-2 rounded-full border border-surface-border bg-surface px-4 text-base font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50';

export function DaysNotSent({ storeId, days, resend }: { storeId: string; days: readonly UnsentDay[]; resend?: ResendDay }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const send = async (d: UnsentDay) => {
    if (busy) return;
    setBusy(d.businessDate);
    setProblem(null);
    try {
      const answer = await (resend ?? resendV1FixAction)({ storeId, businessDate: d.businessDate });
      if (answer.ok) router.refresh();
      else setProblem(answer.error);
    } catch (err) {
      setProblem(actionFailureSentence(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="space-y-2" aria-label="Days not sent to v1">
      <h2 className="text-lg font-semibold">Days not sent to v1 ({days.length})</h2>
      {problem ? <Banner tone="error">{problem}</Banner> : null}
      {days.length === 0 ? (
        <p className="text-sm text-muted">Every closed day reached v1.</p>
      ) : (
        <Table dense label="Days not sent to v1">
          <thead>
            <tr>
              <Th>Day</Th>
              <Th>Z no</Th>
              <Th numeric>Sales</Th>
              <Th>Status</Th>
              <Th>Send</Th>
            </tr>
          </thead>
          <tbody>
            {days.map((d) => (
              <tr key={d.businessDate}>
                <Td>{d.businessDate}</Td>
                <Td>{d.zNo}</Td>
                <Td className="text-right tabular-nums">{peso(d.grossTotal)}</Td>
                <Td>{d.status === 'failed' ? 'Failed' : 'Not sent'}</Td>
                <Td>
                  <button type="button" data-erp-size="free" className={SECONDARY} disabled={busy !== null} aria-disabled={busy !== null} onClick={() => void send(d)}>
                    {busy === d.businessDate ? 'Sending…' : 'Resend'}
                  </button>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </section>
  );
}
