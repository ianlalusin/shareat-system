'use client';

/** T-672 S1 - remembers the store last looked at (a cookie, read by the page when no ?store= is given). Presentation only: the page still checks the store is in scope. */
import { useEffect } from 'react';

export const LAST_STORE_COOKIE = 'menu_store';

export function RememberStore({ storeId }: { storeId: string }) {
  useEffect(() => {
    document.cookie = `${LAST_STORE_COOKIE}=${storeId}; path=/menu; max-age=31536000; samesite=lax`;
  }, [storeId]);
  return null;
}
