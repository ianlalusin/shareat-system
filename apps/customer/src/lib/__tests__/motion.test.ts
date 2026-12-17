import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MOTION, MOTION_MAX_MS, MOTION_MIN_MS, stagger } from '../motion';

/**
 * T-731 rule 7 - the motion kit respects `prefers-reduced-motion` and the plan's limits. Read from the real stylesheet, so a rule moved out of the gate, a slow animation or a layout
 * property in a keyframe makes this fail. MUTANT INDEX: a .motion-* rule outside the media query; a duration under 150 or over 300 ms; a non-ease-out curve; a keyframe animating width/height/top/left/margin.
 */
const css = readFileSync(join(__dirname, '..', '..', 'app', 'globals.css'), 'utf8');

/** The text inside the `@media (prefers-reduced-motion: no-preference) { ... }` block that follows T-731's marker (T-723's own kit sits above it). */
function gatedBlock(): string {
  const at = css.indexOf('@media (prefers-reduced-motion: no-preference)', css.indexOf('T-731 - the motion kit'));
  expect(at, 'the reduced-motion gate exists').toBeGreaterThan(-1);
  const open = css.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++;
    if (css[i] === '}' && --depth === 0) return css.slice(open + 1, i);
  }
  throw new Error('unbalanced media block');
}

describe('T-731 motion kit', () => {
  it('every kit class is defined only inside the reduced-motion gate [kills: an animation that ignores the setting]', () => {
    const gated = gatedBlock();
    const outside = css.replace(gated, '');
    for (const cls of Object.values(MOTION)) {
      expect(gated, cls).toContain(`.${cls} {`);
      expect(outside, `${cls} must not be defined outside the gate`).not.toContain(`.${cls}`);
    }
    expect(Object.keys(MOTION).length).toBe(6); // T-738 S1: 4 -> 6 (shake, bump)
  });

  it('each animation runs 150-300 ms with ease-out [kills: slow or bouncy motion]', () => {
    const rules = [...gatedBlock().matchAll(/animation:\s*([\w-]+)\s+(\d+)ms\s+([\w-]+)/g)];
    expect(rules.length).toBe(Object.keys(MOTION).length);
    for (const [, name, ms, curve] of rules) {
      expect(Number(ms), name).toBeGreaterThanOrEqual(MOTION_MIN_MS);
      expect(Number(ms), name).toBeLessThanOrEqual(MOTION_MAX_MS);
      expect(curve, name).toBe('ease-out');
    }
  });

  it('keyframes animate transform and opacity only [kills: layout-thrashing motion]', () => {
    // T-731's own keyframes only: the ones after its marker (T-723's kit above is pinned by motion-kit.test.ts).
    const mine = css.slice(css.indexOf('T-731 - the motion kit'));
    const frames = [...mine.matchAll(/@keyframes motion-[\w-]+\s*\{([\s\S]*?)\n\}/g)];
    expect(frames.length).toBe(Object.keys(MOTION).length);
    for (const [all, body] of frames) {
      const props = [...(body ?? '').matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1]);
      for (const p of props) expect(['transform', 'opacity'], `${all.split('{')[0]} uses ${p}`).toContain(p);
    }
  });

  it('stagger is a capped, stepped delay [kills: a long list that crawls]', () => {
    expect(stagger(0).animationDelay).toBe('0ms');
    expect(stagger(2).animationDelay).toBe('80ms');
    expect(stagger(99).animationDelay).toBe('200ms');
    expect(stagger(-3).animationDelay).toBe('0ms');
  });
});
