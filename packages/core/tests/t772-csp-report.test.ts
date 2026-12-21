import { describe, expect, it } from 'vitest';
import { CSP_MAX_VIOLATIONS_PER_REQUEST, parseCspReports } from '../src/csp-report';

/** T-772 - the CSP report sanitiser: both formats, nothing personal kept, never throws. */
const LEGACY = 'application/csp-report';
const API = 'application/reports+json';
const legacy = (r: Record<string, unknown>) => JSON.stringify({ 'csp-report': r });
const api = (body: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  JSON.stringify([{ type: 'csp-violation', url: 'https://erp2.shareat.net/pos?x=1', body, ...extra }]);

describe('parseCspReports', () => {
  it('reads the legacy report-uri format', () => {
    const v = parseCspReports(
      `${LEGACY}; charset=utf-8`,
      legacy({
        'document-uri': 'https://erp2.shareat.net/pos',
        'effective-directive': 'script-src-elem',
        'violated-directive': "script-src 'self'",
        'blocked-uri': 'https://cdn.example.com/a.js',
        'source-file': 'https://erp2.shareat.net/_next/x.js',
        'line-number': 12,
        'column-number': 3,
        disposition: 'report',
        'script-sample': 'var a = 1;',
      }),
    );
    expect(v).toEqual([
      {
        directive: 'script-src-elem',
        blocked: 'https://cdn.example.com',
        page: '/pos',
        source: 'https://erp2.shareat.net/_next/x.js',
        line: 12,
        column: 3,
        disposition: 'report',
        sample: 'var a = 1;',
      },
    ]);
  });

  it('falls back to the violated directive (first word) when there is no effective one', () => {
    const [v] = parseCspReports(LEGACY, legacy({ 'violated-directive': "img-src 'self' data:", 'blocked-uri': 'inline' }));
    expect(v!.directive).toBe('img-src');
  });

  it('reads the Reporting API format and ignores other report types', () => {
    const body = JSON.stringify([
      { type: 'deprecation', url: 'https://x.test/', body: { effectiveDirective: 'script-src' } },
      { type: 'csp-violation', url: 'https://x.test/clock?a=1', body: { effectiveDirective: 'connect-src', blockedURL: 'wss://rt.example.com:8443/s?k=1', disposition: 'enforce', lineNumber: 4, columnNumber: 9 } },
    ]);
    expect(parseCspReports(API, body)).toEqual([
      { directive: 'connect-src', blocked: 'wss://rt.example.com:8443', page: '/clock', source: '', line: 4, column: 9, disposition: 'enforce' },
    ]);
  });

  it('strips the query and fragment from page and source (a join link carries a bearer token in ?t=)', () => {
    const [a] = parseCspReports(LEGACY, legacy({ 'effective-directive': 'script-src', 'document-uri': 'https://c.shareat.net/join?t=SECRET123#frag', 'source-file': 'https://c.shareat.net/_next/a.js?t=SECRET123#x', 'blocked-uri': 'inline' }));
    const [b] = parseCspReports(API, api({ effectiveDirective: 'script-src', documentURL: 'https://c.shareat.net/join?t=SECRET123', sourceFile: 'https://c.shareat.net/a.js?t=SECRET123', blockedURL: 'https://e.test/p?t=SECRET123' }));
    for (const v of [a!, b!]) expect(JSON.stringify(v)).not.toMatch(/SECRET123|frag|\?|#/);
    expect(a!.page).toBe('/join');
    expect(a!.source).toBe('https://c.shareat.net/_next/a.js');
  });

  it('keeps the keywords as sent and reduces a blocked URL to scheme + host', () => {
    for (const k of ['inline', 'eval', 'wasm-eval', 'data', 'blob', 'self']) {
      expect(parseCspReports(LEGACY, legacy({ 'effective-directive': 'script-src', 'blocked-uri': k }))[0]!.blocked).toBe(k);
    }
    expect(parseCspReports(LEGACY, legacy({ 'effective-directive': 'img-src', 'blocked-uri': 'https://img.example.com:444/a/b.png?sig=1' }))[0]!.blocked).toBe('https://img.example.com:444');
    expect(parseCspReports(LEGACY, legacy({ 'effective-directive': 'img-src', 'blocked-uri': 'data:image/png;base64,AAAA' }))[0]!.blocked).toBe('data');
  });

  it('keeps only 40 characters of a sample and none when it is a URL', () => {
    const long = 'x'.repeat(100);
    expect(parseCspReports(LEGACY, legacy({ 'effective-directive': 'script-src', 'script-sample': long }))[0]!.sample).toBe('x'.repeat(40));
    expect(parseCspReports(LEGACY, legacy({ 'effective-directive': 'script-src', 'script-sample': 'https://a.test/?t=1' }))[0]!.sample).toBeUndefined();
  });

  it('skips anything malformed and never throws', () => {
    expect(parseCspReports(LEGACY, '{not json')).toEqual([]);
    expect(parseCspReports(API, '{"a":1}')).toEqual([]);
    expect(parseCspReports(LEGACY, 'null')).toEqual([]);
    expect(parseCspReports(LEGACY, legacy({ 'effective-directive': 123 }))).toEqual([]);
    expect(parseCspReports(LEGACY, legacy({ 'blocked-uri': 'inline' }))).toEqual([]);
    expect(parseCspReports(API, JSON.stringify([null, 5, 'x', { type: 'csp-violation', body: null }]))).toEqual([]);
    expect(parseCspReports('text/plain', legacy({ 'effective-directive': 'script-src' }))).toEqual([]);
  });

  it('reads at most 20 violations from one request', () => {
    const one = { effectiveDirective: 'script-src', blockedURL: 'inline' };
    const body = JSON.stringify(Array.from({ length: 50 }, () => ({ type: 'csp-violation', url: 'https://x.test/', body: one })));
    expect(parseCspReports(API, body)).toHaveLength(CSP_MAX_VIOLATIONS_PER_REQUEST);
    expect(CSP_MAX_VIOLATIONS_PER_REQUEST).toBe(20);
  });
});
