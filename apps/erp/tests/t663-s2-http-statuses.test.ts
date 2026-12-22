/**
 * T-663 S-08 (leave export) and S-19 (Meta webhook): a refusal keeps its own HTTP status and every failure is logged once.
 * Mutants killed: the export catch returns 404 for everything; the webhook catch returns 500 for a 403.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthorizationError } from '@shareat/auth';
import { RefusalError } from '@shareat/db';

const errorLog = vi.fn();
vi.mock('@shareat/core/logger', () => ({ logger: { error: (...a: unknown[]) => errorLog(...a), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
const exportLeaveCsv = vi.fn();
const receiveWebhook = vi.fn();
vi.mock('@shareat/domain', () => ({
  exportLeaveCsv: (...a: unknown[]) => exportLeaveCsv(...a),
  receiveWebhook: (...a: unknown[]) => receiveWebhook(...a),
  draftReplyForConversation: vi.fn(),
  verifyWebhookHandshake: vi.fn(),
  MAX_WEBHOOK_BYTES: 262144,
  staffPageSwitchForRoute: () => undefined,
  t760RateLimiters: () => ({ metaWebhook: { allow: () => true } }),
}));
vi.mock('../src/lib/session', () => ({ requireActor: async () => ({ orgId: 'o1', personId: 'p1' }) }));
vi.mock('../src/app/expenses/lib', () => ({ withOrgPrincipal: async (_o: string, fn: (tx: unknown) => unknown) => fn({}) }));
vi.mock('next/server', () => ({ after: (fn: () => unknown) => fn() }));

beforeEach(() => errorLog.mockClear());

const capability = 'manage_attendance' as never;

describe('S-08: leave export statuses', () => {
  const call = async () => (await import('../src/app/attendance/leave/export/route')).GET(new Request('http://x/attendance/leave/export?store=0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b&from=2026-01-01&to=2026-01-31'));

  it('not allowed -> 403, logged', async () => {
    exportLeaveCsv.mockRejectedValueOnce(new AuthorizationError('no', capability));
    const res = await call();
    expect(res.status).toBe(403);
    expect(errorLog).toHaveBeenCalledTimes(1);
  });
  it('a refusal (bad dates) -> 400', async () => {
    exportLeaveCsv.mockRejectedValueOnce(new RefusalError('bad range', 'That range is not valid.'));
    expect((await call()).status).toBe(400);
  });
  it('a crash -> 500 with a sentence that does not leak the error, logged with the real error', async () => {
    const boom = new Error('connection refused select secret');
    exportLeaveCsv.mockRejectedValueOnce(boom);
    const res = await call();
    expect(res.status).toBe(500);
    expect(await res.text()).not.toMatch(/secret|connection/);
    expect(errorLog.mock.calls[0]![0]).toMatchObject({ err: boom, status: 500 });
  });
});

describe('S-19: webhook statuses', () => {
  const post = async () => (await import('../src/app/api/meta/webhook/route')).POST(new Request('http://x/api/meta/webhook', { method: 'POST', body: '{}', headers: { 'x-hub-signature-256': 'sha256=' + 'a'.repeat(64) } }));

  // C1 (audit of #541): receiveWebhook returns statuses and never throws an auth error, so the POST catch maps nothing: any throw is OUR fault, a logged 500.
  it('anything thrown is a logged 500 (no auth-error mapping)', async () => {
    receiveWebhook.mockRejectedValueOnce(new AuthorizationError('no', capability));
    expect((await post()).status).toBe(500);
    expect(errorLog).toHaveBeenCalledTimes(1);
  });
  it('a real crash is still a 500', async () => {
    receiveWebhook.mockRejectedValueOnce(new Error('db down'));
    expect((await post()).status).toBe(500);
  });
  it('a 403 outcome from the domain passes through', async () => {
    receiveWebhook.mockResolvedValueOnce({ status: 403 });
    expect((await post()).status).toBe(403);
  });
});
