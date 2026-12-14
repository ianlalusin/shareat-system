'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button, Card, ErrorLine } from '@/components/ui';
import { useCustomerData, useDemoControls, useSession } from '@/data/provider';

const CODE_LENGTH = 6;

export default function Page() {
  const router = useRouter();
  const data = useCustomerData();
  const demo = useDemoControls();
  const { session, setSession, deviceId, ready } = useSession();
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function join(code: string) {
    if (!deviceId || busy) return;
    setBusy(true);
    setError(null);
    const r = await data.joinByPin(code, deviceId);
    setBusy(false);
    if (r.ok) {
      setSession(r.value);
      setPin('');
      router.push('/menu');
    } else {
      setError(r.reason);
      setPin('');
    }
  }

  return (
    <div className="space-y-4">
      <div className="pt-2 text-center">
        <h1 className="text-2xl font-extrabold">Shareat Customer v2</h1>
        <p className="mt-1 text-sm text-muted-foreground">Join your table to order from your phone.</p>
      </div>

      {ready && session ? (
        <Card className="text-center">
          <p className="font-semibold">
            You are at {session.tableLabel}, {session.store.name}.
          </p>
          <div className="mt-3 flex justify-center gap-2">
            <Link href="/menu">
              <span className="inline-flex min-h-[44px] items-center rounded-md bg-primary px-4 text-sm font-semibold text-primary-foreground">
                Go to menu
              </span>
            </Link>
            <Button variant="secondary" onClick={() => setSession(null)}>
              Leave table
            </Button>
          </div>
        </Card>
      ) : null}

      <Card>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (pin.length === CODE_LENGTH) void join(pin);
          }}
        >
          <label htmlFor="table-code" className="block text-center text-sm font-semibold">
            Type the 6-character table code from your slip
          </label>
          <input
            id="table-code"
            value={pin}
            onChange={(e) => {
              setPin(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, CODE_LENGTH));
              setError(null);
            }}
            autoCapitalize="characters"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            inputMode="text"
            maxLength={CODE_LENGTH}
            disabled={busy || !deviceId}
            className="my-4 block min-h-[44px] w-full rounded-md border border-border px-4 text-center text-2xl font-bold tracking-widest"
          />
          {error ? <ErrorLine>{error}</ErrorLine> : null}
          <Button type="submit" className="mt-4 min-h-[44px] w-full" disabled={busy || !deviceId || pin.length !== CODE_LENGTH}>
            {busy ? 'Joining...' : 'Join table'}
          </Button>
        </form>
      </Card>

      <Card>
        <p className="text-sm font-semibold">Or scan the table QR code</p>
        <p className="mt-1 text-sm text-muted-foreground">
          Use your phone camera on the QR code on your table. It opens this app and seats you automatically.
        </p>
      </Card>

      {demo ? (
        <Card className="border-dashed">
          <p className="text-sm font-semibold">Demo tables</p>
          <ul className="mt-2 space-y-2 text-sm">
            {demo.tables.map((t) => (
              <li key={t.qrToken} className="flex items-center justify-between gap-2">
                <span>
                  {t.storeName}, {t.label}
                  <br />
                  <span className="text-muted-foreground">PIN {t.pin}</span>
                </span>
                <Link href={`/join?t=${encodeURIComponent(t.qrToken)}`} className="min-h-[44px] content-center text-xs underline">
                  Try QR link
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}
