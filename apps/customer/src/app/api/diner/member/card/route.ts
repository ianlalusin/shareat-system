import { handleMemberCard } from '@/server/diner/member-handlers';

// T-734 S3: a thin route; the rules live in packages/domain/src/loyalty.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return handleMemberCard(req);
}
