import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { qrSvg, QR_QUIET } from '../src/app/items/labels/qr';

/**
 * T-728 S4 - the QR label sheet. Mutants: the QR stops encoding the item code; the print rules drop A4 or the shell-hiding rule; an entry
 * point is removed; the 200 cap is lifted.
 */
const read = (p: string) => readFileSync(p, 'utf8');
const sheet = read('apps/erp/src/app/items/labels/page.tsx');

describe('qrSvg', () => {
  it('draws one square per dark module inside a viewBox with the quiet zone, and differs for another code', () => {
    const a = qrSvg('CHWN-001');
    const [x, y, w, h] = a.viewBox.split(' ').map(Number);
    expect([x, y]).toEqual([-QR_QUIET, -QR_QUIET]);
    expect(w).toBe(h);
    expect((w ?? 0) - QR_QUIET * 2).toBeGreaterThanOrEqual(21); // version 1 is 21 modules
    expect(a.d).toMatch(/^(M\d+ \d+h1v1h-1z)+$/);
    expect(qrSvg('CHWN-002').d).not.toBe(a.d);
    expect(qrSvg('CHWN-001').d).toBe(a.d); // deterministic
  });
});

describe('the label page', () => {
  it('prints on A4 and hides the app shell, three labels across', () => {
    expect(sheet).toContain('@page { size: A4;');
    expect(sheet).toContain('body:has(.label-print-root)');
    expect(sheet).toContain('repeat(3, 63.5mm)');
  });
  it('each label carries the name, the code as text, the QR of the code, and the barcode only when set', () => {
    expect(sheet).toContain('qrSvg(i.code)');
    expect(sheet).toContain('{i.name}');
    expect(sheet).toContain('{i.code}');
    expect(sheet).toContain('{i.barcode && <div className="label-barcode">{i.barcode}</div>}');
  });
  it('reads ids from the address, keeps only well-formed ids, and caps the sheet', () => {
    expect(sheet).toContain('UUID.test(s)');
    expect(sheet).toContain('asked.slice(0, MAX_LABELS)');
    expect(read('apps/erp/src/app/items/lib.ts')).toContain('export const MAX_LABELS = 200;');
  });
  it('is gated like /items (it inherits the route words) and is a known page', () => {
    expect(sheet).toContain("requirePageAccess('/items/labels')");
    expect(read('apps/erp/src/components/nav-crumbs.ts')).toContain("'/items/labels',");
  });
});

describe('entry points', () => {
  it('the list prints the rows on the page (a page is 50, under the cap) and the item page prints one label', () => {
    const list = read('apps/erp/src/app/items/page.tsx');
    expect(list).toContain('/items/labels?ids=${rows.map(');
    expect(list).toContain('Print labels');
    expect(read('apps/erp/src/app/items/[id]/page.tsx')).toContain('/items/labels?ids=${item.id}');
  });
});
