'use client';

/**
 * T-766 S1 - "Add tablet": the QR panel of one store on the Tablets page.
 *
 * Idle -> the manager presses Add tablet: the server makes a request and this panel shows its QR with a visible countdown (5 minutes), then HIDES it. When a tablet has scanned it the QR is
 * replaced by "A tablet is waiting", the device note, a 4-digit box (the manager TYPES the digits read off the tablet in their hand), the name (pre-filled "Tablet <no>"), the POS switch (on)
 * and Approve / Decline. The panel learns of the claim by ASKING the server every 3 seconds while it is open (no websockets); the answer is a state word, never the match code.
 *
 * ⛔ The QR string lives only in this component's state (C4): hidden at the countdown's end, dropped on every state change, never written to a URL, storage, the console or the clipboard,
 * and gone on a reload (a reload = make a new one). The device note is tablet-supplied text: rendered as text only.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Banner, Button, Field, FormGrid, Input, SwitchField } from '@/components/ui';
import { approveTabletLinkAction, declineTabletLinkAction, startTabletLinkAction, tabletLinkStatusAction } from './link-actions';
import { TabletQr } from './TabletQr';

/** How often the panel asks the server what happened to its request. */
export const LINK_POLL_MS = 3000;

/** Why the Clock switch is disabled for a manager. */
export const CLOCK_NEEDS_ADMIN = 'Only an administrator can switch the Clock on.';

type Phase =
  | { readonly kind: 'idle' }
  | { readonly kind: 'qr'; readonly requestId: string; readonly qr: string; readonly endsAt: number }
  | { readonly kind: 'waiting'; readonly requestId: string; readonly deviceNote: string; readonly nextTabletNo: number }
  | { readonly kind: 'ended'; readonly message: string; readonly tone: 'success' | 'warning' };

const clock = (s: number): string => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

/** `canClock`: the viewer holds `provision_clock_terminal` at this store (administrators). Without it the Clock switch shows disabled, with the reason. */
export function AddTablet({ storeId, storeName, canClock }: { storeId: string; storeName: string; canClock: boolean }) {
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [left, setLeft] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [digits, setDigits] = useState('');
  const [label, setLabel] = useState('');
  const asking = useRef(false);

  // The QR's own clock: the visible countdown, and the moment it is hidden.
  const endsAt = phase.kind === 'qr' ? phase.endsAt : null;
  useEffect(() => {
    if (endsAt === null) return;
    const tick = () => {
      const s = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
      setLeft(s);
      if (s === 0) setPhase({ kind: 'ended', message: 'The code expired and is hidden. Press Add tablet to make a new one.', tone: 'warning' });
    };
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [endsAt]);

  // The panel asks the server every 3 seconds while a request is open.
  const requestId = phase.kind === 'qr' || phase.kind === 'waiting' ? phase.requestId : null;
  const ask = useCallback(async () => {
    if (requestId === null || asking.current) return;
    asking.current = true;
    try {
      const r = await tabletLinkStatusAction(requestId);
      if (!r.ok) return;
      const v = r.view;
      if (v.state === 'waiting') {
        setPhase((p) => (p.kind === 'waiting' ? p : { kind: 'waiting', requestId, deviceNote: v.deviceNote, nextTabletNo: v.nextTabletNo }));
        setLabel((l) => (l === '' ? `Tablet ${v.nextTabletNo}` : l));
      }
      else if (v.state === 'contested') setPhase({ kind: 'ended', message: 'Another device tried this code. Make a new one.', tone: 'warning' });
      else if (v.state === 'timed_out') setPhase({ kind: 'ended', message: 'The tablet was not approved in time. Make a new code.', tone: 'warning' });
      else if (v.state === 'expired') setPhase({ kind: 'ended', message: 'The code expired. Press Add tablet to make a new one.', tone: 'warning' });
      else if (v.state === 'closed') setPhase({ kind: 'ended', message: 'That request was closed.', tone: 'warning' });
      else if (v.state === 'approved') setPhase({ kind: 'ended', message: 'The tablet is linked.', tone: 'success' });
    } finally {
      asking.current = false;
    }
  }, [requestId]);
  useEffect(() => {
    if (requestId === null) return;
    const t = setInterval(() => void ask(), LINK_POLL_MS);
    return () => clearInterval(t);
  }, [requestId, ask]);

  const start = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const r = await startTabletLinkAction(storeId);
      if (!r.ok) return setProblem(r.message);
      setPhase({ kind: 'qr', requestId: r.requestId, qr: r.qr, endsAt: Date.now() + r.seconds * 1000 });
    } finally {
      setBusy(false);
    }
  };

  const decline = async () => {
    if (phase.kind !== 'qr' && phase.kind !== 'waiting') return;
    const id = phase.requestId;
    setBusy(true);
    try {
      await declineTabletLinkAction(id);
      setPhase({ kind: 'idle' });
    } finally {
      setBusy(false);
    }
  };

  const approve = async (posEnabled: boolean, clockEnabled: boolean, stockroomEnabled: boolean) => {
    if (phase.kind !== 'waiting') return;
    setBusy(true);
    setProblem(null);
    try {
      const r = await approveTabletLinkAction({
        requestId: phase.requestId,
        storeId,
        typedCode: digits,
        label,
        posEnabled,
        clockEnabled: canClock && clockEnabled,
        stockroomEnabled,
      });
      if (r.kind === 'approved') {
        setPhase({ kind: 'ended', message: `${r.label} is linked as tablet ${r.tabletNo}.`, tone: 'success' });
      } else if (r.kind === 'wrong_code') setProblem(`Those digits do not match the tablet. ${r.left} ${r.left === 1 ? 'try' : 'tries'} left.`);
      else if (r.kind === 'cancelled') setPhase({ kind: 'ended', message: 'Too many wrong codes. The request was cancelled. Make a new code.', tone: 'warning' });
      else if (r.kind === 'late') setPhase({ kind: 'ended', message: 'The tablet was not approved in time. Make a new code.', tone: 'warning' });
      else setProblem(r.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-add-tablet-panel className="space-y-2">
      {phase.kind === 'idle' || phase.kind === 'ended' ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" icon={null} onClick={() => void start()} disabled={busy}>
            Add tablet
          </Button>
          {phase.kind === 'ended' ? (
            <p role="status" className={`text-sm font-semibold ${phase.tone === 'success' ? 'text-success-ink' : 'text-warning-ink'}`}>
              {phase.message}
            </p>
          ) : null}
        </div>
      ) : null}

      {phase.kind === 'qr' ? (
        <div data-link-qr className="space-y-2 border border-surface-border p-4">
          <p className="text-sm">
            On the tablet, open the POS app, press Scan code and point the camera here. This code works for <span data-link-countdown className="font-semibold tabular-nums">{clock(left)}</span>.
          </p>
          <TabletQr value={phase.qr} label={`Code for linking a tablet to ${storeName}`} />
          <Button variant="secondary" icon={null} onClick={() => void decline()} disabled={busy}>
            Cancel
          </Button>
        </div>
      ) : null}

      {phase.kind === 'waiting' ? (
        <form
          data-link-waiting
          className="space-y-2 border border-surface-border p-4"
          onSubmit={(e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget);
            void approve(fd.get('posEnabled') === 'on', fd.get('clockEnabled') === 'on', fd.get('stockroomEnabled') === 'on');
          }}
        >
          <p className="text-sm font-semibold">A tablet is waiting</p>
          <p data-device-note className="text-sm">
            {phase.deviceNote === '' ? 'Unknown device' : phase.deviceNote}
          </p>
          <p className="text-sm text-muted">Type the 4 digits shown on that tablet. Check you are holding it.</p>
          <FormGrid>
            <Field label="4 digits on the tablet" size="S">
              <Input name="digits" type="tel" autoComplete="off" value={digits} onChange={(e) => setDigits(e.target.value.replace(/\D/g, '').slice(0, 4))} />
            </Field>
            <Field label="Name for this tablet" size="M">
              <Input name="label" autoComplete="off" value={label} onChange={(e) => setLabel(e.target.value)} />
            </Field>
          </FormGrid>
          <SwitchField name="posEnabled" label="POS" text="POS (cashier sign-in)" defaultOn />
          <SwitchField name="clockEnabled" label="Clock" text="Clock (staff clock in and out)" disabled={!canClock} />
          {canClock ? null : <p data-clock-reason className="text-xs text-muted">{CLOCK_NEEDS_ADMIN}</p>}
          <SwitchField name="stockroomEnabled" label="Stockroom" text="Stockroom (count goods into a room)" />
          {problem ? <Banner full tone="warning">{problem}</Banner> : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" variant="primary" icon={null} disabled={busy}>
              Approve
            </Button>
            <Button type="button" variant="secondary" icon={null} onClick={() => void decline()} disabled={busy}>
              Decline
            </Button>
          </div>
        </form>
      ) : null}

      {problem && phase.kind !== 'waiting' ? <Banner full tone="warning">{problem}</Banner> : null}
    </div>
  );
}
