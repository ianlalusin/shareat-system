/**
 * T-676 R5 - the 3-second poll learns WHY it was signed out: a 401 whose body says another tablet signed in carries the reason and the tablet's name
 * into the state; any other 401 (no body, not JSON, another reason) is a plain sign-out. The outbox is not touched by any of this.
 */
import { describe, expect, it } from 'vitest';
import { initialPosState, pollPosState, reducePosState } from './pos-state';
import { supersededSentence } from '../../sign-in/tablet-copy';

const deps = (res: () => Response) => ({ fetch: (async () => res()) as unknown as typeof fetch, storeId: 's1', visibilityState: () => 'visible' as const });
const body = (b: unknown, status = 401) => () => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });

describe('T-676 R5 pollPosState 401 reasons', () => {
  it('superseded + tablet name: signedOut with the reason and the name (mutant: the body is ignored)', async () => {
    const s = await pollPosState(deps(body({ ok: false, signedOut: true, reason: 'superseded', byTablet: 'Tablet 2' })), initialPosState);
    expect(s).toMatchObject({ signedOut: true, signedOutReason: 'superseded', signedOutBy: 'Tablet 2', online: true });
  });
  it('superseded without a name: reason kept, name null', async () => {
    const s = await pollPosState(deps(body({ reason: 'superseded' })), initialPosState);
    expect(s).toMatchObject({ signedOut: true, signedOutReason: 'superseded', signedOutBy: null });
  });
  it('a plain 401 (no reason, an unknown reason, or a body that is not JSON) is just signed out', async () => {
    for (const make of [body({ ok: false }), body({ reason: 'something else' }), () => new Response('<html>nope</html>', { status: 401 })]) {
      const s = await pollPosState(deps(make), initialPosState);
      expect(s.signedOut).toBe(true);
      expect(s.signedOutReason).toBeUndefined();
    }
  });
  it('the next good answer clears the reason', () => {
    const out = reducePosState({ body: null, failures: 0, online: true, signedOut: true, signedOutReason: 'superseded', signedOutBy: 'Tablet 2' }, { type: 'ok', body: { stateVersion: 1, openStands: null, kitchenQueue: null, refillQueue: null } });
    expect(out.signedOut).toBeUndefined();
    expect(out.signedOutReason).toBeUndefined();
  });
  it('the line is plain words and names the tablet when known', () => {
    expect(supersededSentence('Tablet 2')).toBe('Signed in on Tablet 2 instead.');
    expect(supersededSentence(null)).toBe('Signed in on another tablet instead.');
  });
});
