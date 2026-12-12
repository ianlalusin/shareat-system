import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * T-695 fix (BOSS ruling 7, security): the three old per-permission server actions were reachable by a forged POST with no screen behind them.
 * They are deleted; this pins that no server action file brings them back. Kills: any of the three re-added.
 */
const SRC = path.resolve(__dirname, '../src');
const DEAD = ['setCapabilityGrantAction', 'blockCapabilityAction', 'unblockCapabilityAction'];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
  });
}

describe('T-695: the dead server-action doors stay shut', () => {
  it('no file under apps/erp/src defines or exports any of the three', () => {
    const hits = walk(SRC).flatMap((f) => {
      const text = readFileSync(f, 'utf8');
      return DEAD.filter((n) => new RegExp(String.raw`(function|const)\s+${n}\b`).test(text)).map((n) => `${path.relative(SRC, f)}: ${n}`);
    });
    expect(walk(SRC).length).toBeGreaterThan(100);
    expect(hits).toEqual([]);
  });
});
