/**
 * T-690 R4 — a bare icon must say what it does. Button (T-448) turns short action words into a round icon whose
 * words show only on hover; a tablet has no hover. The rules, and the guards that hold them:
 *   1. only 1–2 fixed words become a bare icon (a long label, a quoted name, a number, a template keeps its words);
 *   2. "apply" is not a filter; "Discard" / "Cancel agreement" are danger WORDS, never a plain close X;
 *   3. (static) two Buttons side by side in one parent never both render the same bare icon;
 *   4. a Button whose children mix text and an expression ("Approve {name}") keeps its words — Button itself reads the
 *      several-parts children as a template (runtime test above), so no call site has to remember icon={null}.
 * `.ts` + createElement on purpose (the unit project only picks up *.test.ts).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { Button } from '../src/components/ui/Button';
import { actionIconFor, iconOnlyAllowed } from '../src/components/ui/action-icons';

const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = resolve(here, '..', 'src');

const render = (children: unknown, props: Record<string, unknown> = {}) =>
  renderToStaticMarkup(createElement(Button, props, children as never));
const isBareIcon = (html: string) => html.includes('erp-icon-btn');
const visibleText = (html: string) => html.replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').trim();

describe('T-690 R1 — the rule at the source', () => {
  it('1–2 fixed words stay a bare icon (the control)', () => {
    for (const w of ['Save', 'Edit', 'Delete', '+ Add row', 'Remove', 'Cancel']) {
      expect(isBareIcon(render(w)), w).toBe(true);
    }
  });
  it('longer words keep their text next to the icon', () => {
    for (const w of ['Approve early out', 'Create the missing month', 'Add an existing group', 'Show all the rows']) {
      const html = render(w);
      expect(isBareIcon(html), w).toBe(false);
      expect(visibleText(html), w).toBe(w);
    }
  });
  it('a quoted name or a number keeps its text even when short', () => {
    for (const w of ['Keep “Coke”', 'Approve 3', 'Keep "Rice"']) {
      const html = render(w);
      expect(isBareIcon(html), w).toBe(false);
      expect(visibleText(html)).toContain(w);
    }
  });
  it('a template (children in several parts) keeps its text', () => {
    const html = render(['Approve ', 'Maria']);
    expect(isBareIcon(html)).toBe(false);
    expect(visibleText(html)).toBe('Approve Maria');
  });
  it('"apply" is not a filter; "Apply filters" / "Filter" still are', () => {
    expect(actionIconFor('Apply Cashier to every store')).toBeNull();
    expect(actionIconFor('Apply to every store')).toBeNull();
    expect(actionIconFor('Apply filters')).toBe('filter');
    expect(actionIconFor('Filter')).toBe('filter');
  });
  it('"Set …" is not an edit', () => {
    for (const w of ['Set tablet', 'Set rate', 'Set stock rule']) {
      expect(actionIconFor(w), w).toBeNull();
      expect(isBareIcon(render(w)), w).toBe(false);
    }
  });
  it('Discard / Cancel agreement are worded danger buttons, never a bare close X', () => {
    for (const w of ['Discard', 'Cancel agreement']) {
      const html = render(w);
      expect(isBareIcon(html), w).toBe(false);
      expect(visibleText(html), w).toBe(w);
      expect(html, w).toContain('border-danger');
    }
    expect(isBareIcon(render('Cancel')), 'a dialog Cancel stays a close icon').toBe(true);
  });
  it('iconOnlyAllowed: the word-count/variable edge', () => {
    expect(iconOnlyAllowed('Add row')).toBe(true);
    expect(iconOnlyAllowed('+ Add row')).toBe(true);
    expect(iconOnlyAllowed('Add the row')).toBe(false);
    expect(iconOnlyAllowed('Approve (2)')).toBe(false);
  });
});

// ---- static half ---------------------------------------------------------------------------------------------

function* tsxFiles(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* tsxFiles(p);
    else if (p.endsWith('.tsx')) yield p;
  }
}

interface Spot {
  readonly file: string;
  readonly line: number;
  readonly words: string;
  readonly mixed: boolean;
  readonly icon: string | null | undefined;
}

function buttonInfo(node: ts.JsxElement, sf: ts.SourceFile): Spot {
  let icon: string | null | undefined;
  for (const a of node.openingElement.attributes.properties) {
    if (ts.isJsxAttribute(a) && a.name.getText() === 'icon') {
      const init = a.initializer;
      if (init && ts.isJsxExpression(init) && init.expression?.kind === ts.SyntaxKind.NullKeyword) icon = null;
      else if (init && ts.isStringLiteral(init)) icon = init.text;
      else icon = '(expr)';
    }
  }
  let words = '';
  let mixed = false;
  let hasText = false;
  for (const c of node.children) {
    if (ts.isJsxText(c)) {
      const t = c.text.replace(/\s+/g, ' ');
      if (t.trim()) hasText = true;
      words += t;
    } else if (ts.isJsxExpression(c) && c.expression && ts.isStringLiteral(c.expression)) {
      words += c.expression.text;
      hasText = true;
    } else if (ts.isJsxExpression(c)) {
      words += '{}';
      mixed = true;
    } else words += '<el>';
  }
  const pos = sf.getLineAndCharacterOfPosition(node.getStart());
  return { file: relative(srcRoot, sf.fileName).replace(/\\/g, '/'), line: pos.line + 1, words: words.trim(), mixed: mixed && hasText, icon };
}

/** What icon this Button would draw bare, or null (it keeps its words / has no icon). */
function bareIconOf(s: Spot): string | null {
  if (s.icon === null) return null;
  if (s.icon !== undefined) return s.mixed ? null : s.icon;
  if (!s.words || s.words.includes('<el>') || s.mixed) return null;
  const decoded = s.words.replace(/&[a-z]+;/g, '“');
  if (!iconOnlyAllowed(decoded)) return null;
  return actionIconFor(decoded);
}

// T-663 R9: ~280 Buttons became SubmitButton (same words, same icon rule), so the scan counts both.
const isButtonTag = (n: ts.JsxElement) => ['Button', 'SubmitButton'].includes(n.openingElement.tagName.getText());
const buttons: Spot[] = [];
const siblingClashes: string[] = [];
for (const file of tsxFiles(srcRoot)) {
  const text = readFileSync(file, 'utf8');
  if (!text.includes('<Button') && !text.includes('<SubmitButton')) continue;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const visit = (n: ts.Node): void => {
    if (ts.isJsxElement(n) && isButtonTag(n)) buttons.push(buttonInfo(n, sf));
    if (ts.isJsxElement(n) || ts.isJsxFragment(n)) {
      const kids = n.children.filter((c): c is ts.JsxElement => ts.isJsxElement(c) && isButtonTag(c));
      const seen = new Map<string, Spot>();
      for (const k of kids) {
        const s = buttonInfo(k, sf);
        const bare = bareIconOf(s);
        if (!bare) continue;
        const prev = seen.get(bare);
        if (prev) siblingClashes.push(`${s.file}:${s.line} and :${prev.line} both draw the "${bare}" icon side by side`);
        seen.set(bare, s);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
}

describe('T-690 R4 — the source tree', () => {
  it('the scan found the buttons (not vacuous)', () => {
    expect(buttons.length).toBeGreaterThan(300);
  });
  it('no two Buttons side by side in one parent draw the same bare icon', () => {
    expect(siblingClashes).toEqual([]);
  });
});
