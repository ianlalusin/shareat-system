import { AuthorizationError } from '@shareat/auth';
import { RefusalError } from '@shareat/db';
import { requireActor } from '@/lib/session';
import { csvResponse } from '@/lib/csv';
import { viewingStoreId } from '@/lib/viewing-store';
import { filterOf, heldCustomerAppStores, loadReport } from '../lib';

export const dynamic = 'force-dynamic';

const HEADERS = ['Date', 'Manila day', 'Store', 'Table', 'Stars', 'Comment', 'Name'];
const PLAIN = { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'private, no-store' };

/** T-731 ruling 5: the diner feedback report as a spreadsheet, the same rows as the screen for the same query. Every cell goes through the shared escaper in `toCsv` (formula-neutralised). */
export async function GET(request: Request): Promise<Response> {
  const actor = await requireActor();
  const url = new URL(request.url);
  const q = { store: url.searchParams.get('store') ?? undefined, from: url.searchParams.get('from') ?? undefined, to: url.searchParams.get('to') ?? undefined, stars: url.searchParams.getAll('stars') };
  try {
    const stores = await heldCustomerAppStores(actor);
    const f = filterOf(q, stores, await viewingStoreId(undefined, stores));
    const report = await loadReport(actor, f);
    const rows = report.rows.map((r) => [r.createdAt.toISOString(), r.day, r.storeName, r.tableLabel, r.rating, r.suggestion ?? '', r.name ?? '']);
    return csvResponse(`diner-feedback-${f.from}-to-${f.to}.csv`, HEADERS, rows, { bom: true, noStore: true });
  } catch (err) {
    if (err instanceof AuthorizationError) return new Response('You do not have access to this file.', { status: 403, headers: PLAIN });
    if (err instanceof RefusalError) return new Response(err.userMessage, { status: 400, headers: PLAIN });
    throw err;
  }
}
