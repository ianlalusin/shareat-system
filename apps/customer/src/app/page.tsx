'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useRef, useState } from 'react';
import { ScanLine } from 'lucide-react';
import { ScanSheet } from '@/components/scan-sheet';
import { Button, buttonClass, Card, Strip } from '@/components/ui';
import { useCustomerData, useDemoControls, useSession } from '@/data/provider';
import { MOTION, stagger } from '@/lib/motion';

const CODE_LENGTH = 6;
const BOXES = [0, 1, 2, 3, 4, 5] as const;

/**
 * Shareat Customer v2 root page. T-738 rule 5 - Join. Six big boxes, a slashed zero (so 0 and O differ), the sixth character joins by itself, the Join button stays for anyone who wants it, "Scan QR" one tap below.
 * The wrong-try limits are the server's (T-721): whatever it answers ("Too many tries" included) is shown as it is. There is NO client-side try counter and no staff shortcut.
 */
export default function Page() {
  const router = useRouter();
  const data = useCustomerData();
  const demo = useDemoControls();
  const { session, setSession, deviceId, ready } = useSession();
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [shakes, setShakes] = useState(0);
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const enter = useCallback(
    async (r: Awaited<ReturnType<typeof data.joinByPin>>) => {
      setBusy(false);
      if (r.ok) {
        setSession(r.value);
        setPin('');
        router.push('/menu');
      } else {
        setError(r.reason);
        setShakes((n) => n + 1);
      }
    },
    [data, router, setSession],
  );

  async function join(code: string) {
    if (!deviceId || busy) return;
    setBusy(true);
    setError(null);
    await enter(await data.joinByPin(code, deviceId));
  }

  const scanned = useCallback(
    (token: string) => {
      setScanning(false);
      if (!deviceId) return;
      setBusy(true);
      setError(null);
      void data.joinByQr(token, deviceId).then(enter);
    },
    [data, deviceId, enter],
  );

  function onType(raw: string) {
    // After a refusal the boxes stay red with the wrong PIN; the next key starts a fresh one.
    const value = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const next = error && value.length > CODE_LENGTH ? value.slice(CODE_LENGTH) : value.slice(0, CODE_LENGTH);
    setError(null);
    setPin(next);
    if (next.length === CODE_LENGTH) void join(next); // the sixth character joins by itself
  }

  const bad = error !== null;
  return (
    <div className="mx-auto max-w-[420px]">
      <div className="pt-4">
        <p className="font-display text-base font-bold text-primary">SharEat</p>
        <h1 className="mt-1 font-display text-2xl font-bold leading-tight">Join your table</h1>
        <p className="mt-1 text-sm text-muted-foreground">Type the 6-character PIN from the slip at your table.</p>
      </div>

      <form
        className="mt-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (pin.length === CODE_LENGTH) void join(pin);
        }}
      >
        <label htmlFor="table-code" className="sr-only">
          Table PIN, 6 characters
        </label>
        <div key={shakes} className={`relative grid grid-cols-6 gap-2 ${bad ? MOTION.shake : ''}`} role="group" aria-label="Table PIN">
          {BOXES.map((i) => {
            const active = i === pin.length && !busy && !bad;
            return (
              <span
                key={i}
                aria-hidden="true"
                className={`flex h-16 items-center justify-center rounded-2xl border-2 bg-card font-body text-3xl font-bold uppercase tabular-nums slashed-zero ${
                  bad ? 'border-primary bg-primary-tint text-destructive' : active ? 'border-foreground ring-4 ring-gold' : 'border-input'
                }`}
              >
                {pin[i] ?? ''}
              </span>
            );
          })}
          <input
            ref={input}
            id="table-code"
            value={pin}
            onChange={(e) => onType(e.target.value)}
            autoFocus
            autoCapitalize="characters"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            inputMode="text"
            aria-invalid={bad}
            aria-describedby={bad ? 'pin-error' : undefined}
            disabled={busy || !deviceId}
            className="absolute inset-0 h-full w-full cursor-text bg-transparent text-transparent caret-transparent opacity-0"
          />
        </div>
        {error ? (
          <div id="pin-error" className="mt-2">
            <Strip tone="bad">{error}</Strip>
          </div>
        ) : null}
        <Button type="submit" className="mt-4 w-full" disabled={busy || !deviceId || pin.length !== CODE_LENGTH}>
          {busy ? 'Joining...' : 'Join'}
        </Button>
      </form>

      <div className="my-4 flex items-center gap-4 text-sm text-muted-foreground" aria-hidden="true">
        <span className="h-px flex-1 bg-border" />
        or
        <span className="h-px flex-1 bg-border" />
      </div>
      <Button variant="secondary" className="w-full" title="Scan the QR code on your table" onClick={() => setScanning(true)} disabled={busy || !deviceId}>
        <ScanLine className="h-5 w-5" aria-hidden="true" />
        Scan QR
      </Button>
      <p className="mt-4 text-sm text-muted-foreground">No account. No sign-up. You only see this table&apos;s order.</p>

      <Link href="/account" className="mt-2 flex min-h-[44px] items-center text-sm font-semibold underline">
        Member account
      </Link>

      {ready && session ? (
        <Card className="mt-4 text-center" aria-label="Your table">
          <p className="font-semibold">
            You are at {session.tableLabel}, {session.store.name}.
          </p>
          <div className="mt-4 flex justify-center gap-2">
            <Link href="/menu" className={buttonClass()}>
              Menu
            </Link>
            <Button variant="secondary" title="Leave this table" onClick={() => setSession(null)}>
              Leave
            </Button>
          </div>
        </Card>
      ) : null}

      {demo ? (
        <Card className="mt-4 border-dashed">
          <p className="text-sm font-semibold">Demo tables</p>
          <ul className="mt-2 space-y-2 text-sm">
            {demo.tables.map((t, i) => (
              <li key={t.qrToken} className="motion-item flex items-center justify-between gap-2" style={stagger(i)}>
                <span>
                  {t.storeName}, {t.label}
                  <br />
                  <span className="text-muted-foreground">PIN {t.pin}</span>
                </span>
                <Link href={`/join?t=${encodeURIComponent(t.qrToken)}`} className="flex min-h-[44px] items-center px-2 text-sm underline">
                  QR link
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      {scanning ? <ScanSheet onToken={scanned} onClose={() => setScanning(false)} /> : null}
    </div>
  );
}
