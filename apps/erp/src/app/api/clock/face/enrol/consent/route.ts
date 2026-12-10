import { tabletEnrolConsent } from '@shareat/domain';
import { runEnrolStep } from '../_run';

export const dynamic = 'force-dynamic';

/** T-659 S4 - enrolment step 2: the staff member read notice version N and types THEIR OWN passcode; the consent records that version. See `face-tablet-enrol.ts`. */
export async function POST(request: Request): Promise<Response> {
  return runEnrolStep(request, async (id, body) => ({
    ...(await tabletEnrolConsent(id, {
      employmentId: typeof body.employmentId === 'string' ? body.employmentId : '',
      staffPasscode: typeof body.staffPasscode === 'string' ? body.staffPasscode : '',
      noticeVersion: typeof body.noticeVersion === 'number' ? body.noticeVersion : -1,
    })),
  }));
}
