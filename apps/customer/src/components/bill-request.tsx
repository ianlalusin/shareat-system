'use client';

import { useRef, useState } from 'react';
import { Button, ErrorLine, Strip } from '@/components/ui';
import { useCustomerData, useSession } from '@/data/provider';
import type { ServiceState } from '@/data/types';
import { newId } from '@/lib/ids';
import { useLive } from '@/lib/use-live';

/**
 * T-738 S3 - "Request bill" on the diner's phone. The phone shows only the request and its state: "Request bill", then "Bill requested" with Cancel, then "Paid".
 * What staff do about it is never shown here (rule 10). The request carries its own id, kept until the server answers, so a retry never makes a second one.
 * No payment from the phone. The wording is the approved look's: the BILL_REQUESTED line, then Cancel.
 */
export const BILL_REQUESTED = "Bill requested. Pay at the cashier when you're ready.";

export function BillRequest() {
  const data = useCustomerData();
  const { session } = useSession();
  const live = useLive<ServiceState>((d, id) => d.getServiceState(id));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef<string | null>(null);
  const sessionId = session?.sessionId ?? null;
  const asked = live.value?.billRequest ?? null;

  async function request() {
    if (!sessionId) return;
    setBusy(true);
    setError(null);
    requestId.current ??= newId('bill');
    const r = await data.requestBill(sessionId, requestId.current);
    setBusy(false);
    if (!r.ok) return setError(r.reason);
    requestId.current = null;
    live.refresh();
  }

  async function cancel() {
    if (!sessionId || !asked) return;
    setBusy(true);
    setError(null);
    const r = await data.cancelBillRequest(sessionId, asked.id);
    setBusy(false);
    if (!r.ok) return setError(r.reason);
    live.refresh();
  }

  return (
    <div className="mt-4">
      {asked?.status === 'paid' ? (
        <p role="status" className="motion-item text-base font-semibold">
          Paid
        </p>
      ) : asked ? (
        <div className="space-y-2">
          <Strip tone="ok" className="motion-item">
            {BILL_REQUESTED}
          </Strip>
          <Button variant="secondary" className="w-full" onClick={() => void cancel()} disabled={busy}>
            Cancel
          </Button>
        </div>
      ) : (
        <Button className="w-full" onClick={() => void request()} disabled={busy || !sessionId}>
          Request bill
        </Button>
      )}
      {error ? (
        <div className="mt-2">
          <ErrorLine>{error}</ErrorLine>
        </div>
      ) : null}
    </div>
  );
}
