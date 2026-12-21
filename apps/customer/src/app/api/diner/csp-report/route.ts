import { handleCustomerCspReport } from '@/server/csp/report';

// T-772: where the browsers' CSP Report-Only violations land. Public by design (browsers send reports without credentials), no database, POST only.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  return handleCustomerCspReport(req);
}
