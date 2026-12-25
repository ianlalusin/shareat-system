// @vitest-environment happy-dom
/**
 * T-782: a window with two or three forms sends only the one submitted, so a refusal used to lose what was typed in the others (the Reject reason, the defer note).
 * KeepSiblingForms adds them under an `__also_` prefix that no action reads; keepTyping takes them when the sent form has no such field.
 * happy-dom fires no `formdata` event, so it is dispatched here the way a browser dispatches it.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';

import { KeepSiblingForms } from '../src/components/forms/KeepSiblingForms';
import { defineTypedForm, keepTyping } from '../src/lib/keep-typing';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mounted: Array<() => void> = [];
afterEach(async () => {
  for (const stop of mounted.splice(0)) await act(async () => stop());
  document.body.replaceChildren();
});

async function twoForms() {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      h(
        KeepSiblingForms,
        null,
        h('form', { id: 'approve' }, h('input', { type: 'hidden', name: 'requestId', defaultValue: 'r1' }), h('input', { name: 'baseUnit', defaultValue: 'g' })),
        h(
          'form',
          { id: 'reject' },
          h('input', { type: 'hidden', name: 'requestId', defaultValue: 'r1' }),
          h('input', { type: 'hidden', name: '$ACTION_ID', defaultValue: 'x' }),
          h('input', { name: 'note', defaultValue: 'Already stocked' }),
          h('input', { type: 'checkbox', name: 'flag' }),
          h('button', { type: 'submit', name: 'go', value: '1' }, 'Reject'),
        ),
      ),
    ),
  );
  mounted.push(() => root.unmount());
  return host;
}

/** What the browser does inside `new FormData(form)`. */
function submitted(host: HTMLElement, id: string): FormData {
  const form = host.querySelector<HTMLFormElement>(`#${id}`)!;
  const data = new FormData();
  for (const el of Array.from(form.querySelectorAll('input'))) if (el.type !== 'checkbox' || el.checked) data.append(el.name, el.value);
  const event = Object.assign(new Event('formdata', { bubbles: true }), { formData: data });
  form.dispatchEvent(event);
  return data;
}

const DEF = defineTypedForm({ form: 't782.decision', fields: ['requestId', 'baseUnit', 'note', 'flag'] });

describe('KeepSiblingForms', () => {
  it('sends the other form\'s values under __also_, never under their own names [kills: a Reject reason recorded as an approval note]', async () => {
    const data = submitted(await twoForms(), 'approve');
    expect(data.get('__also_note')).toBe('Already stocked');
    expect(data.has('note')).toBe(false);
    expect([...data.keys()].filter((k) => k.includes('$') || k.endsWith('go') || k.endsWith('flag'))).toEqual([]);
  });

  it('a refusal keeps both forms\' typing', async () => {
    const data = submitted(await twoForms(), 'approve');
    expect(keepTyping(data, DEF, 'r1', { actorId: 'me' })?.fields).toEqual({ requestId: 'r1', baseUnit: 'g', note: 'Already stocked' });
  });

  it('the sent form wins over a sibling of the same name, and an unlisted sibling field is not kept', () => {
    const fd = new FormData();
    fd.set('note', 'mine');
    fd.set('__also_note', 'theirs');
    fd.set('__also_other', 'x');
    expect(keepTyping(fd, DEF, 'r1', { actorId: 'me' })?.fields).toEqual({ note: 'mine' });
  });

  it('a credential name is never kept through the prefix', () => {
    const fd = new FormData();
    fd.set('note', 'n');
    fd.set('__also_pin', '123456');
    expect(keepTyping(fd, DEF, 'r1', { actorId: 'me' })?.fields).toEqual({ note: 'n' });
  });
});

describe('every Decide window with more than one form is wrapped', () => {
  const app = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'app');
  it('items: the collapsed section that holds the window opens on a refusal [kills: the window reopens with no size, and the page is stuck behind it]', () => {
    const src = readFileSync(join(app, 'items/page.tsx'), 'utf8');
    const tag = src.slice(src.lastIndexOf('<details', src.indexOf('Review and approvals')), src.indexOf('Review and approvals'));
    expect(tag).toContain('open={requests.some((r) => typedFor(sp, ITEM_REQUEST_DECISION, r.id, actor.personId) !== null)}');
  });

  it.each(['items/page.tsx', 'commissary/discrepancies/page.tsx', 'menu/requests/page.tsx', 'attendance/leave/page.tsx'])('%s', (file) => {
    const src = readFileSync(join(app, file), 'utf8');
    const from = src.indexOf('<KeepSiblingForms');
    const window = src.slice(from, src.indexOf('</KeepSiblingForms>', from));
    expect(from).toBeGreaterThan(src.indexOf('trigger="Decide"') - 1);
    expect([...window.matchAll(/<\/(form|CheckedForm)>/g)].length).toBeGreaterThanOrEqual(2);
  });
});
