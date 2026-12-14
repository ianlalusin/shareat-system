import { handleMenuHash } from '@/server/diner/menu-handlers';

// T-722: the 30-second freshness poll. A thin route; the same checks as the menu itself.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return handleMenuHash(req);
}
