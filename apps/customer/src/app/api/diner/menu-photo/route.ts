import { handleMenuPhoto } from '@/server/diner/menu-handlers';

// T-722: a menu photo for a joined table: checked, then redirected to a link signed for two minutes. A thin route; the rules live in packages/domain/src/diner/menu-photo.ts.
// The item is a query value (?item=), not a path segment: this app has no dynamic segments (skeleton guard).
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return handleMenuPhoto(req);
}
