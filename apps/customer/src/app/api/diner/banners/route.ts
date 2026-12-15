import { handleBanners } from '@/server/diner/handlers';

// T-727: a thin route; the rules live in packages/domain/src/diner. Settings are read per request inside the handler.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return handleBanners(req);
}
