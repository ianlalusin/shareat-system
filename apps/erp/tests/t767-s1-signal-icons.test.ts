/**
 * T-767 S1 - SignalIcon, SignalTip (HelpTip is its 'help' kind), SignalCount. Each case names what breaks it.
 * Long-press in TooltipLayer needs a real pointer/timer DOM, so it is not unit-tested here (rendered check on BIBO).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HelpTip } from '../src/components/ui/HelpTip';
import { SIGNAL_KINDS, SIGNAL_NAMES, SignalIcon, type SignalKind } from '../src/components/ui/SignalIcon';
import { SignalCount } from '../src/components/ui/SignalCount';
import { SignalTip } from '../src/components/ui/SignalTip';

const ui = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'components', 'ui');
const html = (el: unknown) => renderToStaticMarkup(el as never);

describe('SignalIcon', () => {
  it('has the 8 kinds', () => expect([...SIGNAL_KINDS].sort()).toEqual(['done', 'error', 'help', 'locked', 'note', 'offline', 'waiting', 'warning']));
  it.each([...SIGNAL_KINDS])('%s: an svg named by its label, or hidden without one', (kind: SignalKind) => {
    const named = html(createElement(SignalIcon, { kind, label: SIGNAL_NAMES[kind] }));
    expect(named).toMatch(/^<svg /);
    expect(named).toContain(`role="img" aria-label="${SIGNAL_NAMES[kind]}"`);
    const bare = html(createElement(SignalIcon, { kind }));
    expect(bare).toContain('aria-hidden="true"');
    expect(bare).not.toContain('aria-label');
  });
  it('draws at the size asked', () => expect(html(createElement(SignalIcon, { kind: 'note', size: 24 }))).toContain('width="24" height="24"'));
  it('uses tokens only: no raw hex in the icon or the tip', () => {
    for (const f of ['SignalIcon.tsx', 'SignalTip.tsx', 'SignalCount.tsx']) expect(readFileSync(path.join(ui, f), 'utf8'), f).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
  it('is server-safe: no client directive or hooks', () => {
    const src = readFileSync(path.join(ui, 'SignalIcon.tsx'), 'utf8');
    expect(src).not.toMatch(/use client|\buse[A-Z]\w*\s*\(/);
  });
});

describe('SignalTip', () => {
  const tip = html(createElement(SignalTip, { kind: 'warning', label: 'Amount', children: 'The long reason.' }));
  it('is a button named "<Kind>: <label>"', () => expect(tip).toContain('aria-label="Warning: Amount"'));
  it('points aria-describedby at an element that holds the text', () => {
    const id = /aria-describedby="([^"]+)"/.exec(tip)![1]!;
    expect(tip).toMatch(new RegExp(`<span id="${id.replace(/[:]/g, '\\$&')}" role="tooltip"[^>]*hidden[^>]*>The long reason\\.</span>`));
  });
  it('without a label the name is just the kind', () => expect(html(createElement(SignalTip, { kind: 'locked', children: 'x' }))).toContain('aria-label="Locked"'));
  it('defaults to help', () => expect(html(createElement(SignalTip, { children: 'x' }))).toContain('aria-label="Help"'));
});

describe('HelpTip (now SignalTip kind="help")', () => {
  it('keeps the old accessible names exactly', () => {
    expect(html(createElement(HelpTip, { label: 'Coverage months', children: 'x' }))).toContain('aria-label="Help: Coverage months"');
    expect(html(createElement(HelpTip, { children: 'x' }))).toContain('aria-label="Help"');
  });
});

describe('SignalCount', () => {
  const chip = html(createElement(SignalCount, { kind: 'warning', count: 2, what: 'requests out over 7 days', children: createElement('p', null, 'inside') }));
  const face = /<button[^>]*>(.*?)<\/button>/s.exec(chip)![1]!;
  it('shows only the icon and the number', () => expect(face.replace(/<svg.*?<\/svg>/s, '').replace(/<[^>]+>/g, '')).toBe('2'));
  it('carries the words as name and tip', () => {
    expect(chip).toContain('aria-label="2 requests out over 7 days"');
    expect(chip).toContain('data-tip="2 requests out over 7 days"');
  });
  // T-767 render fix: the chip was a <details> (opening pushed the page 28px, no Esc / outside click). It is now a button with an overlay list.
  it('keeps its card inside a closed overlay, not a <details>', () => {
    expect(chip).toMatch(/^<span[^>]*data-signal-count="warning"/);
    expect(chip).not.toContain('<details');
    expect(chip).toMatch(/aria-expanded="false"/);
    expect(chip).toMatch(/<div[^>]*hidden=""[^>]*>.*inside/s);
  });
});
