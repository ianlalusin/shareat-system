import { handleServiceList, handleServiceSend } from '@/server/diner/service-handlers';

// T-733: thin routes; the rules live in packages/domain/src/diner/service.ts. Settings are read per request inside the handler.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  return handleServiceSend(req);
}

export async function GET(req: Request): Promise<Response> {
  return handleServiceList(req);
}
