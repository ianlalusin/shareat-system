import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Ian 15 Dec: every customer-facing screen gets short motion. 150 to 300 ms, transform and opacity only, and none at all when the phone asks for reduced motion.
 * This reads the stylesheet itself so a slower or heavier effect cannot slip in.
 */
const css = readFileSync(join(__dirname, '../../app/globals.css'), 'utf8').replace(/\r\n/g, '\n');
const start = css.indexOf('T-723 - the customer app');
const kit = start >= 0 ? css.slice(start) : '';

describe('motion kit', () => {
  it('exists', () => {
    expect(kit).toMatch(/@keyframes motion-fade-up/);
  });

  it('every animation lasts 150 to 300 ms [kills: slow effect]', () => {
    const times = [...kit.matchAll(/animation:\s*[\w-]+\s+(\d+)ms/g)].map((m) => Number(m[1]));
    expect(times.length).toBeGreaterThanOrEqual(4);
    for (const t of times) expect(t >= 150 && t <= 300).toBe(true);
  });

  it('keyframes touch only transform and opacity [kills: layout-shifting animation]', () => {
    const frames = [...kit.matchAll(/@keyframes [\w-]+\s*\{([\s\S]*?\})\s*\}/g)].map((m) => m[1]!);
    expect(frames.length).toBeGreaterThanOrEqual(4);
    for (const f of frames) {
      const props = [...f.matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1]);
      for (const p of props) expect(['transform', 'opacity']).toContain(p);
    }
  });

  it('.motion-screen keeps no lasting transform [kills: DEF-1038, fixed children captured by <main>]', () => {
    const rule = kit.match(/\.motion-screen\s*\{([^}]*)\}/);
    expect(rule).not.toBeNull();
    expect(rule![1]).toMatch(/animation:/);
    expect(rule![1]).not.toMatch(/\b(both|forwards)\b/);
  });

  it('animations are applied only inside the no-preference media query [kills: motion for reduced-motion users]', () => {
    const outside = kit.replace(/@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*$/, '');
    expect(outside).not.toMatch(/animation:/);
    expect(kit).toMatch(/@media \(prefers-reduced-motion: no-preference\)/);
  });
});
