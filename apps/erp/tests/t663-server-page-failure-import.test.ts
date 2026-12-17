/**
 * T-663: a SERVER component (no 'use client') must not import `lib/action-failure.ts`: it reaches `next/navigation`'s client-only stale-action guard and the build refuses.
 * Server pages use `lib/server-failure.ts`. [kills: a server page imports action-failure again and only CI's build notices]
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(__dirname, '../src');
const walk = (d: string): string[] =>
  fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(d, e.name)] : []));

describe('server pages stay off the client-only failure helper', () => {
  it('every page.tsx / layout.tsx that imports action-failure is a client component', () => {
    const bad = walk(path.join(SRC, 'app'))
      .filter((f) => /[\\/](page|layout)\.tsx$/.test(f))
      .map((f) => ({ f, s: fs.readFileSync(f, 'utf8') }))
      .filter(({ s }) => /lib\/action-failure'/.test(s) && !/^\s*['"]use client['"]/m.test(s.slice(0, 400)))
      .map(({ f }) => path.relative(SRC, f));
    expect(bad).toEqual([]);
  });
});
