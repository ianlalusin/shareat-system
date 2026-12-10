import { tabletEnrolStart } from '@shareat/domain';
import { runEnrolStep } from '../_run';

export const dynamic = 'force-dynamic';

/** T-659 S4 - enrolment step 1: the manager own passcode opens the screen; answers the notice (text + version) and who is already enrolled. See `face-tablet-enrol.ts`. */
export async function POST(request: Request): Promise<Response> {
  return runEnrolStep(request, async (id) => ({ ...(await tabletEnrolStart(id)) }));
}
