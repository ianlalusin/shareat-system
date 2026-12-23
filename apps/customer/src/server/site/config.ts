import 'server-only';
import { isUuid } from '../lobby/secrets';

/**
 * T-778 WO-3 — per-request org configuration for `/api/site/*`.
 * Reuses `LOBBY_ORG_ID` (the org variable apps/customer already uses; no new env var).
 * Read per request so a missing or malformed value fails closed with 503.
 */
export function readSiteOrgId(env: Record<string, string | undefined> = process.env): string | null {
  const orgId = (env.LOBBY_ORG_ID ?? '').trim();
  return isUuid(orgId) ? orgId : null;
}
