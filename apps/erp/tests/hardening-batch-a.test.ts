import { afterEach, describe, expect, it } from 'vitest';
import { isAllowedFetchSite, sameOrigin } from '../src/lib/same-origin';
import { csvResponse, sanitizeCsvFilename } from '../src/lib/csv';

describe('isAllowedFetchSite', () => {
  it('allows absent, same-origin, and none', () => {
    expect(isAllowedFetchSite(new Headers())).toBe(true);
    expect(isAllowedFetchSite(new Headers({ 'sec-fetch-site': 'same-origin' }))).toBe(true);
    expect(isAllowedFetchSite(new Headers({ 'sec-fetch-site': 'none' }))).toBe(true);
  });

  it('rejects cross-site and same-site', () => {
    expect(isAllowedFetchSite(new Headers({ 'sec-fetch-site': 'cross-site' }))).toBe(false);
    expect(isAllowedFetchSite(new Headers({ 'sec-fetch-site': 'same-site' }))).toBe(false);
    expect(isAllowedFetchSite(new Headers({ 'sec-fetch-site': 'Cross-Site' }))).toBe(false);
  });
});

describe('sameOrigin', () => {
  const saved = process.env.ERP_ORIGIN;
  afterEach(() => {
    if (saved === undefined) delete process.env.ERP_ORIGIN;
    else process.env.ERP_ORIGIN = saved;
  });

  it('falls back to x-forwarded-host then host when ERP_ORIGIN is unset', () => {
    delete process.env.ERP_ORIGIN;
    expect(sameOrigin(new Headers({ origin: 'https://erp2.shareat.net', host: '127.0.0.1:3000', 'x-forwarded-host': 'erp2.shareat.net' }))).toBe(true);
    expect(sameOrigin(new Headers({ origin: 'http://localhost:9008', host: 'localhost:9008' }))).toBe(true);
    expect(sameOrigin(new Headers({ origin: 'https://evil.example', host: 'erp2.shareat.net' }))).toBe(false);
    expect(sameOrigin(new Headers({ host: 'erp2.shareat.net' }))).toBe(false);
    expect(sameOrigin(new Headers({ origin: 'null', host: 'erp2.shareat.net' }))).toBe(false);
    expect(sameOrigin(new Headers({ origin: 'https://erp2.shareat.net', host: 'erp2.shareat.net', 'sec-fetch-site': 'cross-site' }))).toBe(false);
  });

  it('enforces exact origin (scheme, host, port) when ERP_ORIGIN is set', () => {
    process.env.ERP_ORIGIN = 'https://erp2.shareat.net/';
    expect(sameOrigin(new Headers({ origin: 'https://erp2.shareat.net', host: '127.0.0.1:3000' }))).toBe(true);
    expect(sameOrigin(new Headers({ origin: 'http://erp2.shareat.net', host: 'erp2.shareat.net' }))).toBe(false);
    expect(sameOrigin(new Headers({ origin: 'https://erp2.shareat.net:8443', host: 'erp2.shareat.net:8443' }))).toBe(false);
    expect(sameOrigin(new Headers({ origin: 'https://evil.example', 'x-forwarded-host': 'evil.example' }))).toBe(false);
  });

  it('fails closed if ERP_ORIGIN is invalid', () => {
    process.env.ERP_ORIGIN = 'not-a-url';
    expect(sameOrigin(new Headers({ origin: 'https://erp2.shareat.net', host: 'erp2.shareat.net' }))).toBe(false);
  });
});

describe('CSV filename sanitization', () => {
  it('strips quotes, backslashes, and CR/LF', () => {
    expect(sanitizeCsvFilename('report"\r\nX-Injected: 1\\foo.csv')).toBe('reportX-Injected: 1foo.csv');
    expect(sanitizeCsvFilename('""\r\n')).toBe('export.csv');
  });

  it('sets a sanitized Content-Disposition header', () => {
    const res = csvResponse('sales"\r\n.csv', ['A'], [['1']], { noStore: true });
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="sales.csv"');
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });
});
