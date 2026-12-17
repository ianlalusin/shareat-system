import { AuthorizationError } from '@shareat/auth';
import { RefusalError } from '@shareat/db';

/** T-663 S-08: the HTTP status an export failure deserves: a refusal is the caller's (403 / 400), anything else is ours (500). (Not in route.ts: a route file may export only handlers.) */
export function exportFailureStatus(err: unknown): 403 | 400 | 500 {
  if (err instanceof AuthorizationError) return 403;
  if (err instanceof RefusalError) return 400;
  return 500;
}
