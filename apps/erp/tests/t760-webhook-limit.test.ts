import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T-760 S-20 - the Meta webhook passes an address limiter BEFORE the body is read and before any database work: the 121st request in a minute from one address is a 429 and the domain
 * is not called; another address is unaffected. The limiter is the real one (the same createRateLimiter the clock-face routes use); the domain is a stand-in.
 */
const receiveWebhook = vi.hoisted(() => vi.fn());
vi.mock('next/server', () => ({ after: () => undefined }));
vi.mock('@shareat/core/logger', () => ({ logger: { warn: () => undefined, error: () => undefined, info: () => undefined } }));
vi.mock('@shareat/domain', async () => ({
  draftReplyForConversation: () => undefined,
  MAX_WEBHOOK_BYTES: 262144,
  receiveWebhook,
  verifyWebhookHandshake: () => ({ ok: false }),
  t760RateLimiters: (await import('../../../packages/domain/src/attendance/face-rate-limit')).t760RateLimiters,
}));
vi.mock('../src/app/expenses/lib', () => ({ withOrgPrincipal: () => undefined }));
import { t760RateLimiters } from '../../../packages/domain/src/attendance/face-rate-limit';
import { POST } from '../src/app/api/meta/webhook/route';

const post = (ip?: string) =>
  POST(new Request('http://x/api/meta/webhook', { method: 'POST', body: '{}', headers: { 'x-hub-signature-256': 'sha256=' + 'a'.repeat(64), ...(ip ? { 'x-real-ip': ip } : {}) } }));

beforeEach(() => {
  receiveWebhook.mockReset();
  receiveWebhook.mockResolvedValue({ status: 200, stored: 0, ignored: 0, stale: 0, drafts: [] });
  t760RateLimiters().metaWebhook.reset();
});

describe('T-760 S-20 the webhook limiter', () => {
  it('the 121st request in a minute from one address is a 429 and never reaches the domain [kills: no limiter / limiter after the database work]', async () => {
    for (let i = 0; i < 120; i++) expect((await post('198.51.100.7')).status).toBe(200);
    expect(receiveWebhook).toHaveBeenCalledTimes(120);
    const over = await post('198.51.100.7');
    expect(over.status).toBe(429);
    expect(over.headers.get('retry-after')).toBe('60');
    expect(receiveWebhook).toHaveBeenCalledTimes(120);
  });
  it('another address has its own allowance [kills: one shared bucket]', async () => {
    for (let i = 0; i < 121; i++) await post('198.51.100.7');
    expect((await post('198.51.100.8')).status).toBe(200);
  });
  it('no x-real-ip: one shared bucket, the 121st request is refused [kills: no limit when the address is missing]', async () => {
    for (let i = 0; i < 120; i++) expect((await post()).status).toBe(200);
    expect(receiveWebhook).toHaveBeenCalledTimes(120);
    expect((await post()).status).toBe(429);
    expect(receiveWebhook).toHaveBeenCalledTimes(120);
  });
  it('x-forwarded-for is never read: it cannot buy a fresh allowance [kills: keying on a header the caller chooses]', async () => {
    for (let i = 0; i < 120; i++) await post('198.51.100.9');
    const r = await POST(new Request('http://x/api/meta/webhook', { method: 'POST', body: '{}', headers: { 'x-real-ip': '198.51.100.9', 'x-forwarded-for': '203.0.113.99' } }));
    expect(r.status).toBe(429);
  });
});
