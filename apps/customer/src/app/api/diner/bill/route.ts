import { handleBill } from '@/server/diner/service-handlers';

// T-733: read-only. The figure is the till's (packages/domain/src/diner/bill.ts); nothing here takes money.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return handleBill(req);
}
