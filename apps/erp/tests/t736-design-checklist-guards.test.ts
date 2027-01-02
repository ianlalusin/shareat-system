import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * T-736 S1: the design checklist (Ian, 16 Dec 2026), locked in as guards beside the no-arrows guard. Scans apps/erp/src and
 * apps/customer/src with plain regexes (no parser). Every allowlist is CLOSED: an entry needs a reason, and a file that no longer
 * offends must come off the list (the stale assertion), so a list can only shrink.
 *   A7  no text-[9px] / text-[10px] / text-[11px]
 *   A9  no min-h-screen / h-screen / 100vh on the customer app and the ERP full-screen pages (use dvh)
 *   A5  no outline-none without a ring on the same class string
 *   A3  no raw hex colour outside the token files, print/receipt/QR/canvas files and global-error.tsx
 *   A11 every CSS animation and Tailwind animate- sits behind a reduced-motion gate
 *   A6  every raw <table> sits in an overflow wrapper (or is allowlisted)
 * Mutant: add text-[10px] to any component and A7 goes red.
 */

const here = dirname(fileURLToPath(import.meta.url));
const ERP = resolve(here, '..', 'src');
const CUSTOMER = resolve(here, '..', '..', 'customer', 'src');

function files(dir: string, exts: string[]): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return name === '__tests__' ? [] : files(full, exts);
    return exts.some((e) => name.endsWith(e)) ? [full] : [];
  });
}
const rel = (root: string, f: string) => (root === ERP ? 'erp/' : 'customer/') + relative(root, f).split(sep).join('/');
const all = (exts: string[]) =>
  [ERP, CUSTOMER].flatMap((root) => files(root, exts).map((f) => ({ path: rel(root, f), text: readFileSync(f, 'utf8') })));
const lineOf = (text: string, index: number) => text.slice(0, index).split('\n').length;

type Allow = Record<string, { n: number; why: string }>;
/** Runs a scan, subtracts the closed allowlist, and fails on offenders, on a scan that is too small to mean anything (floor 100 files),
 *  and on allowlist entries whose exact offence count `n` differs (a count that grows is a new offence; one that hits 0 must be removed). */
function check(allow: Allow, scan: Array<{ path: string; text: string }>, offends: (text: string, path: string) => string[]) {
  expect(scan.length, 'a guard that scans 100 files or fewer is vacuous').toBeGreaterThan(100);
  const found: string[] = [];
  const counts: Record<string, number> = {};
  for (const f of scan) {
    const hits = offends(f.text, f.path);
    if (hits.length === 0) continue;
    if (allow[f.path]) counts[f.path] = hits.length;
    else for (const h of hits) found.push(`${f.path}: ${h}`);
  }
  const drift = Object.entries(allow)
    .filter(([k, v]) => (counts[k] ?? 0) !== v.n)
    .map(([k, v]) => `${k}: allowlisted ${v.n}, found ${counts[k] ?? 0}${counts[k] ? '' : ' (remove the entry)'}`);
  for (const [k, v] of Object.entries(allow)) expect(v.why.length, `allowlist entry ${k} needs a reason`).toBeGreaterThan(10);
  expect(found, found.join('\n')).toEqual([]);
  expect(drift, `allowlist count drift:\n${drift.join('\n')}`).toEqual([]);
}

describe('T-736 design checklist guards', () => {
  it('A7: no text-[9px], text-[10px] or text-[11px]', () => {
    const re = /text-\[(9|10|11)px\]/g;
    check({}, all(['.tsx', '.ts']), (t) => [...t.matchAll(re)].map((m) => `line ${lineOf(t, m.index ?? 0)}: ${m[0]}`));
  });

  it('A9: no min-h-screen, h-screen or 100vh in the customer app or the ERP full-screen pages', () => {
    const re = /\b(?:min-h-screen|h-screen)\b|\b100vh\b/g;
    const scope = all(['.tsx', '.ts', '.css']).filter(
      (f) => f.path.startsWith('customer/') || /^erp\/app\/(sign-in|setup|pos)\//.test(f.path),
    );
    check({}, scope, (t) => [...t.matchAll(re)].map((m) => `line ${lineOf(t, m.index ?? 0)}: ${m[0]}`));
  });

  it('A5: outline-none always comes with a ring on the same class string', () => {
    const ALLOW: Allow = {
      'erp/app/pos/_orders/OrderDialogs.tsx': { n: 1, why: 'a heading focused by code (tabIndex -1) so a screen reader lands on it; it is not a control, so a ring would be noise' },
      'erp/components/documents/DocumentEditor.tsx': { n: 1, why: 'the ProseMirror writing area; its wrapper shows the focus ring through focus-within (T-736 S2 item 8)' },
      'erp/components/ui/DateInput.tsx': { n: 1, why: 'the typed half of the date box; the box around it shows the focus ring through focus-within (T-811)' },
    };
    // A class string is any quoted or backticked literal that holds an outline-none token.
    const literal = /(["'`])((?:(?!\1)[^\n\\]|\\.)*?\boutline-none\b(?:(?!\1)[^\n\\]|\\.)*?)\1/g;
    check(ALLOW, all(['.tsx']), (t) =>
      [...t.matchAll(literal)]
        .filter((m) => !/(?:^|[\s:])ring(?:-|\s|$)/.test(m[2] ?? ''))
        .map((m) => `line ${lineOf(t, m.index ?? 0)}: ${(m[2] ?? '').slice(0, 70)}`),
    );
  });

  it('A3: no raw hex colour outside token, print, receipt, QR and canvas files', () => {
    const ALLOW: Allow = {
      'erp/app/globals.css': { n: 99, why: 'the token file: every colour token is defined here, once (88 + 8 icon-gradient stops, 15 Dec redesign)' },
      'erp/app/global-error.tsx': { n: 4, why: 'T-736 ruling 1: the crash screen cannot rely on the stylesheet, so it carries inline hex on purpose' },
      'erp/app/settings/tablets/TabletQr.tsx': { n: 2, why: 'T-766 S1: the tablet link QR module colours: a scanner needs fixed black on white, whatever the theme' },
      'erp/app/attendance/terminals/TokenReveal.tsx': { n: 2, why: 'QR code module colours: a scanner needs fixed black on white, whatever the theme' },
      'erp/app/items/labels/page.tsx': { n: 7, why: 'printed shelf labels: print colours are fixed, not theme tokens' },
      'erp/components/stock-count/CountSheet.tsx': { n: 16, why: 'printed count sheet: print colours are fixed (moved from sheet/page.tsx in WO-18)' },
      'erp/app/pos/_orders/TableCodeDialog.tsx': { n: 1, why: 'QR code colours for the table code: a scanner needs fixed black on white' },
      'erp/app/trade/orders/[id]/print/page.tsx': { n: 2, why: 'printed trade order: print colours are fixed' },
      'erp/components/documents/DocumentDoc.tsx': { n: 10, why: 'the document stylesheet is what gets printed and PDFed, so its colours are fixed' },
      'erp/components/SignaturePad.tsx': { n: 1, why: 'canvas drawing: canvas strokes cannot read CSS variables from a class' },
      'erp/components/upload/upload-compress.ts': { n: 1, why: 'canvas fill for image compression (white behind transparent PNGs), not UI' },
    };
    const re = /(?<![\w&])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b/g;
    check(ALLOW, all(['.tsx', '.ts', '.css']), (t) =>
      [...t.matchAll(re)]
        .filter((m) => !/^\s*(\/\/|\*|\/\*)/.test(t.split('\n')[lineOf(t, m.index ?? 0) - 1] ?? ''))
        .map((m) => `line ${lineOf(t, m.index ?? 0)}: ${m[0]}`),
    );
  });

  it('A11: every CSS animation and Tailwind animate- is behind a reduced-motion gate', () => {
    const ALLOW: Allow = {
      'erp/components/feedback/SubmitButton.tsx': { n: 1, why: 'the busy spinner on a submit button is state feedback; the file is off limits to this sweep, so Tailwind spin stays as is' },
    };
    const gated = (text: string, at: number): boolean => {
      // Walk the braces before `at`: is any open block an @media (prefers-reduced-motion: no-preference)?
      const stack: string[] = [];
      let prelude = '';
      for (let i = 0; i < at; i++) {
        const c = text[i] ?? '';
        if (c === '{') {
          stack.push(prelude);
          prelude = '';
        } else if (c === '}') {
          stack.pop();
          prelude = '';
        } else if (c === ';') prelude = '';
        else prelude += c;
      }
      return stack.some((p) => /prefers-reduced-motion\s*:\s*no-preference/.test(p));
    };
    check(ALLOW, all(['.css', '.tsx']), (t, path) => {
      const out: string[] = [];
      if (path.endsWith('.css')) {
        const code = t.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
        for (const m of code.matchAll(/(?<![-\w])animation(?:-name)?\s*:/g)) {
          if (!gated(code, m.index ?? 0)) out.push(`line ${lineOf(code, m.index ?? 0)}: animation outside a no-preference gate`);
        }
      } else {
        for (const m of t.matchAll(/(?<![\w:-])animate-[\w[\]-]+/g)) out.push(`line ${lineOf(t, m.index ?? 0)}: ${m[0]} without motion-safe:`);
      }
      return out;
    });
  });

  it('A6: every raw <table> sits in an overflow wrapper (or uses the shared Table)', () => {
    const ALLOW: Allow = {
      'erp/components/stock-count/CountSheet.tsx': { n: 1, why: 'printed count sheet: fixed layout at 100% width; a scroll box put scroll bars on screen and in print' },
      'erp/app/expenses/[id]/page.tsx': { n: 1, why: 'three narrow columns (Payment method, Paid from, Amount) with no min-width; data-card-columns turns them into phone cards' },
      'erp/app/trade/orders/[id]/print/page.tsx': { n: 1, why: 'a printed trade order laid out for paper, not a screen table' },
      'erp/components/documents/DocumentDoc.tsx': { n: 1, why: 'the printed document body: tables are the author content inside the document sheet, which scrolls itself' },
    };
    const wrapper = /overflow-(?:x-)?auto|overflow-x-scroll|data-table-wrap|data-screen-scroll/;
    check(
      ALLOW,
      all(['.tsx']).filter((f) => f.path.startsWith('erp/')),
      (t) => {
        const lines = t.split('\n');
        const out: string[] = [];
        lines.forEach((l, i) => {
          if (!/<table\b/.test(l) || /^\s*(\/\/|\*)/.test(l)) return;
          if (!wrapper.test(lines.slice(Math.max(0, i - 8), i + 1).join('\n'))) out.push(`line ${i + 1}: ${l.trim().slice(0, 70)}`);
        });
        return out;
      },
    );
  });
});
