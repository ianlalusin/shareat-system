/** T-775 - a details edit can actually be queued on the tablet (the outbox refuses a kind it does not list). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bindPairing, enqueue } from '@/lib/pos-device';
import { sessionDetailsEvent } from '@/app/pos/_orders/payloads';
import { createFakeIdb } from './helpers/fake-idb';
import { id } from './helpers/t527-menu';

describe('the outbox', () => {
  beforeEach(async () => {
    vi.stubGlobal('indexedDB', createFakeIdb());
    await bindPairing('pair-1');
  });
  afterEach(() => vi.unstubAllGlobals());

  it('queues a session.details_set', async () => {
    const stored = await enqueue(sessionDetailsEvent({ personId: id(1), sessionId: id(2), note: 'x', now: new Date() }));
    expect(stored).toMatchObject({ kind: 'session.details_set', seq: 1, pairingId: 'pair-1' });
  });
});
