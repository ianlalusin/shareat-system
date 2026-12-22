import { logger } from '@shareat/core/logger';
import { UUID_SHAPE } from '@shareat/db';
import { exportLeaveCsv } from '@shareat/domain';
import { requireActor } from '../../../../lib/session';
import { canActOnStaffRoute } from '../../../../lib/staff-page-visibility';
import { withOrgPrincipal } from '../../../expenses/lib';
import { exportFailureStatus } from './status';

export const dynamic = 'force-dynamic';

/**
 * The leave register's CSV, one row per leave date. T-436. Same read the screen runs, same authorization (the domain's
 * `manage_attendance` at the store). The kind only: no note, no certificate, no file id.
 */
export async function GET(request: Request): Promise<Response> {
  const actor = await requireActor();
  if (!(await canActOnStaffRoute(actor, '/attendance/leave/export'))) {
    return new Response('This page is currently turned off for non-admin staff.', {
      status: 403,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'private, no-store' },
    });
  }
  const url = new URL(request.url);
  const storeId = url.searchParams.get('store') ?? '';
  const from = url.searchParams.get('from') ?? '';
  const to = url.searchParams.get('to') ?? '';
  // T-663: a store that is not a uuid is the caller's mistake (400), not a database error from casting it (500).
  if (!UUID_SHAPE.test(storeId)) {
    return new Response('That store or date range is not valid.', { status: 400, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'private, no-store' } });
  }
  try {
    const csv = await withOrgPrincipal(actor.orgId, (tx) => exportLeaveCsv(tx, actor, { storeId, from, to }));
    return new Response(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="leave-${from}-to-${to}.csv"`,
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (err) {
    // T-663 S-08: say what really happened. Not allowed = 403, a bad store / dates = 400, anything else = 500; the reason is logged, never sent.
    const status = exportFailureStatus(err);
    logger.error({ err, status, storeId }, 'leave export failed');
    const sentence =
      status === 403 ? 'You are not allowed to export this leave register.'
      : status === 400 ? 'That store or date range is not valid.'
      : 'The leave register could not be exported. Try again; if it keeps happening, tell a manager.';
    return new Response(sentence, {
      status,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'private, no-store' },
    });
  }
}
