/**
 * Ian 16 Dec: "every button is one or two words; a longer name goes on hover."
 *
 * A button whose words are long wraps in a narrow cell (the giant "Void settlement" circle). The rule: a button's visible
 * words are 1-2 words. The full name belongs in the hover title / accessible name (`ConfirmDestructive shortLabel`, or
 * `title` + `aria-label` on a Button), never in the button face.
 *
 * Ratchet, not a ban: LONG lists each file's CURRENT count of buttons with 3+ words (the pages still to be reworded).
 * A file may never gain one, a count that drops must be lowered, a file at 0 must be removed. The list only shrinks.
 * Scanned: <Button>/<SubmitButton> children text, label="..." on <ConfirmDestructive>/<SubmitButton>, trigger="..." (FormModal);
 * the POS and staff app are separate surfaces and are skipped.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'app');

const LONG: Readonly<Record<string, number>> = {
  'prepaid/[id]/page.tsx': 1,
  'prepaid/page.tsx': 2,
  'remittance/page.tsx': 1,
  'replay/page.tsx': 2,
  'reports/pos-reconciliation/page.tsx': 1,
  'sales-days/[id]/page.tsx': 3,
  'sales-days/new/page.tsx': 1,
  'settings/attendance/page.tsx': 3,
  'settings/face-clock/page.tsx': 2,
  'settings/pos-link/page.tsx': 5,
  'settings/sales-channels/page.tsx': 2,
  'settings/social/page.tsx': 1,
  'settings/tablets/StaffList.tsx': 1,
  'settings/usage-tolerance/page.tsx': 1,
  'setup/page.tsx': 1,
  'statutory-discounts/page.tsx': 1,
  'till/page.tsx': 1,
  'trade/orders/[id]/page.tsx': 2,
  'trade/orders/page.tsx': 1,
  'trade/returns/page.tsx': 1,
  'vouchers/[batchId]/page.tsx': 1,
  'wastage/[id]/page.tsx': 2,
};

const CHILDREN = /<(Button|SubmitButton)\b[^>]*>\s*([^<{}\n][^<{}]*?)\s*<\/\1>/gs;
// `(?<![-\w])` so aria-label="..." is not read as label="..."; a ConfirmDestructive that sets `shortLabel` keeps its long `label` for the hover title and confirm step.
const LABEL = /<(ConfirmDestructive|SubmitButton)\b[^>]*?(?<![-\w])label="([^"]+)"/gs;
const TRIGGER = /\btrigger="([^"]+)"/g;

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (p === join(appRoot, 'pos') || p === join(appRoot, 'staff')) continue;
      walk(p, out);
    } else if (e.name.endsWith('.tsx')) out.push(p);
  }
  return out;
}

function countLong(src: string): number {
  let n = 0;
  for (const [rx, g] of [[CHILDREN, 2], [LABEL, 2], [TRIGGER, 1]] as const) {
    for (const m of src.matchAll(rx)) {
      if (rx === LABEL && m[1] === 'ConfirmDestructive' && src.slice(m.index, src.indexOf('/>', m.index)).includes('shortLabel=')) continue;
      const words = m[g]!.replace(/&\w+;/g, ' ').trim().replace(/^\+/, '').trim().split(/\s+/);
      if (words.length > 2) n += 1;
    }
  }
  return n;
}

describe('buttons are one or two words (ratchet)', () => {
  const files = walk(appRoot);
  const found: Record<string, number> = {};
  for (const f of files) {
    const n = countLong(readFileSync(f, 'utf8'));
    if (n > 0) found[relative(appRoot, f).replaceAll('\\', '/')] = n;
  }
  it('scans a real population', () => {
    expect(files.length).toBeGreaterThan(100);
  });
  it('no file gains a long button label, and every listed count is exact', () => {
    expect(found).toEqual(LONG);
  });
  it('hard ceiling (lower it as pages are reworded)', () => {
    expect(Object.values(LONG).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(36);
  });
});

/**
 * WCAG 2.5.3 label-in-name (audit PR #547 C1): when a short face carries a longer accessible name, the name STARTS with the face.
 * Checked on literals only: a Button/SubmitButton `aria-label`, a FormModal `triggerLabel` against its `trigger`, and a
 * ConfirmDestructive `label` against its `shortLabel`. Dynamic (template / expression) names are skipped.
 */
const norm = (t: string) => t.replace(/&\w+;/g, ' ').replace(/^\s*\+/, '').replace(/\s+/g, ' ').trim().toLowerCase();
function nameProblems(src: string): string[] {
  const bad: string[] = [];
  const check = (face: string, name: string) => {
    if (!norm(name).startsWith(norm(face))) bad.push(`"${norm(face)}" vs "${norm(name)}"`);
  };
  for (const m of src.matchAll(CHILDREN)) {
    const aria = /\baria-label="([^"]+)"/.exec(m[0].slice(0, m[0].indexOf('>')));
    if (aria) check(m[2]!, aria[1]!);
  }
  for (const m of src.matchAll(/<FormModal\b/g)) {
    const next = src.indexOf('<FormModal', m.index + 1);
    const tag = src.slice(m.index, next < 0 ? m.index + 900 : Math.min(next, m.index + 900));
    const t = /\btrigger="([^"]+)"/.exec(tag);
    const l = /\btriggerLabel="([^"]+)"/.exec(tag);
    if (t && l) check(t[1]!, l[1]!);
  }
  for (const m of src.matchAll(/<ConfirmDestructive\b[^]*?\/>/g)) {
    const sl = /\bshortLabel="([^"]+)"/.exec(m[0]);
    const l = /(?<![-\w])label="([^"]+)"/.exec(m[0]);
    if (sl && l) check(sl[1]!, l[1]!);
  }
  return bad;
}

describe('a short face is the start of its accessible name', () => {
  it('no literal aria-label / triggerLabel / label reorders or drops the visible words', () => {
    const out: Record<string, string[]> = {};
    for (const f of walk(appRoot)) {
      const b = nameProblems(readFileSync(f, 'utf8'));
      if (b.length) out[relative(appRoot, f).replaceAll('\\', '/')] = b;
    }
    expect(out).toEqual({});
  });
});

/**
 * Non-literal buttons (audit PR #547 C3): children that are an expression (`{pending ? 'Saving…' : 'Check the numbers'}`, a template
 * `Post ${n} payslips`). A branch of three or more words is counted. Allowlist, counts are a ceiling (a file may only go down); a
 * button whose words come from a variable (`{label}`, `{submitLabel}`) cannot be read here and is not counted.
 */
const DYNAMIC = /<(Button|SubmitButton)\b(?:[^>{]|\{[^}]*\})*?>\s*([^<\n][^<]*?)\s*<\/\1>/gs;
const DYN_LONG: Readonly<Record<string, number>> = {
  'admin/permissions/ResetModal.tsx': 2,
  'attendance/terminals/ProvisionForm.tsx': 1,
  'channel-settlements/SettlementForm.tsx': 1,
  'commissary/orders/[id]/page.tsx': 1,
  'menu/AddItemsModal.tsx': 1,
  'menu/ItemControls.tsx': 1,
  'payroll/page.tsx': 1,
  'payroll/thirteenth-month/page.tsx': 1,
  'sign-in/EmailSignInForm.tsx': 1,
  'sign-in/TerminalSignInForm.tsx': 1,
  'till/page.tsx': 1,
};
function countDynamic(src: string): number {
  let n = 0;
  for (const m of src.matchAll(DYNAMIC)) {
    const t = m[2]!;
    if (!/[{}]/.test(t)) continue;
    const branches = [...t.matchAll(/'([^']*)'|"([^"]*)"|`([^`]*)`/g)].map((q) => (q[1] ?? q[2] ?? q[3] ?? '').replace(/\$\{[^}]*\}/g, 'X').replace(/…|\.{3}/g, ''));
    const whole = t.replace(/\{[^}]*\}/g, 'X').trim();
    if (whole !== 'X') branches.push(whole);
    if (branches.some((b) => b.trim().split(/\s+/).filter(Boolean).length > 2)) n += 1;
  }
  return n;
}
describe('non-literal buttons stay short (allowlist, ceiling per file)', () => {
  it('no file gains a long expression button', () => {
    const over: Record<string, string> = {};
    for (const f of walk(appRoot)) {
      const rel = relative(appRoot, f).replaceAll('\\', '/');
      const n = countDynamic(readFileSync(f, 'utf8'));
      if (n > (DYN_LONG[rel] ?? 0)) over[rel] = `${n} > ${DYN_LONG[rel] ?? 0}`;
    }
    expect(over).toEqual({});
  });
});
