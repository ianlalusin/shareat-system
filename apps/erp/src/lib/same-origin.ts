/**
 * Shared same-origin / Fetch Metadata check for mutating route handlers.
 *
 * - Rejects explicit `Sec-Fetch-Site: cross-site` or `same-site` (allows `same-origin`, `none`, or absent for non-browser/Capacitor clients).
 * - Origin must be present and its host must equal `x-forwarded-host ?? host` (reverse-proxy contract, tested by t441 and t766).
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
  const expected = (headers.get('x-forwarded-host') ?? headers.get('host') ?? '').split(',')[0]?.trim().toLowerCase();
  if (!expected) return false;
  try {
    return new URL(origin).host.toLowerCase() === expected;
  } catch {
    return false;
  }
}
