// @vitest-environment happy-dom
/**
 * T-786 (DEF-1090) - a row opens its record; no column or button exists only to say Open. Spec: docs/tasks/786-rows-open-their-record.md.
 * The static cases read the .tsx source with the TypeScript parser; the rest render the real components. happy-dom does not lay out, so
 * "the whole row is tappable" is proven in a browser (see the task), and here the contract that makes it so is pinned.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));
vi.mock('next/link', () => ({ default: (p: Record<string, unknown>) => h('a', p) }));

import { DataTable, RowLink } from '../src/components/ui';
import { ROW_LINK_STRETCH } from '../src/components/ui/Table';
import { enhancePhoneTables } from '../src/components/ui/phone-table-cards';
import { NameLink } from '../src/app/inventory/ui';

const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = resolve(here, '..', 'src');
const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : n.endsWith('.tsx') ? [join(dir, n)] : []));
const files = walk(srcRoot).map((f) => ({ rel: relative(srcRoot, f).split(sep).join('/'), ast: ts.createSourceFile(f, readFileSync(f, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX) }));

function each(node: ts.Node, visit: (n: ts.Node) => void): void {
  visit(node);
  node.forEachChild((c) => each(c, visit));
}
const tagOf = (n: ts.Node): string => (ts.isJsxElement(n) ? n.openingElement.tagName.getText() : ts.isJsxSelfClosingElement(n) ? n.tagName.getText() : '');
const attrOf = (n: ts.JsxElement, name: string) => n.openingElement.attributes.properties.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText() === name);
const LINKS = new Set(['a', 'Link', 'RowLink', 'NameLink']);
const OPEN_WORDS = /^(open|show|view|details|manage)( (record|why|order|details))?$/i;
const textOf = (n: ts.JsxElement) => n.children.map((c) => (ts.isJsxText(c) ? c.text : '')).join(' ').replace(/\s+/g, ' ').trim();

/** The single element a cell draws, seen through parentheses, `cond ? x : null` and `cond && x`. */
function onlyChild(n: ts.Node): ts.Node {
  if (ts.isParenthesizedExpression(n)) return onlyChild(n.expression);
  if (ts.isConditionalExpression(n)) return onlyChild(n.whenTrue);
  if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return onlyChild(n.right);
  if (ts.isJsxExpression(n) && n.expression) return onlyChild(n.expression);
  return n;
}

describe('T-786 no column or button exists only to say Open', () => {
  it('no table cell or DataTable column holds nothing but a link saying Open, Show, View, Details or Manage [kills: the Open column back]', () => {
    const bad: string[] = [];
    for (const { rel, ast } of files) {
      each(ast, (n) => {
        let inner: ts.Node | undefined;
        if (ts.isJsxElement(n) && ['td', 'Td', 'NumTd'].includes(tagOf(n))) {
          const kids = n.children.filter((c) => !(ts.isJsxText(c) && c.text.trim() === ''));
          if (kids.length === 1) inner = onlyChild(kids[0]!);
        } else if (ts.isPropertyAssignment(n) && n.name.getText() === 'cell' && ts.isArrowFunction(n.initializer)) inner = onlyChild(n.initializer.body);
        if (!inner) return;
        if (tagOf(inner) === 'OpenLink') bad.push(`${rel}: OpenLink`);
        if (ts.isJsxElement(inner) && LINKS.has(tagOf(inner)) && OPEN_WORDS.test(textOf(inner))) bad.push(`${rel}: "${textOf(inner)}"`);
      });
    }
    expect(bad).toEqual([]);
  });
});

describe('T-786 the row link sits in the card title column', () => {
  it('a Table with a configured card.title has its RowLink in that column [kills: the link moved out of the title]', () => {
    const bad: string[] = [];
    let checked = 0;
    for (const { rel, ast } of files) {
      const consts = new Map<string, ts.Expression>();
      each(ast, (n) => {
        // only a JSX fragment held in a const (`const cells = (<>...</>)`) is followed.
        if (ts.isVariableDeclaration(n) && n.initializer && ts.isIdentifier(n.name) && ts.isJsxFragment(onlyChild(n.initializer))) consts.set(n.name.text, onlyChild(n.initializer) as ts.Expression);
      });
      each(ast, (table) => {
        if (!ts.isJsxElement(table) || tagOf(table) !== 'Table') return;
        const card = attrOf(table, 'card')?.initializer;
        const object = card && ts.isJsxExpression(card) && card.expression && ts.isObjectLiteralExpression(card.expression) ? card.expression : undefined;
        const titleProp = object?.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText() === 'title');
        if (!titleProp || !ts.isStringLiteral(titleProp.initializer)) return;
        const title = titleProp.initializer.text.toLowerCase();
        const headers: string[] = [];
        each(table, (n) => {
          if (ts.isJsxElement(n) && ['th', 'Th'].includes(tagOf(n))) headers.push(textOf(n).toLowerCase());
          else if (ts.isJsxSelfClosingElement(n) && ['th', 'Th'].includes(tagOf(n))) headers.push('');
        });
        // rows drawn by a component declared in the same file (`<RosterRow />`) count too
        const local = new Map<string, ts.Node>();
        each(ast, (n) => { if (ts.isFunctionDeclaration(n) && n.name && n.body) local.set(n.name.text, n.body); });
        const scopes: ts.Node[] = [table];
        each(table, (n) => { const body = local.get(tagOf(n)); if (body) scopes.push(body); });
        for (const scope of scopes) each(scope, (row) => {
          if (!ts.isJsxElement(row) || !['tr', 'LinkRow'].includes(tagOf(row))) return;
          const cells: ts.Node[] = [];
          const collect = (n: ts.Node) => {
            if (['td', 'Td', 'NumTd'].includes(tagOf(n))) { cells.push(n); return; }
            if (ts.isIdentifier(n) && consts.has(n.text)) { collect(consts.get(n.text)!); return; }
            n.forEachChild(collect);
          };
          row.children.forEach(collect);
          cells.forEach((cell, i) => {
            let linked = false;
            each(cell, (n) => { if (tagOf(n) === 'RowLink') linked = true; });
            if (!linked) return;
            checked++;
            if (headers[i] !== title) bad.push(`${rel}: card title "${title}", RowLink in column "${headers[i] ?? i}"`);
          });
        });
      });
    }
    expect(bad).toEqual([]);
    expect(checked).toBeGreaterThan(5);
  });
});

const card = (cells: string, head = '<th>Date</th><th>Supplier</th><th>Number</th>') => {
  const root = document.createElement('main');
  root.innerHTML = `<table><thead><tr>${head}</tr></thead><tbody><tr>${cells}</tr></tbody></table>`;
  document.body.replaceChildren(root);
  enhancePhoneTables(root);
  return root;
};

describe('T-786 phone card', () => {
  it('with no configured title, the cell that holds the row link is the title [kills: the link hidden behind More details]', () => {
    const root = card('<td>1 Dec</td><td>Rice Co</td><td><a href="/i/1" data-row-link="">INV-1</a></td>');
    expect(root.querySelector('[data-card-slot="title"]')?.textContent).toBe('INV-1');
  });
  it('an action cell holding the row link (Settle) stays an action, not the title [kills: a card titled Settle]', () => {
    const root = card('<td>1 Dec</td><td>GrabFood</td><td data-card-action=""><a href="/s/1" data-row-link="">Settle</a></td>', '<th>Day</th><th>Channel</th><th></th>');
    expect(root.querySelector('[data-card-slot="title"]')?.textContent).toBe('1 Dec');
  });
  it('RowLink and NameLink carry data-row-link and the one stretch class [kills: a NameLink covering only its own words]', () => {
    for (const out of [renderToStaticMarkup(h(RowLink, { href: '/x' }, 'a')), renderToStaticMarkup(h(NameLink, { href: '/x', children: 'a' }))]) {
      expect(out).toContain('data-row-link=""');
      for (const cls of ROW_LINK_STRETCH.split(' ')) expect(out.replaceAll('&#x27;', "'")).toContain(cls);
    }
  });
  it('key, extra and actions cells are lifted above the row link only when they hold another control [kills: a figure that does not answer a tap]', () => {
    const css = readFileSync(join(srcRoot, 'app', 'globals.css'), 'utf8');
    const rule = /\n\s*(\[data-phone-table-root\] :is\(\[data-card-slot="key"\][^{]*)\{ position: relative; z-index: 10; \}/.exec(css);
    expect(rule, 'the conditional lift rule').not.toBeNull();
    const root = document.createElement('div');
    root.setAttribute('data-phone-table-root', '');
    root.innerHTML = '<table><tbody><tr><td data-card-slot="key">₱1</td><td data-card-slot="extra"><a href="/r" data-row-link="">x</a></td><td data-card-slot="actions"><input type="hidden"></td><td data-card-slot="key"><button>b</button></td><td data-card-slot="extra"><a href="/other">y</a></td></tr></tbody></table>';
    document.body.replaceChildren(root);
    // happy-dom cannot match a descendant selector inside :not(), so the RowAction exception is checked as text (the browser run proves it).
    const exception = ':not([data-row-action] *)';
    expect(rule![1], 'a control inside a RowAction lifts itself, not the cell').toContain(exception);
    const lifted = [...root.querySelectorAll('td')].map((td) => td.matches(rule![1]!.trim().replace(exception, '')));
    expect(lifted).toEqual([false, false, false, true, true]);
    for (const slot of ['key', 'extra', 'actions']) expect(css).not.toMatch(new RegExp(`data-card-slot="${slot}"\\]\\s*\\{[^}]*z-index`));
  });
});

describe('T-786 DataTable rows', () => {
  it('the data row is relative, so the stretched name link covers that row and no other [kills: relative off the PagedTable row]', () => {
    const out = renderToStaticMarkup(
      h(DataTable<{ id: string }>, { label: 't', rows: [{ id: '1' }, { id: '2' }], rowKey: (r) => r.id, emptyWords: 'none', columns: [{ key: 'n', header: 'Name', cell: (r) => h(NameLink, { href: `/r/${r.id}`, children: r.id }) }] }),
    );
    const root = document.createElement('div');
    root.innerHTML = out;
    const rows = [...root.querySelectorAll('tbody tr[data-phone-row]')];
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row.classList.contains('relative')).toBe(true);
  });
});
