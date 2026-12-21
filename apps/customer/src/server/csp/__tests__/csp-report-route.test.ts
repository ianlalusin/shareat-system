import { beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '@shareat/core/logger';
import { POST } from '@/app/api/diner/csp-report/route';

/** T-772 - POST /api/diner/csp-report (customer): public, capped, throttled, one warn line per violation, never a token in a log field. */
const LIMITER_KEY = '__shareat_csp_report_limiter__';
const legacyBody = () => JSON.stringify({ 'csp-report': { 'document-uri': 'https://erp2.shareat.net/pos', 'effective-directive': 'script-src', 'blocked-uri': 'inline' } });
const post = (body: string, type = 'application/csp-report') =>
  POST(new Request('http://x.test/api/diner/csp-report', { method: 'POST', headers: { 'content-type': type }, body }));
const apiBody = (n: number) =>
  JSON.stringify(Array.from({ length: n }, () => ({ type: 'csp-violation', url: 'https://x.test/pos', body: { effectiveDirective: 'script-src', blockedURL: 'inline' } })));

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  delete (globalThis as Record<string, unknown>)[LIMITER_KEY];
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  warn.mockClear();
});

describe('POST /api/diner/csp-report (customer)', () => {
  it('answers 204 and logs one csp.violation line per violation', async () => {
    const res = await post(apiBody(3), 'application/reports+json');
    expect(res.status).toBe(204);
    expect(warn).toHaveBeenCalledTimes(3);
    expect(warn.mock.calls[0]![0]).toMatchObject({ event: 'csp.violation', surface: 'customer', directive: 'script-src', blocked: 'inline', page: '/pos' });
  });

  it('refuses another content type with 415 and logs nothing', async () => {
    expect((await post(legacyBody(), 'application/json')).status).toBe(415);
    expect(warn).not.toHaveBeenCalled();
  });

  it('refuses a body over 16 KB with 413, on real bytes (no content-length header needed)', async () => {
    const res = await post(JSON.stringify({ 'csp-report': { 'effective-directive': 'script-src', pad: 'x'.repeat(17 * 1024) } }));
    expect(res.status).toBe(413);
    expect(warn).not.toHaveBeenCalled();
  });

  it('stops logging after 120 in a minute and still answers 204', async () => {
    for (let i = 0; i < 7; i++) expect((await post(apiBody(20), 'application/reports+json')).status).toBe(204);
    expect(warn).toHaveBeenCalledTimes(120);
  });

  it('never puts a join-link token in a log field', async () => {
    await post(JSON.stringify({ 'csp-report': { 'document-uri': 'https://c.shareat.net/join?t=abc', 'effective-directive': 'script-src', 'source-file': 'https://c.shareat.net/a.js?t=abc', 'blocked-uri': 'https://e.test/?t=abc' } }));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('abc');
  });
});
