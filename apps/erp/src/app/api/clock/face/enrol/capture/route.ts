import { tabletEnrolCapture, type FaceCapture } from '@shareat/domain';
import { runEnrolStep } from '../_run';

export const dynamic = 'force-dynamic';

/** T-659 S4 - enrolment step 3: 3 to 5 captures (embedding + quality each) after consent. They go straight into `enrolFace`: never Firestore, never IndexedDB. */
export async function POST(request: Request): Promise<Response> {
  return runEnrolStep(request, async (id, body) => {
    const raw = Array.isArray(body.captures) ? body.captures : [];
    const captures: FaceCapture[] = raw.map((c) => {
      const o = (c ?? {}) as { embedding?: unknown; quality?: unknown };
      return { embedding: Array.isArray(o.embedding) ? (o.embedding as number[]) : [], quality: typeof o.quality === 'number' ? o.quality : -1 };
    });
    const summary = await tabletEnrolCapture(id, { employmentId: typeof body.employmentId === 'string' ? body.employmentId : '', captures });
    return { enrolmentTemplates: summary.enrolmentTemplates, noticeVersion: summary.noticeVersion };
  });
}
