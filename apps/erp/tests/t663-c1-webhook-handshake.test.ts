import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ next: (async () => ({ ok: false })) as () => Promise<unknown> }));
vi.mock('next/server', () => ({ after: () => undefined }));
vi.mock('@shareat/core/logger', () => ({ logger: { warn: () => undefined, error: () => undefined } }));
vi.mock('@shareat/domain', () => ({
  draftReplyForConversation: () => undefined,
  MAX_WEBHOOK_BYTES: 1,
  receiveWebhook: () => undefined,
  verifyWebhookHandshake: () => state.next(),
}));
vi.mock('../src/app/expenses/lib', () => ({ withOrgPrincipal: () => undefined }));
import { GET } from '../src/app/api/meta/webhook/route';

const req = () => new Request('http://x/api/meta/webhook?hub.mode=subscribe&hub.verify_token=t&hub.challenge=c');

/** T-663 C1 (S-19) - the handshake: a wrong token is 403, our own thrown fault is 500. MUTANT: the old catch returning 403. */
describe('webhook GET handshake', () => {
  it('wrong verify token -> 403', async () => {
    state.next = async () => ({ ok: false });
    expect((await GET(req())).status).toBe(403);
  });
  it('a thrown fault (database down) -> 500, not 403', async () => {
    state.next = async () => {
      throw new Error('connection refused');
    };
    expect((await GET(req())).status).toBe(500);
  });
  it('right token -> 200 with the challenge', async () => {
    state.next = async () => ({ ok: true, challenge: 'c' });
    const r = await GET(req());
    expect(r.status).toBe(200);
    expect(await r.text()).toBe('c');
  });
});
