import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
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
  it('matches Origin host against x-forwarded-host then host', () => {
    expect(sameOrigin(new Headers({ origin: 'https://erp2.shareat.net', host: '127.0.0.1:3000', 'x-forwarded-host': 'erp2.shareat.net' }))).toBe(true);
    expect(sameOrigin(new Headers({ origin: 'http://localhost:9008', host: 'localhost:9008' }))).toBe(true);
    expect(sameOrigin(new Headers({ origin: 'https://evil.example', host: 'erp2.shareat.net' }))).toBe(false);
    expect(sameOrigin(new Headers({ host: 'erp2.shareat.net' }))).toBe(false);
    expect(sameOrigin(new Headers({ origin: 'null', host: 'erp2.shareat.net' }))).toBe(false);
    expect(sameOrigin(new Headers({ origin: 'https://erp2.shareat.net', host: 'erp2.shareat.net', 'sec-fetch-site': 'cross-site' }))).toBe(false);
  });
});

describe('CSV filename sanitization', () => {
  it('strips quotes, backslashes, and CR/LF', () => {
    expect(sanitizeCsvFilename('report"\r\nX-Injected: 1\\foo.csv')).toBe('reportX-Injected: 1foo.csv');
    expect(sanitizeCsvFilename('""\r\n')).toBe('export.csv');
  });

  it('keeps a valid filename intact', () => {
    expect(sanitizeCsvFilename('balance-sheet-as-of-2026-12-21 (\u00f1).csv')).toBe('balance-sheet-as-of-2026-12-21 (\u00f1).csv');
  });

  it('sets a sanitized Content-Disposition header', () => {
    const res = csvResponse('sales"\r\n.csv', ['A'], [['1']], { noStore: true });
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="sales.csv"');
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });
});

function walkRoutes(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkRoutes(full, out);
    else if (entry.name === 'route.ts') out.push(full);
  }
  return out;
}

describe('POS mutating API routes enforce isAllowedFetchSite', () => {
  it('checks sec-fetch-site in every mutating /api/pos route handler', () => {
    const posApiDir = join(import.meta.dirname, '..', 'src', 'app', 'api', 'pos');
    const mutating = walkRoutes(posApiDir).filter((file) =>
      /export\s+async\s+function\s+(POST|PUT|PATCH|DELETE)\b/.test(readFileSync(file, 'utf8')),
    );
    expect(mutating.length).toBeGreaterThanOrEqual(13);
    for (const file of mutating) {
      const src = readFileSync(file, 'utf8');
      expect(src, `${file} must import isAllowedFetchSite`).toMatch(/import\s+\{[^}]*\bisAllowedFetchSite\b[^}]*\}\s+from\s+'@\/lib\/same-origin'/);
      const start = src.search(/export\s+async\s+function\s+(POST|PUT|PATCH|DELETE)\b/);
      const next = src.indexOf('\nexport ', start + 10);
      const body = src.slice(start, next === -1 ? src.length : next);
      expect(body, `${file} mutating handler must call isAllowedFetchSite(req.headers)`).toContain('isAllowedFetchSite(req.headers)');
    }
  });
});
