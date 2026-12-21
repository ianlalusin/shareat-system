import { createRateLimiter, type RateLimiter } from '@shareat/domain';
import { CSP_REPORTS_PER_MINUTE, handleCspReport } from '@shareat/core/csp-report';

// T-772: one process-wide budget on `globalThis` (Next compiles route handlers into separate module graphs); the key is deleted by the test to start clean.
const LIMITER_KEY = '__shareat_csp_report_limiter__';
function limiter(): RateLimiter {
  const g = globalThis as unknown as Record<string, RateLimiter | undefined>;
  return (g[LIMITER_KEY] ??= createRateLimiter({ max: CSP_REPORTS_PER_MINUTE, windowMs: 60_000 }));
}

export function handleCustomerCspReport(req: Request): Promise<Response> {
  return handleCspReport(req, 'customer', () => limiter().allow('all'));
}
