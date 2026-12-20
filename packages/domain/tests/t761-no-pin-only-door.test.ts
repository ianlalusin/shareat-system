/**
 * T-761: no clock door looks a person up from a PIN alone. A source test (no database): it fails if the PIN-only option or function comes back anywhere in packages/auth/src or
 * packages/domain/src/attendance, or if the clock passcode module reads the PIN lookup hash at all.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..', '..');
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(n) ? [p] : [];
  });
const code = (p: string) => readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/.*$/gm, '');

describe('no PIN-only door on the clock', () => {
  const files = [...walk(join(ROOT, 'packages/auth/src')), ...walk(join(ROOT, 'packages/domain/src/attendance'))];

  it('finds the files it is meant to scan', () => {
    expect(files.length).toBeGreaterThan(10);
    expect(files.some((f) => f.endsWith('clock-passcode.ts'))).toBe(true);
    expect(files.some((f) => f.endsWith('face-clock.ts'))).toBe(true);
  });

  it('the PIN-only option and function are gone from auth and the attendance domain', () => {
    const hits = files.filter((f) => /legacyPinOnly|PinOnlyLegacy/.test(code(f)));
    expect(hits).toEqual([]);
  });

  it('the clock passcode module never reads a lookup hash', () => {
    const clock = files.find((f) => f.endsWith('clock-passcode.ts'))!;
    expect(code(clock)).not.toMatch(/findActiveCredentialByLookupHash|pinLookupHash|lookupHash|lookup_hash/);
  });
});
