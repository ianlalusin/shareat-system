'use client';

import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { useCustomerData, useSession } from '@/data/provider';
import type { PromoBanner } from '@/data/types';

const SEEN_KEY = 'shareat-banner-seen:';

/** True once this table session has been shown its banner (sessionStorage: it dies with the tab, so the next table starts fresh). */
function alreadySeen(sessionId: string): boolean {
  try {
    return window.sessionStorage.getItem(SEEN_KEY + sessionId) === '1';
  } catch {
    return false;
  }
}
function markSeen(sessionId: string): void {
  try {
    window.sessionStorage.setItem(SEEN_KEY + sessionId, '1');
  } catch {
    // private mode: the banner may show again on a reload, which is harmless
  }
}

/**
 * T-727 rule 5 (v1 FlashAdBadge): the first active promo banner of the store, shown ONCE per table session as a dismissible overlay. No banner, or a failed read, shows nothing.
 * Motion (customer-facing rule): a 200 ms fade and a small scale-up on transform and opacity only; with prefers-reduced-motion the overlay simply appears.
 */
export function PromoBannerOverlay() {
  const data = useCustomerData();
  const { session } = useSession();
  const sessionId = session?.sessionId ?? null;
  const [banner, setBanner] = useState<PromoBanner | null>(null);
  const [entered, setEntered] = useState(false);

  useEffect(() => {
    if (!sessionId || alreadySeen(sessionId)) return;
    let alive = true;
    void data.getBanners(sessionId).then((r) => {
      if (!alive || !r.ok || r.value.length === 0) return;
      markSeen(sessionId);
      setBanner(r.value[0] ?? null);
    });
    return () => {
      alive = false;
    };
  }, [data, sessionId]);

  useEffect(() => {
    if (!banner) return;
    const id = window.requestAnimationFrame(() => setEntered(true));
    return () => window.cancelAnimationFrame(id);
  }, [banner]);

  if (!banner) return null;
  const close = () => setBanner(null);
  const picture = (
    // eslint-disable-next-line @next/next/no-img-element -- a short-lived signed link from the server; next/image cannot optimise it
    <img src={banner.imageUrl} alt="Promotion" className="max-h-[70vh] w-full rounded-xl object-contain" />
  );
  return (
    <div role="dialog" aria-modal="true" aria-label="Promotion" className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className={`relative w-full max-w-sm transition duration-200 ease-out motion-reduce:transition-none ${entered ? 'scale-100 opacity-100' : 'scale-95 opacity-0'}`}>
        <button type="button" aria-label="Close" onClick={close} className="absolute -top-3 -right-3 z-10 flex h-11 w-11 items-center justify-center rounded-full bg-card text-foreground shadow">
          <X className="h-5 w-5" />
        </button>
        {banner.clickBehavior === 'link' && banner.linkUrl ? (
          <a href={banner.linkUrl} target="_blank" rel="noopener noreferrer" onClick={close} className="block">
            {picture}
          </a>
        ) : (
          <button type="button" onClick={close} className="block w-full">
            {picture}
          </button>
        )}
      </div>
    </div>
  );
}
