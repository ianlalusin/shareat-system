'use client';

/**
 * T-681 S3+S4 - v1's cashier ApprovalQueue: each pending change request with the table, who asked, old -> new and the reason. Approve (a confirm box first) applies it; Reject (a confirm box, no reason)
 * changes nothing. The server judges `record_sale` again and applies the change in one transaction: if it cannot (the package is served, the package went off sale) the request stays pending and the
 * sentence is shown here. Online only (a Server Action), like the other cashier corrections. T-800: a lower guest count after the package was served asks for a manager's passcode in the box.
 */
import { useState } from 'react';
import { Banner } from '@/components/ui';
import { actionFailureSentence, isNavigating } from '@/lib/action-failure';
import { standLabel } from '@shareat/domain/pos/stand-label';
import { decideChangeAction, previewChangeAction } from '../refills/actions';
import { LineApprovalField } from '../_shell/LineApprovalField';

export interface ChangeRequestRow {
  id: string;
  sessionId: string;
  kind: 'heads' | 'package';
  requestedHeads: number | null;
  requestedPackageName: string | null;
  currentPackageName: string | null;
  reasonLabel: string;
  reasonNote: string | null;
  requestedByName: string;
  standNumber: number | null;
  standName: string | null;
  billedHeads: number;
}

// Plain literals: the touch-target census reads them.
const GO = 'min-h-12 min-w-12 flex-1 inline-flex items-center justify-center whitespace-nowrap rounded-full border border-transparent bg-brand px-2 text-base font-semibold text-white hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50';
const NO = 'min-h-12 min-w-12 flex-1 inline-flex items-center justify-center whitespace-nowrap rounded-full border border-danger bg-surface px-2 text-base font-semibold text-danger hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50';
const PLAIN = 'min-h-12 min-w-12 flex-1 inline-flex items-center justify-center whitespace-nowrap rounded-full border border-surface-border bg-surface px-2 text-base font-semibold text-ink hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink disabled:opacity-50';

export function describeChange(r: ChangeRequestRow): string {
  return r.kind === 'heads' ? `Guests: ${r.billedHeads} → ${r.requestedHeads}` : `Package: ${r.currentPackageName ?? 'current'} → ${r.requestedPackageName ?? 'new package'}`;
}

export function ApprovalQueue({ storeId, rows, online }: { storeId: string; rows: readonly ChangeRequestRow[]; online: boolean }) {
  const [confirm, setConfirm] = useState<{ id: string; decision: 'approve' | 'reject' } | null>(null);
  const [busy, setBusy] = useState(false);
  /** Audit H1: what approving would do (read before the cashier confirms). */
  const [preview, setPreview] = useState<{ id: string; blocked: string | null; notes: string[]; needsManager: boolean } | null>(null);
  const [pin, setPin] = useState('');
  const [problem, setProblem] = useState<{ id: string; text: string } | null>(null);
  if (rows.length === 0) return null;
  const close = () => {
    setConfirm(null);
    setPreview(null);
    setPin('');
  };
  const askApprove = async (id: string) => {
    setProblem(null);
    setPreview(null);
    setPin('');
    setConfirm({ id, decision: 'approve' });
    try {
      const r = await previewChangeAction({ storeId, requestId: id });
      if (isNavigating(r)) return;
      if (r.ok) setPreview({ id, blocked: r.blocked, notes: r.notes, needsManager: r.needsManager });
      else setProblem({ id, text: r.error });
    } catch (err) {
      setProblem({ id, text: actionFailureSentence(err, online) });
    }
  };
  const decide = async (id: string, decision: 'approve' | 'reject') => {
    setBusy(true);
    setProblem(null);
    const manager = decision === 'approve' && preview?.id === id && preview.needsManager;
    try {
      const r = await decideChangeAction({ storeId, requestId: id, decision, ...(manager ? { pin } : {}) });
      if (isNavigating(r)) return;
      if (!r.ok) setProblem({ id, text: r.error });
      if (!r.ok && manager) setPin('');
      else close();
    } catch (err) {
      setProblem({ id, text: actionFailureSentence(err, online) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-label="Change requests" className="space-y-2 rounded-2xl border border-warning bg-warning-soft p-4">
      <h2 className="text-lg font-semibold">{`Change requests (${rows.length})`}</h2>
      {online ? null : <Banner full tone="info">Approving needs the internet. Connect, then decide.</Banner>}
      <ul className="space-y-2">
        {rows.map((r) => {
          const table = standLabel({ number: r.standNumber ?? 0, name: r.standName });
          const asking = confirm?.id === r.id ? confirm.decision : null;
          const manager = asking === 'approve' && preview?.id === r.id && preview.blocked === null && preview.needsManager;
          return (
            <li key={r.id} data-request={r.id} className="space-y-2 rounded-2xl border border-surface-border bg-surface p-4">
              <p className="text-base font-bold">{`${table} · ${describeChange(r)}`}</p>
              <p className="text-sm text-muted">{`Asked by ${r.requestedByName} · ${r.reasonLabel}${r.reasonNote ? `: ${r.reasonNote}` : ''}`}</p>
              {problem?.id === r.id ? <Banner full tone="error">{problem.text}</Banner> : null}
              {asking ? (
                <div className="space-y-2">
                  <p className="text-sm font-semibold">{asking === 'approve' ? `Approve this change for ${table}?` : `Reject this request for ${table}?`}</p>
                  {asking === 'approve' && preview?.id === r.id && preview.blocked ? <Banner full tone="error">{preview.blocked}</Banner> : null}
                  {asking === 'approve' && preview?.id === r.id ? preview.notes.map((n) => <Banner full key={n} tone="info">{n}</Banner>) : null}
                  {manager ? <LineApprovalField mode="pin" pin={pin} onPin={setPin} /> : null}
                  <div className="flex gap-2">
                    <button type="button" data-erp-size="free" className={asking === 'approve' ? GO : NO} disabled={busy || !online || (asking === 'approve' && (preview?.id !== r.id || preview.blocked !== null)) || (manager && pin === '')} onClick={() => void decide(r.id, asking)}>
                      {asking === 'approve' ? 'Yes, approve' : 'Yes, reject'}
                    </button>
                    <button type="button" data-erp-size="free" className={PLAIN} disabled={busy} onClick={close}>
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex gap-2">
                  <button type="button" data-erp-size="free" className={GO} disabled={!online} aria-label={`Approve, ${table}`} onClick={() => void askApprove(r.id)}>
                    Approve
                  </button>
                  <button type="button" data-erp-size="free" className={NO} disabled={!online} aria-label={`Reject, ${table}`} onClick={() => (setProblem(null), setPin(''), setConfirm({ id: r.id, decision: 'reject' }))}>
                    Reject
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
