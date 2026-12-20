// @vitest-environment happy-dom
/**
 * T-440 S1 c (T-704 S4 c) - the per-field helper line, as the BROWSER shows it. `FieldCheck` reads `active` through useSyncExternalStore
 * with a server snapshot of false (so a field that streams in after its form is checking attaches to its server HTML without a mismatch,
 * t704-s4c). So `renderToStaticMarkup` (server) draws no line even in an active form: t440-s1 pins that first pass. The line is a
 * CLIENT guarantee, and this file proves it where it lives: server HTML hydrated into an active form, then the line, its place outside
 * the <label>, and the control's aria-describedby pointing at it.
 */
import { describe, expect, it } from 'vitest';
import { act, createElement, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { hydrateRoot } from 'react-dom/client';
import { CheckContext, checkContextValue } from '../src/components/forms';
import { Field } from '../src/components/ui';
import { defineFieldRules } from '../../../packages/domain/src/field-rules';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const set = defineFieldRules('t440.client', { name: { label: 'The name', kind: 'text', min: 1, max: 40 } });

type State = { values: Record<string, string>; touched: Record<string, true> };
const field = (state: State, active: boolean): ReactNode =>
  createElement(
    CheckContext.Provider,
    { value: checkContextValue(set as never, { ...state, active } as never) as never },
    createElement(Field as never, { label: 'The name', rule: set.name } as never, createElement('input', { name: 'name' })),
  );

/** What the server drew (the form is inactive there), hydrated into a form that is now active; returns the host after the effects ran. */
async function hydrated(state: State): Promise<{ host: HTMLElement; errors: unknown[] }> {
  const host = document.createElement('div');
  document.body.append(host);
  host.innerHTML = renderToString(field(state, false));
  const errors: unknown[] = [];
  await act(async () => {
    hydrateRoot(host, field(state, true), { onRecoverableError: (e) => errors.push(e) });
  });
  return { host, errors };
}
const labelInner = (host: HTMLElement) => host.querySelector('label')?.innerHTML ?? '';

describe('FieldCheck line after the browser attaches (T-440 S1, kept after T-704 S4 c)', () => {
  it('active + untouched: a muted "Required" line outside the <label>, and the control is described by it', async () => {
    const { host, errors } = await hydrated({ values: { name: '' }, touched: {} });
    const p = host.querySelector('p');
    expect(errors).toEqual([]);
    expect(p?.textContent).toMatch(/^Required/);
    expect(p?.id).toBeTruthy();
    expect(labelInner(host)).not.toMatch(/Required/);
    expect(p!.compareDocumentPosition(host.querySelector('label')!) & Node.DOCUMENT_POSITION_PRECEDING, 'the line comes after the label').toBeTruthy();
    expect(host.querySelector('input')?.getAttribute('aria-describedby')).toContain(p!.id);
    host.remove();
  });

  it('active + touched + passing: "Good" with an icon, outside the label', async () => {
    const { host } = await hydrated({ values: { name: 'Ana' }, touched: { name: true } });
    const p = host.querySelector('p');
    expect(p?.textContent?.trim()).toBe('Good');
    expect(p?.querySelector('svg')).not.toBeNull();
    expect(labelInner(host)).not.toContain('Good');
    expect(host.querySelector('input')?.getAttribute('aria-describedby')).toContain(p!.id);
    host.remove();
  });

  it('active + touched + failing: the progress words, outside the label, the control marked invalid', async () => {
    const { host } = await hydrated({ values: { name: '' }, touched: { name: true } });
    const p = host.querySelector('p');
    expect(p?.textContent).toContain('Required');
    expect(labelInner(host)).not.toContain('Required');
    expect(host.textContent).not.toContain('Good');
    expect(host.querySelector('input')?.getAttribute('aria-invalid')).toBe('true');
    host.remove();
  });
});
