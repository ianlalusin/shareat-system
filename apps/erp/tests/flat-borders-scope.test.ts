/**
 * 15 Dec borders pilot (Ian) - the flat-box rule is scoped to the ERP workspace and can never reach the POS (Ian: POS copies v1 exactly, borders included).
 * Static: reads globals.css and the shell sources; no render.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = join(import.meta.dirname, '..', 'src');
const css = readFileSync(join(src, 'app/globals.css'), 'utf8');
const start = css.indexOf('/* Ian 15 Dec (borders pilot)');

function walk(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(n)) out.push(p);
  }
  return out;
}

describe('flat borders are ERP-workspace only', () => {
  it('every selector of the flat block starts with .erp-workspace', () => {
    expect(start).toBeGreaterThan(0);
    const block = css.slice(start).replace(/\/\*[\s\S]*?\*\//g, '');
    const selectors = [...block.matchAll(/^([^{}@\n][^{}]*)\{/gm)].map((m) => m[1]!.trim()).filter((s) => s !== ':root');
    expect(selectors.length).toBeGreaterThanOrEqual(4);
    for (const s of selectors) expect(s, s).toMatch(/^\.erp-workspace[\s\[]/);
  });

  it('the POS tree never carries the workspace class, so its borders stay', () => {
    for (const f of walk(join(src, 'app/pos'))) expect(readFileSync(f, 'utf8'), f).not.toContain('erp-workspace');
  });

  it('only AppShell renders .erp-workspace, and AppShell returns bare children for the kiosk/POS and signed-out pages', () => {
    const users = walk(src).filter((f) => /className=.*erp-workspace/.test(readFileSync(f, 'utf8')));
    expect(users.map((f) => f.slice(src.length + 1).replace(/\\/g, '/'))).toEqual(['components/shell/AppShell.tsx']);
    expect(readFileSync(join(src, 'components/shell/AppShell.tsx'), 'utf8')).toMatch(/headerList\.has\(KIOSK_HEADER\)\) return <>\{children\}<\/>/);
  });

  it('a /pos page keeps its border classes (the POS shell header still draws its frame)', () => {
    expect(readFileSync(join(src, 'app/pos/_shell/PosShell.tsx'), 'utf8')).toContain('border-b border-surface-border');
  });

  it('tables are squared inside the workspace (wrapper, its parent div, and the table itself)', () => {
    const css = readFileSync(join(src, 'app/globals.css'), 'utf8');
    expect(css).toMatch(/\.erp-workspace :is\(\[data-table-wrap\], div:has\(> table\), section:has\(> table\), table\) \{ border-radius: 0; \}/);
  });
});
