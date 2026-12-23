/**
 * T-343 S5.5w — DEF-472 census, the rest (8 elements, 28 fields).
 * `docs/tasks/343-def-417-human-readable-refusals.md` §"S5.5w — build" item 1.
 *
 * ⛔ TESTER, not BUILDER. Every listed `<input>` still carries `type="number"` — measured directly
 * below, never presumed.
 *
 * `NumField`/`IntField` (`settings/attendance/page.tsx`) are shared helper components rendering
 * MANY fields through one element each — the spec's own "R-legs ×8 elements... asserted on the
 * helper element" — so those two legs read the function BODY (found by name), not a per-field
 * `name=` literal the way every other leg here does.
 *
 * ⚠️ Judgment call, flagged rather than guessed silently: the spec's item 1 says NumField "drop[s]
 * step/min" and IntField "drop[s] min/max", but does not separately spell out `type="number"` for
 * either — read as implied (DEF-472's whole premise; every prior slice's boilerplate). IntField's
 * hardcoded `step={1}` is not mentioned as dropped or kept for it specifically, so this file asserts
 * only what the spec states for each: NumField loses type/step/min; IntField loses type/min/max.
 * IntField's `step` is left unasserted either way.
 */
import { readControlSource } from './helpers/control-source';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = resolve(__dirname, '..', '..', '..');

// 2026-10-09, T-384 sweep fallout (A6): opening-balances/stock-count renders each row's box twice - an open ADD form and an EditableRecord
// EDIT form - so its `name="quantity"` appears in exactly two <input>s. Every other site still appears exactly once.
// For the two-site file the two tags are joined, so every negative assertion (no type=number/step/min) applies to both.
const TWO_SITE_FILES = new Set<string>();

function inputTagFor(filePath: string, nameLiteral: string): string {
  const src = readControlSource(resolve(repoRoot, filePath), 'utf8');
  const needle = `name=${nameLiteral}`;
  const occurrences = src.split(needle).length - 1;
  if (TWO_SITE_FILES.has(filePath)) {
    expect(occurrences, `"${needle}" must appear exactly twice (add + edit) in ${filePath}`).toBe(2);
    const tags: string[] = [];
    let from = 0;
    for (let k = 0; k < 2; k++) {
      const idx = src.indexOf(needle, from);
      from = idx + needle.length;
      const start = Math.max(src.lastIndexOf('<input', idx), src.lastIndexOf('<Input', idx));
      expect(start, `no preceding <input for "${needle}" in ${filePath}`).toBeGreaterThan(-1);
      const end = src.indexOf('/>', idx);
      expect(end, `no self-closing "/>" found for "${needle}" in ${filePath}`).toBeGreaterThan(-1);
      tags.push(src.slice(start, end + 2));
    }
    return tags.join(' | ');
  }
  expect(occurrences, `"${needle}" must appear exactly once in ${filePath}`).toBe(1);

  const nameIdx = src.indexOf(needle);
  const tagStart = Math.max(src.lastIndexOf('<input', nameIdx), src.lastIndexOf('<Input', nameIdx));
  expect(tagStart, `no preceding <input for "${needle}" in ${filePath}`).toBeGreaterThan(-1);
  const tagEnd = src.indexOf('/>', nameIdx);
  expect(tagEnd, `no self-closing "/>" found for "${needle}" in ${filePath}`).toBeGreaterThan(-1);
  return src.slice(tagStart, tagEnd + 2);
}

/** For a shared helper component rendering one <input> per call — finds it by function name. */
function helperInputTag(filePath: string, functionName: string): string {
  const src = readControlSource(resolve(repoRoot, filePath), 'utf8');
  const fnNeedle = `function ${functionName}(`;
  const occurrences = src.split(fnNeedle).length - 1;
  expect(occurrences, `"${fnNeedle}" must appear exactly once in ${filePath}`).toBe(1);
  const fnIdx = src.indexOf(fnNeedle);
  const tagStart = src.indexOf('<input', fnIdx);
  expect(tagStart, `no <input inside ${functionName} in ${filePath}`).toBeGreaterThan(-1);
  const tagEnd = src.indexOf('/>', tagStart);
  expect(tagEnd, `no self-closing "/>" for the <input> inside ${functionName} in ${filePath}`).toBeGreaterThan(-1);
  return src.slice(tagStart, tagEnd + 2);
}

describe('R-legs — source-text: each converted box has no type="number"/step/min/max, and the assigned inputMode', () => {
  it('ap/invoices/[id]/page.tsx — line${i}_quantity (decimal)', () => {
    const tag = inputTagFor('apps/erp/src/app/ap/invoices/[id]/page.tsx', '{`line${i}_quantity`}');
    expect(tag).not.toMatch(/type=["']number["']/);
    expect(tag).not.toMatch(/\bstep=/);
    expect(tag).not.toMatch(/\bmin=/);
    expect(tag).toMatch(/inputMode=["']decimal["']/);
  });

  it('ap/invoices/[id]/page.tsx — line${i}_unitPrice (decimal; server guard: T-351 A-legs)', () => {
    const tag = inputTagFor('apps/erp/src/app/ap/invoices/[id]/page.tsx', '{`line${i}_unitPrice`}');
    expect(tag).not.toMatch(/type=["']number["']/);
    expect(tag).not.toMatch(/\bstep=/);
    expect(tag).not.toMatch(/\bmin=/);
    expect(tag).toMatch(/inputMode=["']decimal["']/);
  });

  it('prepaid/page.tsx — totalCost (decimal)', () => {
    const tag = inputTagFor('apps/erp/src/app/prepaid/page.tsx', '"totalCost"');
    expect(tag).not.toMatch(/type=["']number["']/);
    expect(tag).not.toMatch(/\bstep=/);
    expect(tag).not.toMatch(/\bmin=/);
    expect(tag).toMatch(/inputMode=["']decimal["']/);
  });

  it('prepaid/page.tsx — coverageMonths (numeric)', () => {
    const tag = inputTagFor('apps/erp/src/app/prepaid/page.tsx', '"coverageMonths"');
    expect(tag).not.toMatch(/type=["']number["']/);
    expect(tag).not.toMatch(/\bstep=/);
    expect(tag).not.toMatch(/\bmin=/);
    expect(tag).toMatch(/inputMode=["']numeric["']/);
  });

  it('prepaid/[id]/page.tsx — coverageMonths (numeric)', () => {
    const tag = inputTagFor('apps/erp/src/app/prepaid/[id]/page.tsx', '"coverageMonths"');
    expect(tag).not.toMatch(/type=["']number["']/);
    expect(tag).not.toMatch(/\bstep=/);
    expect(tag).not.toMatch(/\bmin=/);
    expect(tag).toMatch(/inputMode=["']numeric["']/);
  });

  it('settings/attendance/PolicyFields.tsx — NumField helper element (decimal; drops step/min)', () => {
    const tag = helperInputTag('apps/erp/src/app/settings/attendance/PolicyFields.tsx', 'NumField');
    expect(tag).not.toMatch(/type=["']number["']/);
    expect(tag).not.toMatch(/\bstep=/);
    expect(tag).not.toMatch(/\bmin=/);
    expect(tag).toMatch(/inputMode=["']decimal["']/);
  });

  it('settings/attendance/PolicyFields.tsx — IntField helper element (numeric; drops min/max)', () => {
    const tag = helperInputTag('apps/erp/src/app/settings/attendance/PolicyFields.tsx', 'IntField');
    expect(tag).not.toMatch(/type=["']number["']/);
    expect(tag).not.toMatch(/\bmin=/);
    expect(tag).not.toMatch(/\bmax=/);
    expect(tag).toMatch(/inputMode=["']numeric["']/);
  });
});

describe('R-legs — green, unedited: the one REQUIRED spinner this task census names as staying', () => {
  it('⛔ green, unedited — payroll/thirteenth-month/page.tsx year stays type="number" (a GET preview parameter, harmless)', () => {
    // Three `name="year"` inputs exist on this page (one visible, two hidden); the visible one is
    // the only one with `type="number"` and is distinguished by that, not by `inputTagFor`'s
    // exactly-once search (which would fail here for an unrelated reason — three matches).
    const src = readControlSource(resolve(repoRoot, 'apps/erp/src/app/payroll/thirteenth-month/page.tsx'), 'utf8');
    const needle = 'name="year" type="number"';
    expect(src, `expected "${needle}" to appear exactly once`).toMatch(needle);
    expect(src.split(needle).length - 1).toBe(1);
  });
});

describe('T-783: the count boxes of both count screens', () => {
  it('one component: a text box with the decimal keyboard, never type="number"', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'components', 'stock-count', 'CountBox.tsx'), 'utf8');
    expect(src).toContain('inputMode="decimal"');
    expect(src).not.toMatch(/type="number"|\bstep=|\bmin=\{|\bmax=/);
  });
});
