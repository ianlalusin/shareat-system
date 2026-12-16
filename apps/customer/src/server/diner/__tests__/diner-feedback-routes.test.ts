import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T-731 - the diner feedback routes as thin glue (the domain is stubbed: the rules themselves are tested on PostgreSQL in packages/domain/tests/integration/t731-diner-feedback.test.ts).
 * Pinned here: the table and the phone come from the SIGNED pass and never from the body; no pass is one plain "ended" sentence; a refusal keeps its own sentence and status.
 * MUTANT INDEX: sessionId / participantId read from the body; no pass accepted; a refusal sentence replaced; the status map missing a feedback code.
 */
vi.mock('server-only', () => ({}));
vi.mock('@shareat/db', async () => ({ ...(await vi.importActual<object>('@shareat/db')), withDinerPrincipal: async (_org: string, fn: (tx: unknown) => unknown) => fn({}) }));
const submit = vi.fn();
const state = vi.fn();
vi.mock('@shareat/domain', async () => {
  const real = await vi.importActual<typeof import('../../../../../../packages/domain/src/diner')>('../../../../../../packages/domain/src/diner');
  return { ...real, submitDinerFeedback: (...a: unknown[]) => submit(...a), getDinerFeedbackState: (...a: unknown[]) => state(...a) };
});

import { dinerRefusal } from '@shareat/domain';
import { handleFeedbackState, handleFeedbackSubmit } from '@/server/diner/handlers';
import { sessionSetCookie } from '@/server/diner/cookies';

const SECRET = 'diner-test-secret-0123456789-abcdefghijkl';
const ORG = '11111111-1111-4111-8111-111111111111';
const SESSION = '33333333-3333-4333-8333-333333333333';

function passCookie(): string {
  const now = Math.floor(Date.now() / 1000);
  return sessionSetCookie({ sessionId: SESSION, participantId: 'p1', version: 1, exp: now + 600 }, SECRET, now).split(';')[0]!;
}
const post = (body: unknown, cookie?: string) =>
  new Request('http://x.test/api/diner/feedback', { method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
const get = (cookie?: string) => new Request('http://x.test/api/diner/feedback', { method: 'GET', headers: cookie ? { cookie } : {} });

beforeEach(() => {
  process.env.DINER_JOIN_SECRET = SECRET;
  process.env.DINER_ORG_ID = ORG;
  submit.mockReset();
  state.mockReset();
});

describe('T-731 /api/diner/feedback', () => {
  it('the table and the phone come from the signed pass, never from the body [kills: ids read from the body]', async () => {
    submit.mockResolvedValue({ managerAlerted: false, googleReviewUrl: null });
    const res = await handleFeedbackSubmit(post({ rating: 5, suggestion: 'Nice', name: 'Ana', sessionId: 'evil', participantId: 'evil', orgId: 'evil' }, passCookie()));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, outcome: { managerAlerted: false, googleReviewUrl: null } });
    expect(submit).toHaveBeenCalledWith({ orgId: ORG, sessionId: SESSION, participantId: 'p1' }, { rating: 5, suggestion: 'Nice', name: 'Ana' });
  });

  it('no pass is the one ended sentence and nothing is written [kills: anonymous feedback]', async () => {
    const res = await handleFeedbackSubmit(post({ rating: 5 }));
    expect(res.status).toBe(410);
    expect(((await res.json()) as { error: string }).error).toBe("This table's code has ended. Ask your server for a new slip.");
    expect(submit).not.toHaveBeenCalled();
    expect((await handleFeedbackState(get())).status).toBe(410);
  });

  it('a refusal keeps its own plain sentence and status [kills: sentence replaced / missing status]', async () => {
    for (const [code, status, sentence] of [
      ['DINER_FEEDBACK_SENT', 409, 'You already sent feedback for this visit. Thank you!'],
      ['DINER_FEEDBACK_CLOSED', 410, 'This visit has ended.'],
      ['DINER_FEEDBACK_BAD', 400, 'Please choose 1 to 5 stars.'],
    ] as const) {
      submit.mockRejectedValueOnce(dinerRefusal(code, 'detail that must not reach the diner'));
      const res = await handleFeedbackSubmit(post({ rating: 5 }, passCookie()));
      expect(res.status).toBe(status);
      expect(((await res.json()) as { error: string }).error).toBe(sentence);
    }
  });

  it('GET answers the state of this phone only [kills: state of another participant]', async () => {
    state.mockResolvedValue({ sent: true, rating: 4, outcome: { managerAlerted: false, googleReviewUrl: 'https://g.page/r/x' } });
    const res = await handleFeedbackState(get(passCookie()));
    expect(await res.json()).toEqual({ ok: true, state: { sent: true, rating: 4, outcome: { managerAlerted: false, googleReviewUrl: 'https://g.page/r/x' } } });
    expect(state).toHaveBeenCalledWith({ orgId: ORG, sessionId: SESSION, participantId: 'p1' });
  });

  it('an unexpected failure is one generic sentence, no detail [kills: leaking internals]', async () => {
    submit.mockRejectedValueOnce(new Error('relation "diner_feedback" does not exist'));
    const res = await handleFeedbackSubmit(post({ rating: 5 }, passCookie()));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain('diner_feedback');
  });
});
