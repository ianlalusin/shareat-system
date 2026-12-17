/**
 * T-738 rule 5 - "Scan QR": what a scanned code means. A table QR is a link like `https://order.shareat.net/join?t=<token>`; the token is the `t` value. A bare token (no link) is accepted too.
 * Pure; anything empty or with no token gives null, so the screen can say "That is not a Shareat table code".
 */
export function tokenFromScan(text: string): string | null {
  const raw = text.trim();
  if (raw.length === 0 || raw.length > 500) return null;
  if (/^https?:\/\//i.test(raw)) {
    try {
      const t = new URL(raw).searchParams.get('t');
      return t && t.length > 0 ? t : null;
    } catch {
      return null;
    }
  }
  return /^[\w.-]+$/.test(raw) ? raw : null;
}
