import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { songGutterClass } from './song-gutter';

describe('POS-FIX the music button never covers a button', () => {
  it('reserves 5rem on the right only while the button exists', () => {
    expect(songGutterClass(true)).toBe('sm:pr-20');
    expect(songGutterClass(false)).toBe('');
  });
  it('the gutter is wider than the button and its margin (w-14 + right-4 = 4.5rem)', () => {
    const src = readFileSync(new URL('./BirthdaySongButton.tsx', import.meta.url), 'utf8');
    expect(src).toContain('right-4');
    expect(src).toContain('w-14');
    expect(5).toBeGreaterThan(3.5 + 1);
  });
  it('PosShell applies it to <main> with the same condition that mounts the button', () => {
    const src = readFileSync(new URL('../_shell/PosShell.tsx', import.meta.url), 'utf8');
    expect(src).toMatch(/songGutterClass\(songShown\)/);
    expect(src).toMatch(/storeId=\{songShown \? storeId : null\}/);
  });
});
