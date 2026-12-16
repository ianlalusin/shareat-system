import { handleMenu } from '@/server/diner/menu-handlers';

// T-722: a thin route; the rules live in packages/domain/src/diner. Settings are read per request inside the handler.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return handleMenu(req);
}
