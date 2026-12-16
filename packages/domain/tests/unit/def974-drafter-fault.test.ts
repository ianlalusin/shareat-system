import { beforeEach, describe, expect, it, vi } from 'vitest';

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock('@shareat/core/logger', () => ({ logger: { warn, error: vi.fn(), info: vi.fn() } }));

import { draftReplyForConversation } from '../../src/social/drafter';
import { refuse } from '../../src/shared/refusal';
import type { TxRunner } from '../../src/ai/shared';

/**
 * DEF-974 — the prep transaction used to turn EVERY fault into reason 'paused'. Only the paused-page refusal may.
 */
const failingRun = (err: unknown): TxRunner => (async () => {
  throw err;
}) as unknown as TxRunner;

describe('draftReplyForConversation prep failures', () => {
  beforeEach(() => warn.mockClear());

  it('the paused-page refusal is "paused" and is not logged [kills: a paused page reported as a fault]', async () => {
    const out = await draftReplyForConversation(failingRun(refuse('social drafter: the channel is paused', 'This page is paused, so no draft is written.')), 'org', 'conv');
    expect(out).toEqual({ drafted: false, reason: 'paused' });
    expect(warn).not.toHaveBeenCalled();
  });

  it('a database fault is "failed", is logged without its text, and is never "paused" [kills: every fault reported as paused]', async () => {
    const out = await draftReplyForConversation(failingRun(new Error('connection terminated: secret customer text')), 'org', 'conv-1');
    expect(out).toEqual({ drafted: false, reason: 'failed' });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret customer text');
    expect(warn.mock.calls[0]![0]).toMatchObject({ conversationId: 'conv-1', name: 'Error' });
  });

  it('a different refusal (no such conversation) is "failed", not "paused"', async () => {
    const out = await draftReplyForConversation(failingRun(refuse('social drafter: no such conversation in this organisation', 'That conversation does not exist.')), 'org', 'conv');
    expect(out).toEqual({ drafted: false, reason: 'failed' });
  });
});
