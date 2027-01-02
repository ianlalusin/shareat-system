import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { TILES } from '../src/app/dashboard/tiles';
import { AI_SETTINGS_EDIT } from '../src/app/settings/ai-hub/typed-forms';

/** T-807 S6 screen guards (source-level; the page is an async server component that needs a session). docs/tasks/807-ai-model-auto-detect.md. */
const app = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'app');
const read = (f: string) => readFileSync(resolve(app, 'settings', 'ai-hub', f), 'utf8');
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => (l.includes('//') ? l.slice(0, l.indexOf('//')) : l)).join('\n');

describe('T-807 /settings/ai-hub', () => {
  const page = code(read('page.tsx'));
  const actions = code(read('actions.ts'));

  it('has "Check now" beside the fallback order, with "Last checked" [kills: no way to look now]', () => {
    expect(page).toContain('action={checkModelsAction}');
    expect(page).toContain('Check now');
    expect(page).toContain('Last checked');
    expect(actions).toContain('No new models.');
    expect(actions).toContain('could not be checked');
  });

  it('"Not in use" is the shared table (cards on a phone): Model, Price, Last test, and the two buttons; retired ones are left out [kills: a retired model on offer]', () => {
    const idle = page.slice(page.indexOf('Not in use'));
    expect(page).toContain('<DataTable');
    for (const header of ["header: 'Model'", "header: 'Price'", "header: 'Last test'"]) expect(idle).toContain(header);
    expect(idle).toContain('testModelAction');
    expect(idle).toContain('activateModelAction');
    expect(page).toContain('!m.retired');
    expect(page).toContain('label="New"');
  });

  it('says older models are not shown, only when some were left out [kills: a shortened list that does not say so]', () => {
    expect(page).toContain('view.olderHidden &&');
    expect(page).toContain('Older models are not shown.');
  });

  it('every model shows its price with an Edit that opens the shared dialog, and says when one is needed [kills: a price nobody can type]', () => {
    const editor = code(read('PriceEditor.tsx'));
    expect(editor).toContain('FormModal');
    expect(editor).toContain('savePriceAction');
    expect(editor).toContain('Edit');
    expect(editor).toContain('Price needed');
    expect(editor).toContain('until you type it');
    for (const screen of [code(read('FallbackOrder.tsx')), page]) {
      expect(screen).toContain('<PriceLine');
      expect(screen).toContain('<PriceEdit');
    }
  });

  it('a replaced model and a retired one say so; the limits have the "Replace retired models" switch [kills: a silent swap]', () => {
    const order = code(read('FallbackOrder.tsx'));
    expect(order).toContain('Replaced');
    expect(order).toContain('label="Retired"');
    expect(page).toContain('Replace retired models');
    expect(page).toContain('name="autoReplace"');
    expect(AI_SETTINGS_EDIT.fields).toContain('autoReplace');
    expect(actions).toContain('autoReplace');
  });

  it('Home has one tile for the hub holder only, and it opens the hub [kills: a model without a price nobody hears of]', () => {
    const tile = TILES.find((t) => t.id === 'wait-ai-models')!;
    expect(tile).toBeTruthy();
    expect(tile.needs).toEqual(['manage_ai_hub']);
    expect(tile.href).toBe('/settings/ai-hub');
    expect(tile.band).toBe('wait');
  });
});
