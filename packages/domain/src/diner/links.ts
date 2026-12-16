/**
 * T-731 - the one judge of "a link a diner or a banner may open": https only, no spaces, a real host, at most `DINER_LINK_MAX` characters. Banners (T-727) and the store's Google review
 * link (T-731) both use it; the migrations' CHECKs say the same (`^https://[^[:space:]]+$`, 500).
 */
export const DINER_LINK_MAX = 500;

/** The trimmed link when it is acceptable, else null. */
export function parseHttpsLink(raw: unknown): string | null {
  const t = typeof raw === 'string' ? raw.trim() : '';
  if (t === '' || t.length > DINER_LINK_MAX || !/^https:\/\/[^\s]+$/.test(t)) return null;
  try {
    return new URL(t).hostname !== '' ? t : null;
  } catch {
    return null;
  }
}
