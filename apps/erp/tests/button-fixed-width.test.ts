/**
 * WO-34 gave buttons their words back; a fixed w-8 to w-11 left over from the icon-only days makes the words spill over their neighbours.
 */
import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = fileURLToPath(new URL('../src', import.meta.url));
const FIXED = /(?:^|[\s:!])-?!?w-(?:8|9|10|11)(?=\s|$)/;
const TAGS = new Set(['Button', 'SubmitButton', 'FormModal']);

/** `file: <the button's words>` of each button that draws no words, so a square size is right. */
const ICON_ONLY: ReadonlySet<string> = new Set<string>([]);

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.tsx') ? [join(dir, e.name)] : []));

function offenders(name: string, code: string): string[] {
  const source = ts.createSourceFile(name, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const consts = new Map<string, ts.Expression>();
  const collect = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) consts.set(n.name.text, n.initializer);
    n.forEachChild(collect);
  };
  collect(source);

  const textsIn = (n: ts.Node, seen: Set<string>): string[] => {
    if (ts.isStringLiteralLike(n)) return [n.text];
    if (ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) return [n.text];
    if (ts.isIdentifier(n)) {
      const value = consts.get(n.text);
      if (!value || seen.has(n.text)) return [];
      seen.add(n.text);
      return textsIn(value, seen);
    }
    const out: string[] = [];
    n.forEachChild((c) => void out.push(...textsIn(c, seen)));
    return out;
  };

  const found: string[] = [];
  const visit = (n: ts.Node): void => {
    if ((ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) && TAGS.has(n.tagName.getText(source))) {
      for (const a of n.attributes.properties) {
        if (!ts.isJsxAttribute(a) || !a.initializer) continue;
        const attr = a.name.getText(source);
        if (attr !== 'className' && attr !== 'triggerClassName') continue;
        if (!textsIn(a.initializer, new Set()).some((t) => FIXED.test(t))) continue;
        const trigger = n.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(source) === 'trigger');
        const words = trigger?.initializer && ts.isStringLiteral(trigger.initializer) ? trigger.initializer.text : ts.isJsxOpeningElement(n) ? n.parent.children.map((c) => c.getText(source)).join('').trim() : '';
        found.push(`${name}: ${words}`);
      }
    }
    n.forEachChild(visit);
  };
  visit(source);
  return found;
}

describe('a button with words has no fixed narrow width', () => {
  it('no Button, SubmitButton or FormModal in apps/erp/src holds w-8 to w-11', () => {
    const all = files(SRC).flatMap((f) => offenders(relative(SRC, f).replace(/\\/g, '/'), readFileSync(f, 'utf8')));
    expect(all.filter((o) => !ICON_ONLY.has(o))).toEqual([]);
  });

  it('catches the old staff header lines, and a size held in a constant; min-w is fine', () => {
    const old = `<FormModal trigger="Edit name" triggerClassName="-my-2 h-11 w-11 min-h-11 min-w-11 !bg-transparent" />`;
    expect(offenders('old.tsx', `const a = ${old};`)).toEqual(['old.tsx: Edit name']);
    expect(offenders('c.tsx', `const S = 'h-8 w-8'; const a = <Button className={S}>Edit</Button>;`)).toEqual(['c.tsx: Edit']);
    expect(offenders('ok.tsx', `const a = <Button className="min-w-11 w-full">Edit</Button>;`)).toEqual([]);
  });
});
