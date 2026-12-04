import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * T-673 S2: ONE hook for every stock movement. "A stock-in clears the system's sold-out marks; a stock-out may make them" lives in `stock/record-movement.ts` and nowhere else, so
 * every domain writer must add ledger rows through `recordMovement`, never `stockLedgerRepo.insertMovement` directly. A writer that skips it is a stock-in path that never un-sells an item.
 * Mutant killed: a new (or an old, edited) writer calling `insertMovement` directly.
 */
const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
function files(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.next') continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...files(full));
    else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const rel = (f: string) => relative(root, f).split('\\').join('/');

describe('T-673 S2 - every domain stock movement goes through recordMovement', () => {
  const domain = files(join(root, 'packages', 'domain', 'src'));
  it('scans the domain at all (a scan of nothing must not pass)', () => {
    expect(domain.length).toBeGreaterThan(100);
  });
  it('no domain file calls insertMovement directly except the hook itself', () => {
    const offenders = domain.filter((f) => !rel(f).endsWith('stock/record-movement.ts') && /\binsertMovement\s*\(/.test(code(readFileSync(f, 'utf8')))).map(rel);
    expect(offenders).toEqual([]);
  });
  it('the hook exists, calls insertMovement once, and clears on stock-in and evaluates on stock-out', () => {
    const src = code(readFileSync(join(root, 'packages/domain/src/stock/record-movement.ts'), 'utf8'));
    expect((src.match(/\binsertMovement\s*\(/g) ?? []).length).toBe(1);
    expect(src).toMatch(/reconcileAutoSoldOutSafely/);
    expect(src).toMatch(/withSoldOutBatch/);
    expect(src).not.toMatch(/\bquantity\(/); // the hook must not be able to throw outside its savepoint
  });
  it('the real writers use it (delivery receipt, transfers, count adjustment, production, returns, consume)', () => {
    const users = domain.filter((f) => /\brecordMovement\s*\(/.test(code(readFileSync(f, 'utf8')))).map(rel);
    for (const must of ['deliveries/receive.ts', 'stock/transfers.ts', 'stock/count-sessions.ts', 'production/index.ts', 'trade/returns.ts', 'stock/consume.ts']) {
      expect(users.some((u) => u.endsWith(must)), must).toBe(true);
    }
  });
  it('every multi-row stock writer settles ONCE per call (wrapped in withSoldOutBatch), and the after-sale hook gates before it reads the session lines', () => {
    for (const w of ['stock/count-sessions.ts', 'stock/transfers.ts', 'commissary/transfer.ts', 'commissary/discrepancy.ts', 'cutover/opening-stock.ts', 'deliveries/receive.ts', 'production/index.ts', 'trade/returns.ts']) {
      expect(code(readFileSync(join(root, 'packages/domain/src', w), 'utf8')), w).toMatch(/withSoldOutBatch\(args\[0\]/);
    }
    const sold = code(readFileSync(join(root, 'packages/domain/src/stock/auto-sold-out.ts'), 'utf8'));
    const after = sold.slice(sold.indexOf('export async function evaluateAfterSale'));
    expect(after.indexOf('lowersStockAtEachSale')).toBeGreaterThan(-1);
    expect(after.indexOf('lowersStockAtEachSale')).toBeLessThan(after.indexOf('listSessionLines'));
  });
});
