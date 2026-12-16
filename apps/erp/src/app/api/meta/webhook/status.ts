import { AuthenticationError, AuthorizationError } from '@shareat/auth';

/**
 * T-663 S-19: a refusal that reaches the webhook's catch keeps its own status (403 / 401) instead of becoming a 500 that tells Meta to retry for ever.
 * Only an error that is really ours is a 500. (Not in route.ts: a route file may export only handlers.)
 */
export function webhookFailureStatus(err: unknown): 401 | 403 | 500 {
  if (err instanceof AuthorizationError) return 403;
  if (err instanceof AuthenticationError) return 401;
  return 500;
}
