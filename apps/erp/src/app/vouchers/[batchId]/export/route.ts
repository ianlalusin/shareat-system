import { AuthorizationError } from '@shareat/auth';
import { loadVoucherBatch } from '@shareat/domain';
import { toBusinessDate } from '@shareat/core/datetime';
import { requireActor } from '../../../../lib/session';
import { csvResponse } from '../../../../lib/csv';
import { withActorPrincipal } from '../../../expenses/lib';
import { batchGives } from '../../words';

export const dynamic = 'force-dynamic';

const NOT_AVAILABLE = { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'private, no-store' };

/** The batch's codes as a spreadsheet (T-729 S3). `loadVoucherBatch` checks `manage_vouchers` itself; the menu is not the gate. Every cell goes through the shared escaper. */
export async function GET(_req: Request, { params }: { params: Promise<{ batchId: string }> }): Promise<Response> {
  const actor = await requireActor();
  const { batchId } = await params;
  try {
    const { batch, codes } = await withActorPrincipal(actor.orgId, actor.personId, (tx) => loadVoucherBatch(tx, actor, batchId));
    const rows = codes.map((c) => [
      c.code,
      c.status === 'used' ? 'Used' : c.status === 'cancelled' ? 'Cancelled' : c.expired ? 'Expired' : 'Active',
      batchGives(batch),
      toBusinessDate(new Date(batch.expiresAt)),
      c.usedStoreName ?? '',
      c.usedAt ? toBusinessDate(new Date(c.usedAt)) : '',
    ]);
    return csvResponse(`vouchers-${batch.id.slice(0, 8)}.csv`, ['Code', 'Status', 'Gives', 'Last day', 'Used at', 'Used on'], rows, { bom: true, noStore: true });
  } catch (err) {
    if (err instanceof AuthorizationError) return new Response('You do not have access to this file.', { status: 403, headers: NOT_AVAILABLE });
    return new Response('That batch is not available.', { status: 404, headers: NOT_AVAILABLE });
  }
}
