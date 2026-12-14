import 'server-only';
import { DINER_SECRET_MIN_LENGTH } from '@shareat/domain';
import { isUuid } from '../lobby/secrets';

/**
 * T-721 - the diner table join's per-request configuration. Env is read PER REQUEST, never at import, so a missing setting fails closed with a plain 503 and never falls back
 * to a default key (an unkeyed hash is a lookup table). DINER_JOIN_SECRET keys the QR links, the device hash and the session cookie; DINER_ORG_ID names the organisation.
 */
export interface DinerConfig {
  readonly secret: string;
  readonly orgId: string;
}

export function readDinerConfig(env: Record<string, string | undefined> = process.env): DinerConfig | null {
  const secret = (env.DINER_JOIN_SECRET ?? '').trim();
  const orgId = (env.DINER_ORG_ID ?? '').trim();
  if (secret.length < DINER_SECRET_MIN_LENGTH || !isUuid(orgId)) return null;
  return { secret, orgId };
}
