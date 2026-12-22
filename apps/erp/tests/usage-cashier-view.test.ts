import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const libSrc = readFileSync(join(__dirname, '..', 'src', 'app', 'inventory', 'usage', 'lib.ts'), 'utf8');
const pageSrc = readFileSync(join(__dirname, '..', 'src', 'app', 'inventory', 'usage', 'page.tsx'), 'utf8');

describe('/inventory/usage cashier view (no record_stock_movement)', () => {
  it('usageQueueData checks record_stock_movement with can() before calling gated domain reads', () => {
    const fnStart = libSrc.indexOf('export async function usageQueueData(');
    expect(fnStart).toBeGreaterThan(-1);
    const body = libSrc.slice(fnStart, libSrc.indexOf('\n/** T-673 S3', fnStart));
    const gateAt = body.indexOf("can(tx, actor, 'record_stock_movement', { storeId })");
    expect(gateAt).toBeGreaterThan(-1);
    expect(body).toContain('return null;');
    for (const reader of ['listUsageVariances(', 'listStoreUsageQueue(', 'listCookUsageForDay(']) {
      const readerAt = body.indexOf(reader);
      expect(readerAt, reader).toBeGreaterThan(gateAt);
    }
  });

  it('page.tsx gates usageQueueData on canRecordUsage and hides queue sections when queue is null', () => {
    expect(pageSrc).toContain('const queue = canRecordUsage ? await usageQueueData(actor.orgId, actor, storeId, date) : null;');
    expect(pageSrc).toContain('{queue && (');
  });

  it('checkDate uses escaped digits regex /^\\d{4}-\\d{2}-\\d{2}$/ (not literal d)', () => {
    expect(pageSrc).not.toContain('/^d{4}-d{2}-d{2}$/');
    expect(pageSrc).toContain('checkDate={sp.date && /^\\d{4}-\\d{2}-\\d{2}$/.test(sp.date) ? sp.date : \'\'}');
  });
});
