/**
 * Ian 16 Dec: a "Void settlement" pill in a narrow table cell wrapped its label onto two lines and became a huge circle.
 * A pill button never wraps its label; a cell that is too narrow must stack its controls instead.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const src = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'components', 'ui', 'Button.tsx'), 'utf8');

it('the shared Button keeps its label on one line', () => {
  const base = /const BASE_CLASSES = '([^']*)'/.exec(src)?.[1] ?? '';
  expect(base).toContain('rounded-full');
  expect(base).toContain('whitespace-nowrap');
});
