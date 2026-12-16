/**
 * T-663 R6 guard 1: "Check the internet" is said in ONE place, `lib/action-failure.ts`, behind an offline test. A catch arm that says it for whatever failed sent staff to fix
 * their Wi-Fi when the server had crashed. Wording that is true because an `online` flag is false (`KITCHEN_OFFLINE_NOTE`, `SEAT_NEEDS_INTERNET`...) never uses this phrase, so
 * the allow-list below is empty; adding a file here needs a one-line reason.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(__dirname, '../src');
const ALLOWED = new Set<string>(['lib/action-failure.ts']);

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

describe('T-663 no screen blames the internet on its own', () => {
  it('"check the/your internet" appears only in lib/action-failure.ts [kills: a screen keeps its own NO_CONNECTION copy]', () => {
    const offenders = walk(SRC)
      .filter((f) => /check (the|your) internet/i.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(SRC, f).split(path.sep).join('/'))
      .filter((f) => !ALLOWED.has(f));
    expect(offenders).toEqual([]);
  });

  it('the allow-list file really holds the phrase (the guard is not vacuous)', () => {
    expect(fs.readFileSync(path.join(SRC, 'lib/action-failure.ts'), 'utf8')).toMatch(/check the internet/i);
  });
});
