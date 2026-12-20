import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * T-760 S-19a - the clock-face routes cap the body WHILE reading it, not by trusting Content-Length. A chunked body (no declared length) over 256 KB is cut off with a 413 and the
 * rest is never read; a body under the cap still parses. The Firebase check is a stand-in.
 */
vi.mock('@shareat/sync-firestore', () => ({ verifyTerminalIdToken: async () => ({ deviceId: 'dev-760', storeId: 'store-760' }) }));
vi.mock('@/lib/session', () => ({ readPosTabletToken: async () => null }));

import { faceRateLimiters } from '@shareat/domain';
import { readTerminalCall } from '../src/app/api/clock/face/_terminal';

const LIMIT = 256 * 1024;
const CHUNK = 16 * 1024;
function chunked(totalBytes: number): { req: Request; pulled: () => number } {
  let sent = 0;
  let pulls = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(ctl) {
      pulls++;
      if (sent >= totalBytes) return ctl.close();
      const n = Math.min(CHUNK, totalBytes - sent);
      ctl.enqueue(new TextEncoder().encode('a'.repeat(n)));
      sent += n;
    },
  });
  const req = new Request('http://x.test/api/clock/face/begin', { method: 'POST', body, headers: { authorization: 'Bearer stand-in' }, duplex: 'half' } as RequestInit);
  return { req, pulled: () => pulls };
}

beforeEach(() => faceRateLimiters().begin.reset());

describe('T-760 S-19a body cap while reading', () => {
  it('a chunked body over 256 KB with no Content-Length is a 413, and the reader stops early [kills: request.text() read in full]', async () => {
    const { req, pulled } = chunked(LIMIT * 8);
    expect(req.headers.get('content-length')).toBeNull();
    const r = await readTerminalCall(req, 'begin');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.response.status).toBe(413);
    expect(pulled()).toBeLessThan((LIMIT * 8) / CHUNK / 2); // far fewer pulls than the whole body needs
  });

  it('a body within the cap still parses [kills: a cap that refuses everything]', async () => {
    const req = new Request('http://x.test/api/clock/face/begin', { method: 'POST', body: JSON.stringify({ a: 1 }), headers: { authorization: 'Bearer stand-in' } });
    const r = await readTerminalCall(req, 'begin');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.body).toEqual({ a: 1 });
  });

  it('bad JSON is still a 400, not a 413', async () => {
    const req = new Request('http://x.test/api/clock/face/begin', { method: 'POST', body: '{nope', headers: { authorization: 'Bearer stand-in' } });
    const r = await readTerminalCall(req, 'begin');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.response.status).toBe(400);
  });
});
