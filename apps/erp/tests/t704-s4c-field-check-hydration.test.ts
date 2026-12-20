// @vitest-environment happy-dom
/**
 * T-704 S4 c - a field that streams in AFTER its form is already checking must attach to its server HTML without a mismatch.
 * The server draws no check line (the form is inactive on the server); a part that arrives late is attached when the form is already
 * active, so `FieldCheck` must draw nothing on that first pass and add its line on the next. Red before the fix: React reported
 * a recoverable hydration error (production: "Minified React error #418", args HTML) when /settings/pos-link's old-POS parts arrived.
 */
import { describe, expect, it } from 'vitest';
import { act, createElement as h } from 'react';
import { renderToString } from 'react-dom/server';
import { hydrateRoot } from 'react-dom/client';
import { CheckContext } from '../src/components/forms/context';
import { FieldCheck } from '../src/components/forms/FieldCheck';
import type { CheckCtx } from '../src/components/forms/check-state';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const rule = { name: 'posStoreId', label: 'POS store id' } as never;
const active = {
  active: true,
  blocked: false,
  summary: null,
  failing: [],
  blockers: new Map(),
  warnings: new Map(),
  values: {},
  setVerdict: () => undefined,
  track: () => () => undefined,
  result: () => ({ ok: true, progress: '' }),
  touched: () => false,
  applies: () => true,
  inBand: false,
  registerBand: () => () => undefined,
  setSubmitWord: () => undefined,
} as unknown as CheckCtx;

const field = (ctx: CheckCtx | null) =>
  h(CheckContext.Provider, { value: ctx }, h('div', null, h('label', null, h('input', { name: 'posStoreId' })), h(FieldCheck, { rule })));

describe('T-704 S4 c - FieldCheck attaches to server HTML', () => {
  it('a field renders no line on the first pass, even in an active form', () => {
    expect(renderToString(field(active))).not.toContain('<p');
  });

  it('hydrating that HTML into an active form reports no mismatch, then the line appears', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    host.innerHTML = renderToString(field({ ...active, active: false })); // what the server really drew: the form is inactive there
    const errors: unknown[] = [];
    await act(async () => {
      hydrateRoot(host, field(active), { onRecoverableError: (e) => errors.push(e) });
    });
    expect(errors).toEqual([]);
    expect(host.querySelector('p')).not.toBeNull();
    host.remove();
  });
});
