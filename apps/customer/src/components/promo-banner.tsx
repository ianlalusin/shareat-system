'use client';

import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { IconButton } from '@/components/ui';
import { useCustomerData, useSession } from '@/data/provider';
import type { PromoBanner } from '@/data/types';

const CLOSED_KEY = 'shareat-banner-closed:';

/** True once this table session has closed its banner (sessionStorage: it dies with the tab, so the next table starts fresh). */
function alreadyClosed(sessionId: string): boolean {
  try {
    return window.sessionStorage.getItem(CLOSED_KEY + sessionId) === '1';
  } catch {
    return false;
  }
}
function markClosed(sessionId: string): void {
  try {
    window.sessionStorage.setItem(CLOSED_KEY + sessionId, '1');
  } catch {
    // private mode: the banner may come back on a reload, which is harmless
  }
}

/**
 * T-727 rule 5 + T-738 rule 6 - the store's first active promo banner, as a gold card at the top of the menu. The X closes it for the rest of the table session (session only; the next visit
 * shows it again). No banner, or a failed read, shows nothing. The picture is the store's own (a short-lived signed link); a banner set to open a link opens it in a new tab.
 * Motion: the shared 160 ms rise-in; with prefers-reduced-motion it simply appears.
 */
export function PromoBannerCard() {
  const data = useCustomerData();
  const { session } = useSession();
  const sessionId = session?.sessionId ?? null;
  const [banner, setBanner] = useState<PromoBanner | null>(null);

  useEffect(() => {
    if (!sessionId || alreadyClosed(sessionId)) return;
    let alive = true;
    void data.getBanners(sessionId).then((r) => {
      if (alive && r.ok && r.value.length > 0) setBanner(r.value[0] ?? null);
    });
    return () => {
      alive = false;
    };
  }, [data, sessionId]);

  if (!banner || !sessionId) return null;
  const close = () => {
    markClosed(sessionId);
    setBanner(null);
  };
  const picture = (
    // eslint-disable-next-line @next/next/no-img-element -- a short-lived signed link from the server; next/image cannot optimise it
    <img src={banner.imageUrl} alt="Promotion" decoding="async" className="h-24 w-full rounded-xl object-cover" />
  );
  return (
    <div className="motion-item mt-2 flex items-center gap-2 rounded-2xl bg-gold p-2 pl-4 text-foreground" role="region" aria-label="Promotion">
      <div className="min-w-0 flex-1">
        {banner.clickBehavior === 'link' && banner.linkUrl ? (
          <a href={banner.linkUrl} target="_blank" rel="noopener noreferrer" className="block">
            {picture}
          </a>
        ) : (
          picture
        )}
      </div>
      <IconButton aria-label="Close banner" title="Close banner" onClick={close}>
        <X className="h-5 w-5" aria-hidden="true" />
      </IconButton>
    </div>
  );
}
