import { makeSitePreflight } from '@/server/site/cors';
import { handleSiteQuote } from '@/server/site/handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  return handleSiteQuote(req);
}

export const OPTIONS = makeSitePreflight('POST, OPTIONS');
