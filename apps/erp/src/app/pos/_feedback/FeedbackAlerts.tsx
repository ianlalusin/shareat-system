'use client';

/**
 * T-731 S3 - the alert list of the POS Feedback tab. Presentation only: the server judges every acknowledge and answers with its own sentence. Refreshes itself every
 * `FEEDBACK_REFRESH_MS` while the page is visible, so a new alert appears without a tap. Diner words are plain text, rendered as text (React escapes them).
 */
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { actionFailureSentence, isNavigating } from '@/lib/action-failure';
import { Banner, NumTd, Table, Td, Th } from '@/components/ui';
import { acknowledgeFeedbackAlertAction } from '../feedback/actions';

export const FEEDBACK_REFRESH_MS = 30_000;

export interface AlertRow {
  id: string;
  table: string;
  rating: number;
  suggestion: string | null;
  name: string | null;
  when: string;
}

// Plain literal: the touch-target census reads it.
const SECONDARY = 'min-h-12 min-w-12 inline-flex items-center justify-center gap-2 rounded-full border border-surface-border bg-surface px-4 text-base font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50';

export function FeedbackAlerts({ storeId, rows }: { storeId: string; rows: readonly AlertRow[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') router.refresh();
    }, FEEDBACK_REFRESH_MS);
    return () => clearInterval(t);
  }, [router]);

  const acknowledge = async (feedbackId: string) => {
    if (busy) return;
    setBusy(feedbackId);
    setProblem(null);
    try {
      const r = await acknowledgeFeedbackAlertAction({ storeId, feedbackId });
      if (isNavigating(r)) return;
      if (r.ok) router.refresh();
      else setProblem(r.error);
    } catch (err) {
      setProblem(actionFailureSentence(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="space-y-2" aria-label="Feedback alerts">
      <h2 className="text-lg font-semibold">Waiting ({rows.length})</h2>
      {problem ? <Banner full tone="error">{problem}</Banner> : null}
      {rows.length === 0 ? (
        <p className="text-sm text-muted">No low-star feedback is waiting.</p>
      ) : (
        <Table label="Feedback alerts" card={{ title: 'Table', subtitle: 'Stars', keys: ['When', 'Name', 'Comment'] }}>
          <thead>
            <tr>
              <Th>Table</Th>
              <Th numeric>Stars</Th>
              <Th>When</Th>
              <Th>Name</Th>
              <Th>Comment</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} data-feedback-alert>
                <Td className="font-medium">{r.table}</Td>
                <NumTd>{r.rating}</NumTd>
                <Td className="tabular-nums">{r.when}</Td>
                <Td>{r.name ?? 'No name'}</Td>
                <Td className="max-w-md whitespace-pre-wrap break-words">{r.suggestion ?? 'No comment'}</Td>
                <Td className="text-right">
                  <button type="button" data-erp-size="free" data-card-ignore className={SECONDARY} disabled={busy !== null} aria-disabled={busy !== null} onClick={() => void acknowledge(r.id)}>
                    {busy === r.id ? 'Saving…' : 'Acknowledge'}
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
