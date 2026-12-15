import { handleRequestList, handleRequestSend } from '@/server/diner/order-handlers';

// T-723: thin routes; the rules live in packages/domain/src/diner/orders.ts. Settings are read per request inside the handler.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  return handleRequestSend(req);
}

export async function GET(req: Request): Promise<Response> {
  return handleRequestList(req);
}
