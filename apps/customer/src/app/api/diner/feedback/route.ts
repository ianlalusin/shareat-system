import { handleFeedbackState, handleFeedbackSubmit } from '@/server/diner/handlers';

// T-731: thin routes; the rules live in packages/domain/src/diner/feedback.ts. Settings are read per request inside the handler.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return handleFeedbackState(req);
}

export async function POST(req: Request): Promise<Response> {
  return handleFeedbackSubmit(req);
}
