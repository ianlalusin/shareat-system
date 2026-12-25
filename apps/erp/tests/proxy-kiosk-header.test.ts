/**
 * DEF-233 / T-246 — `proxy.ts`'s matcher stays scoped to exactly the kiosk route.
 *
 * ⚠️ Reads `proxy.ts` as TEXT rather than importing it: the file imports `next/server`, which this
 * project's plain Vitest unit project has no established contract for (no existing test imports
 * it — checked). Importing it to guard one string literal risks an edge-runtime shim mismatch for
 * zero benefit, when the thing actually worth guarding — the matcher didn't silently drift to cover
 * fewer or more routes — is fully checkable from the source text (same reasoning as T-243's
 * `readiness-remedy-routes.test.ts`).
 *
 * Without this guard, a proxy that quietly widens to match every route pays a per-request cost on
 * all 101 routes to fix one, or a narrowed matcher stops protecting `/clock` at all — either way
 * silent, because nothing renders differently until someone happens to look.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const proxySourcePath = resolve(here, '..', 'src', 'proxy.ts');
const proxySource = readFileSync(proxySourcePath, 'utf8');

function extractMatcher(source: string): string[] {
  const block = source.match(/matcher:\s*\[([\s\S]*?)\n {2}\],/);
  if (!block) {
    throw new Error('config.matcher not found in proxy.ts — did it move or get renamed?');
  }
  // The plain string entries: these run on every request to their address. A `{ source, has }` entry runs only for a cookie (T-785).
  return [...block[1]!.matchAll(/^ {4}'([^']+)',$/gm)].map((m) => m[1]!);
}

describe('proxy.ts — the matcher stays scoped to the kiosk route', () => {
  const matcher = extractMatcher(proxySource);

  it('known hit printed first: the source names /clock at all', () => {
    expect(proxySource).toContain('/clock');
  });

  // T-526 R1: the POS v2 kiosk joins /clock, and T-785 the stockroom phone. Exactness is kept: six entries, in this order.
  it('matches exactly /clock, /pos and /stockroom with their trees for everybody — no more, no fewer', () => {
    expect(matcher).toEqual(['/clock', '/clock/:path*', '/pos', '/pos/:path*', '/stockroom', '/stockroom/:path*']);
  });

  it('T-785: every wider entry is tied to a stockroom cookie', () => {
    const wide = [...proxySource.matchAll(/\{ source: '[^']+'(?:, has: \[\{ type: 'cookie', key: '([^']+)' \}\])? \}/g)].map((m) => m[1]);
    expect(wide).toEqual(['__Host-shareat_stockroom', 'shareat_stockroom']);
    expect(proxySource.match(/source: /g)).toHaveLength(2);
  });

  it('T-526: the source names /pos at all (a matcher scan that finds nothing must not pass)', () => {
    expect(proxySource).toContain('/pos');
  });

  it('⛔ the control: does NOT match every route', () => {
    expect(matcher).not.toContain('/');
    expect(matcher).not.toContain('/:path*');
    expect(matcher).not.toContain('/((?!api|_next).*)');
    // T-526: /pos/:path* must not widen to the API doors the POS shares a prefix with.
    expect(matcher.some((m) => m.startsWith('/api'))).toBe(false);
  });
});
