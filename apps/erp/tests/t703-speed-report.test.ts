import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** T-703 R4/R6 - scripts/speed-report.mjs on a fixture log gives the expected ranking (journald prefix on every other line, two junk lines). */
type Row = { name: string; count: number; p50: number; p95: number; max: number; totalMs: number; stmtsAvg: number; refused: number; errors: number };
interface Mod {
  parseLine(l: string): Record<string, unknown> | null;
  percentile(sorted: number[], p: number): number | null;
  report(r: unknown[], top?: number): Record<'pagesByP95' | 'pagesByTotal' | 'actionsByP95' | 'actionsByTotal' | 'pagesByStatements', Row[]> & { requests: number };
}
const load = async (): Promise<Mod> => (await import(/* @vite-ignore */ '../../../scripts/speed-report.mjs' as string)) as Mod;
const fixture = () => readFileSync(new URL('../../../scripts/fixtures/speed-sample.jsonl', import.meta.url), 'utf8').split('\n');

describe('T-703 speed-report', () => {
  it('ranks pages and actions by p95 and by total, with count, p50, p95, max', async () => {
    const m = await load();
    const records = fixture().map((l) => m.parseLine(l)).filter((r): r is Record<string, unknown> => r !== null);
    expect(records).toHaveLength(60); // journald-prefixed and bare lines both read; "not json" and a non-speed line ignored
    const rep = m.report(records, 20);
    expect(rep.pagesByP95.map((r) => r.name)).toEqual(['/reports/sales', '/expenses', '/pos']);
    expect(rep.pagesByTotal.map((r) => r.name)).toEqual(['/reports/sales', '/expenses', '/pos']);
    // an action that is rare but slow tops p95; the frequent one tops total time
    expect(rep.actionsByP95.map((r) => r.name)).toEqual(['/payroll#bbb222', '/expenses#aaa111']);
    expect(rep.actionsByTotal.map((r) => r.name)).toEqual(['/expenses#aaa111', '/payroll#bbb222']);
    const sales = rep.pagesByP95[0]!;
    expect(sales).toMatchObject({ count: 20, p50: 1000, p95: 1900, max: 2000, totalMs: 21000, stmtsAvg: 40 });
    expect(rep.pagesByStatements[0]!.name).toBe('/reports/sales');
  });

  it('counts refused and error lines but keeps error lines (no time) out of the percentiles', async () => {
    const m = await load();
    const rep = m.report(fixture().map((l) => m.parseLine(l)).filter((r): r is Record<string, unknown> => r !== null));
    const payroll = rep.actionsByP95.find((r) => r.name === '/payroll#bbb222')!;
    expect(payroll).toMatchObject({ count: 5, refused: 1, errors: 1, max: 1000 });
  });

  it('nearest-rank percentile', async () => {
    const m = await load();
    expect(m.percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
    expect(m.percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50)).toBe(5);
    expect(m.percentile([], 95)).toBeNull();
  });
});
