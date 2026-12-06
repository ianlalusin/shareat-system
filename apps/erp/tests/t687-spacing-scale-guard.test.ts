/**
 * T-687 S1 — the spacing guard. Static: reads source under `apps/erp/src` and `apps/customer/src` plus the two `globals.css`; no DB, no render.
 * Spec: docs/tasks/687 (C:/shareat/687-spec.md). The implementation is `scripts/spacing-census.mjs`, shared with `npm run spacing:baseline`.
 *
 * THE RULE: spacing is 8 / 16 / 32 px (Tailwind 2 / 4 / 8; 0 and auto too). 4px (`1`, `0.5`, `px`) is the hairline tier: badge interior,
 * title-to-caption, optical nudge. Anything else (12px `3`, 20px `5`, 24px `6`, `1.5`, `2.5`, an arbitrary `[..]`) is OFF SCALE.
 *
 * THE RATCHET: `spacing-baseline.json` holds {off, hairline} per AREA. An area ABOVE its baseline fails and lists its worst files; an area
 * BELOW fails too and says to run `npm run spacing:baseline`, so the number only goes down and stays current. An area at 0 `off` is an
 * absolute rule and the failure prints the exact file:line.
 *
 * THE ESCAPE: a line carrying `spacing-ok: <reason>` is skipped (bar clearance, safe-area, an icon indent). A bare `spacing-ok` fails.
 * PERMANENT ALLOWLIST: print documents, the clock kiosk, dashboard and staff (BOSS ruling 5 Dec 2026). POS is NOT allowlisted: it is swept last (S11).
 */
import { describe, expect, it } from 'vitest';
// @ts-expect-error - a plain .mjs module shared with the baseline script; no type declarations.
import { AREA_NAMES, classifyCssLength, classifyValue, readBaseline, scanAll, scanClasses, scanCss } from '../../../scripts/spacing-census.mjs';

type Hit = { line: number; text: string };
type Area = { off: number; hairline: number; files: Map<string, Hit[]> };
const world = scanAll() as { areas: Record<string, Area>; bare: { file: string; line: number }[] };
const baseline = readBaseline().areas as Record<string, { off: number; hairline: number }>;

describe('T-687: the classifier', () => {
  it('knows the scale, the hairline tier and the off-scale values', () => {
    for (const v of ['0', '2', '4', '8', 'auto']) expect(classifyValue(v)).toBe('scale');
    for (const v of ['px', '0.5', '1']) expect(classifyValue(v)).toBe('hairline');
    for (const v of ['3', '5', '6', '10', '1.5', '2.5', '3.5', '[52px]', '[22vh]']) expect(classifyValue(v)).toBe('off');
    expect(classifyValue('[env(safe-area-inset-bottom)]')).toBe('scale');
    expect(classifyValue('[var(--gutter)]')).toBe('scale');
  });

  it('finds the classes through variants, negatives and families, and ignores non-spacing classes', () => {
    const kinds = (s: string) => (scanClasses(s).hits as { text: string; kind: string }[]).map((h) => `${h.text}:${h.kind}`);
    expect(kinds('md:px-3 -mt-3 gap-x-3 space-y-6 [&_td]:px-2 p-4')).toEqual(['px-3:off', '-mt-3:off', 'gap-x-3:off', 'space-y-6:off', 'px-2:scale', 'p-4:scale']);
    expect(kinds('top-3 w-3 h-6 inset-x-3 min-h-11 text-3xl shadow-md')).toEqual([]);
    expect(kinds('mt-1 gap-0.5 p-px px-2.5')).toEqual(['mt-1:hairline', 'gap-0.5:hairline', 'p-px:hairline', 'px-2.5:off']);
  });

  it('classifies raw CSS lengths, including shorthand and calc/max, and skips comments', () => {
    expect(classifyCssLength('0.5rem')).toBe('scale');
    expect(classifyCssLength('16px')).toBe('scale');
    expect(classifyCssLength('0.25rem')).toBe('hairline');
    expect(classifyCssLength('0.75rem')).toBe('off');
    expect(classifyCssLength('1.25rem')).toBe('off');
    const kinds = (s: string) => (scanCss(s) as { kind: string }[]).map((h) => h.kind);
    expect(kinds('a { padding: 0.5rem 1rem; margin: 1rem -1rem -1rem; }')).toEqual(['scale', 'scale', 'scale', 'scale', 'scale']);
    expect(kinds('a { padding-bottom: calc(0.75rem + 1rem); }')).toEqual(['off', 'scale']);
    expect(kinds('/* padding: 0.75rem */ a { top: 0.75rem; }')).toEqual([]);
  });

  it('the escape needs a reason', () => {
    expect(scanClasses('px-3 // spacing-ok: icon indent').hits).toEqual([]);
    expect(scanClasses('px-3 // spacing-ok').bare).toEqual([1]);
  });
});

describe('T-687: no bare escapes', () => {
  it('every `spacing-ok` carries a reason', () => {
    expect(world.bare.map((b) => `${b.file}:${b.line}`)).toEqual([]);
  });
});

describe('T-687: the per-area ratchet (apps/erp/tests/spacing-baseline.json; `npm run spacing:baseline` after a fix)', () => {
  it('the baseline names exactly the areas the census knows', () => {
    expect(Object.keys(baseline).sort()).toEqual([...AREA_NAMES].sort());
  });

  for (const name of AREA_NAMES as string[]) {
    it(`${name}: off-scale spacing is not above its baseline, and the baseline is current`, () => {
      const a = world.areas[name]!;
      const b = baseline[name]!;
      const worst = [...a.files.entries()].sort((x, y) => y[1].length - x[1].length);
      if (b.off === 0 && a.off > 0) {
        const lines = worst.flatMap(([f, hs]) => hs.map((h) => `${f}:${h.line}  ${h.text}`)).slice(0, 40);
        expect.fail(`${name} is at 0 off-scale: spacing is 8 / 16 / 32 (gap-2/4/8, p-2/4/8, space-y-2/4/8). ${a.off} off-scale:\n${lines.join('\n')}`);
      }
      if (a.off > b.off) {
        const lines = worst.slice(0, 8).map(([f, hs]) => `${hs.length}  ${f} (e.g. :${hs[0]!.line} ${hs[0]!.text})`);
        expect.fail(`${name}: ${a.off} off-scale spacing classes, baseline ${b.off}. Use 8 / 16 / 32 (2 / 4 / 8). Worst files:\n${lines.join('\n')}`);
      }
      if (a.off < b.off) expect.fail(`${name}: off-scale fell ${b.off} -> ${a.off}. Run \`npm run spacing:baseline\` and commit apps/erp/tests/spacing-baseline.json so it only goes down.`);
      expect(a.hairline, `${name}: 4px (hairline) spacing grew past ${b.hairline}. Hairline is for badge interior, title-to-caption and optical nudges only; use 2 / 4 / 8.`).toBeLessThanOrEqual(b.hairline);
      if (a.hairline < b.hairline) expect.fail(`${name}: hairline fell ${b.hairline} -> ${a.hairline}. Run \`npm run spacing:baseline\`.`);
    });
  }

  it('the kit and shell are at zero: the defaults every screen inherits are on the scale', () => {
    expect(baseline.kit!.off).toBe(0);
    expect(world.areas.kit!.off).toBe(0);
  });
});
