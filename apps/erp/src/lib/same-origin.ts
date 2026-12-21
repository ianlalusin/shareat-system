/**
 * Shared same-origin / Fetch Metadata check for mutating route handlers.
 *
 * - Rejects explicit `Sec-Fetch-Site: cross-site` or `same-site` (allows `same-origin`, `none`, or absent for non-browser/Capacitor clients).
 * - When `ERP_ORIGIN` is configured (full URL, e.g. `https://erp2.shareat.net`), requires exact scheme+host+port match.
 * - Otherwise falls back to matching `Origin`'s host against `x-forwarded-host ?? host` (reverse-proxy contract, tested by t441 and t766).
 */
export function isAllowedFetchSite(headers: Headers): boolean {
  const site = headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (!site) return true;
  return site !== 'cross-site' && site !== 'same-site';
}

export function sameOrigin(headers: Headers): boolean {
  if (!isAllowedFetchSite(headers)) return false;
  const origin = headers.get('origin');
  if (!origin) return false;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  const configured = process.env.ERP_ORIGIN?.trim();
  if (configured) {
    try {
      return parsed.origin.toLowerCase() === new URL(configured).origin.toLowerCase();
    } catch {
      return false;
    }
  }
  const expected = (headers.get('x-forwarded-host') ?? headers.get('host') ?? '').split(',')[0]?.trim().toLowerCase();
  if (!expected) return false;
  return parsed.host.toLowerCase() === expected;
}
