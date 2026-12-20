'use client';

/**
 * The sign-in on a PAIRED POS tablet. T-464, docs/tasks/464-pos-tablet-sign-in.md s4.
 *
 * Employee ID (the NUMBER of the badge code, 1-3 digits) + PIN. Nothing else is asked: the store comes from the pairing the server
 * reads off the httpOnly cookie, so no org, store or label is ever sent by - or exposed to - this form (T-304 invariant 9).
 *
 * ⛔ T-304 invariant 7: the email form stays reachable. It sits behind a small "Manager sign-in" link, which is the way in for a
 * manager, an admin from head office (no code at this store), and anyone whose code is not `SE-` plus digits.
 *
 * The server refuses a malformed ID again; the digit filter here is a convenience, never the control.
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { signInWithTabletPinAction } from './actions';
import { EmailSignInForm } from './EmailSignInForm';
import { Button, Input } from '@/components/ui';
import { POS_PENDING_VERIFIER_KEY, savePendingVerifier } from '../pos/_shell/pending-verifier';
import { useWaitSeconds, waitFromNow, waitLabel } from '../../lib/pin-wait';

export function TabletSignInForm({ next, label, waitSeconds = 0 }: { next: string; label: string; waitSeconds?: number }) {
  // T-761 (C3): after a wrong try the form is disabled for the server's short wait and says how long is left.
  const [waitUntil] = useState<number | null>(() => (waitSeconds > 0 ? waitFromNow(waitSeconds) : null));
  const waiting = useWaitSeconds(waitUntil);
  const [staffCode, setStaffCode] = useState('');
  const [pin, setPin] = useState('');
  const [manager, setManager] = useState(false);
  // T-526 R4: 'idle' -> 'deriving' (the offline PIN verifier is being made) -> 'go' (the one re-submit that reaches the server action).
  const phase = useRef<'idle' | 'deriving' | 'go'>('idle');

  // T-526 R4: a verifier left by an earlier attempt (a mistyped PIN) must never survive into a different sign-in: cleared when the page opens
  // and again when the manager's email form is chosen (the form instance survives the error redirect, so mount alone is not enough).
  const clearPending = () => {
    try {
      window.sessionStorage.removeItem(POS_PENDING_VERIFIER_KEY);
      document.cookie = 'shareat_pos_promote=; path=/pos; max-age=0';
    } catch {
      // storage blocked: nothing was ever parked
    }
  };
  useEffect(clearPending, []);

  /**
   * T-526 R4 - before the Server Action runs, derive the offline PIN verifier in this browser and park it in sessionStorage as PENDING
   * (`/pos` promotes it after a successful sign-in and always deletes it). The PIN is read from this form only, never stored or sent anywhere
   * new, and a failure here never blocks sign-in: the person just has no offline sign-in until their next online one.
   */
  async function makeVerifierThenSubmit(e: FormEvent<HTMLFormElement>) {
    if (phase.current === 'go') {
      phase.current = 'idle';
      return;
    }
    e.preventDefault();
    if (phase.current === 'deriving') return;
    phase.current = 'deriving';
    const form = e.currentTarget;
    try {
      await savePendingVerifier(window.sessionStorage, { employeeId: staffCode.padStart(3, '0'), pin, nowMs: Date.now() });
    } catch {
      // no verifier is made; sign-in goes ahead
    }
    phase.current = 'go';
    form.requestSubmit();
  }

  return (
    <div className="space-y-4">
      <form action={signInWithTabletPinAction} onSubmit={makeVerifierThenSubmit} className="space-y-4 text-sm">
        <p className="text-sm font-medium">{label}</p>
        <input type="hidden" name="next" value={next} />
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-neutral-500 dark:text-neutral-400">Employee ID</span>
          <Input
            name="staffCode"
            inputMode="numeric"
            autoComplete="off"
            required
            maxLength={3}
            disabled={waiting > 0}
            pattern="[0-9]{1,3}"
            placeholder="007"
            value={staffCode}
            onChange={(e) => setStaffCode(e.target.value.replace(/\D/g, '').slice(0, 3))}
            className="text-center text-2xl tracking-[0.3em] tabular-nums"
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-neutral-500 dark:text-neutral-400">PIN</span>
          <Input
            name="pin"
            type="password"
            inputMode="numeric"
            autoComplete="off"
            required
            maxLength={6}
            disabled={waiting > 0}
            placeholder="••••••"
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
            // Touch-first: a cashier enters this on a tablet, so the target is large and the keypad is numeric.
            className="text-center text-2xl tracking-[0.5em] tabular-nums"
          />
        </label>
        {waiting > 0 && (
          <p role="status" className="text-center text-base font-semibold tabular-nums">
            {waitLabel(waiting)}
          </p>
        )}
        <Button type="submit" variant="primary" disabled={waiting > 0} className="w-full justify-center">
          Sign in
        </Button>
      </form>

      {manager ? (
        <EmailSignInForm next={next} />
      ) : (
        <p className="text-center text-xs">
          <Button type="button" variant="ghost" onClick={() => {
              clearPending();
              setManager(true);
            }}>
            Manager sign-in
          </Button>
        </p>
      )}
    </div>
  );
}
