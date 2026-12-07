import { tabletEnrolRevoke } from '@shareat/domain';
import { runEnrolStep } from '../_run';

export const dynamic = 'force-dynamic';

/** T-659 S4 - revoke a person face from the tablet (an objector, a leaver, a bad enrolment): wipes the vectors, revokes the consent, audited. A reason is required. */
export async function POST(request: Request): Promise<Response> {
  return runEnrolStep(request, async (id, body) => ({
    ...(await tabletEnrolRevoke(id, {
      employmentId: typeof body.employmentId === 'string' ? body.employmentId : '',
      reason: typeof body.reason === 'string' ? body.reason : '',
    })),
  }));
}
