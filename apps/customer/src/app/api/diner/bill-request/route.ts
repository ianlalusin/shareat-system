import { handleBillRequest } from '@/server/diner/service-handlers';

// T-738 S3: thin route; the rules (one open request per table, cancel until paid) live in packages/domain/src/diner/service.ts. Nothing here takes money.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  return handleBillRequest(req);
}
