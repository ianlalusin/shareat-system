/**
 * T-737 S2 audit: the touch-target census skips an <input> only when it is truly hidden (type="hidden", a bare `hidden`, or `hidden={true}`).
 * `hidden={false}` and `hidden={cond}` can be on screen, so they must still be measured.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runCensus } from './touch-target-geometry';

let tmpRoot: string;
let results: ReturnType<typeof runCensus>['results'];

beforeAll(() => {
  tmpRoot = mkdtempSync(join(tmpdir(), 't737-hidden-'));
  mkdirSync(join(tmpRoot, 'app', 'fake'), { recursive: true });
  writeFileSync(join(tmpRoot, 'app', 'globals.css'), '');
  writeFileSync(
    join(tmpRoot, 'app', 'fake', 'page.tsx'),
    [
      'export default function P({ cond }: { cond: boolean }) {',
      '  return (',
      '    <form>',
      '      <input name="a" hidden />',
      '      <input name="b" hidden={true} />',
      '      <input name="c" hidden={false} />',
      '      <input name="d" hidden={cond} />',
      '      <input name="e" type="hidden" />',
      '    </form>',
      '  );',
      '}',
      '',
    ].join('\n'),
  );
  results = runCensus(tmpRoot, join(tmpRoot, 'app', 'globals.css')).results;
});
afterAll(() => rmSync(tmpRoot, { recursive: true, force: true }));

describe('touch-target census and the `hidden` attribute', () => {
  it('skips a bare hidden, hidden={true} and type="hidden"', () => {
    for (const line of [4, 5, 8]) expect(results.filter((r) => r.line === line), `line ${line}`).toEqual([]);
  });
  it('still measures hidden={false} and hidden={cond}', () => {
    for (const line of [6, 7]) expect(results.filter((r) => r.line === line && r.tag === 'input'), `line ${line}`).toHaveLength(1);
  });
});
