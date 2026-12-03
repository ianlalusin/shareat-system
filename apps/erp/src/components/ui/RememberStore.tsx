'use client';

/** Remembers the store last looked at (a cookie the page reads when no store is in the URL). Presentation only: the page still checks the store is in scope. */
import { useEffect } from 'react';

export function RememberStore({ storeId, cookie, path }: { storeId: string; cookie: string; path: string }) {
  useEffect(() => {
    document.cookie = `${cookie}=${storeId}; path=${path}; max-age=31536000; samesite=lax`;
  }, [storeId, cookie, path]);
  return null;
}
