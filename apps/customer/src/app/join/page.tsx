'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import { buttonClass, Strip } from '@/components/ui';
import { useCustomerData, useSession } from '@/data/provider';

/** The grey blocks the mockup shows while a QR link opens: a heading, a line and a button shape. Never a form. */
function JoiningSkeleton() {
  return (
    <div role="status" aria-label="Joining your table" className="grid gap-4">
      <div className="h-4 w-3/5 rounded-xl bg-muted" />
      <div className="h-12 rounded-full bg-muted" />
    </div>
  );
}

/** QR landing. useSearchParams must sit inside Suspense so the page can be pre-rendered (static export). */
function QrJoin() {
  const params = useSearchParams();
  const token = params.get('t');
  const router = useRouter();
  const data = useCustomerData();
  const { setSession, deviceId } = useSession();
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (!deviceId || started.current) return;
    if (!token) {
      setError('This link has no table code. Scan the QR code on your table again.');
      return;
    }
    started.current = true;
    void data.joinByQr(token, deviceId).then((r) => {
      if (r.ok) {
        setSession(r.value);
        router.replace('/menu');
      } else {
        setError(r.reason);
      }
    });
  }, [data, deviceId, router, setSession, token]);

  if (error) {
    return (
      <div className="grid gap-4">
        <Strip tone="bad">{error}</Strip>
        <Link href="/" className={buttonClass('primary', 'w-full')} title="Type the table PIN instead">
          Type PIN
        </Link>
      </div>
    );
  }
  return <JoiningSkeleton />;
}

export default function Page() {
  return (
    <div className="mx-auto max-w-[420px] pt-4">
      <p className="font-display text-base font-bold text-primary">SharEat</p>
      <h1 className="mb-4 mt-1 font-display text-2xl font-bold leading-tight">Joining your table...</h1>
      <Suspense fallback={<JoiningSkeleton />}>
        <QrJoin />
      </Suspense>
    </div>
  );
}
