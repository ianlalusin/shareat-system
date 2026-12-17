import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

/** T-663 S-03 - v1 says WHY it failed: refused key (401/403), not found (404), unreadable reply, unreachable. */
vi.mock('@shareat/core/env', () => ({ env: () => ({ POS_API_URL: 'https://pos.example.test', POS_API_KEY: 'secret-key' }) }));

beforeAll(async () => {
  await import('../../src/pos/v1-feed');
}, 60_000);
afterEach(() => vi.unstubAllGlobals());

async function failure(respond: () => Response | Promise<Response>) {
  vi.stubGlobal('fetch', vi.fn(async () => respond()));
  const { fetchPosV1Day, PosUnreachableError } = await import('../../src/pos/v1-feed');
  const err = await fetchPosV1Day({ posStoreId: 's1', businessDate: '2026-12-01', kind: 'sales' }).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(PosUnreachableError);
  return err as InstanceType<typeof PosUnreachableError>;
}

describe('S-03 v1 failure kinds', () => {
  it.each([401, 403])('%i = the v1 link key was refused', async (status) => {
    const err = await failure(() => new Response('{"error":"bad key"}', { status }));
    expect(err.kind).toBe('refused');
    expect(err.userMessage).toMatch(/link key was refused/i);
    expect(err.userMessage).not.toMatch(/couldn't be reached/);
  });
  it('404 = not found in v1', async () => {
    const err = await failure(() => new Response('nope', { status: 404 }));
    expect(err.kind).toBe('not_found');
    expect(err.userMessage).toMatch(/not found in v1/i);
  });
  it('a 2xx that is not JSON = v1 sent an unreadable reply', async () => {
    const { fetchPosV1Day, PosUnreachableError } = await import('../../src/pos/v1-feed');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>oops</html>', { status: 200 })));
    const err = await fetchPosV1Day({ posStoreId: 's1', businessDate: '2026-12-01', kind: 'sales' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PosUnreachableError);
    expect((err as InstanceType<typeof PosUnreachableError>).kind).toBe('unreadable');
    expect((err as InstanceType<typeof PosUnreachableError>).userMessage).toMatch(/unreadable reply/i);
  });
  it('a network failure = unreachable; a 500 is also unreachable', async () => {
    const net = await failure(() => { throw new TypeError('fetch failed'); });
    expect(net.kind).toBe('unreachable');
    expect(net.userMessage).toMatch(/couldn't be reached/);
    const five = await failure(() => new Response('boom', { status: 500 }));
    expect(five.kind).toBe('unreachable');
  });
});
