import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AnswerText } from '../src/components/ask-erp/AnswerText';

const html = (text: string) => renderToStaticMarkup(h('p', null, h(AnswerText, { text }))).replace(/<\/?span>/g, '');

describe('Ask ERP answer text', () => {
  it('shows bold, headings and bullets instead of their marks [kills: stars on the screen]', () => {
    expect(html('Yes, **7 open** ones:\n\n## Serious\n- **Usage missing** in Lipa\n* second')).toBe(
      '<p>Yes, <strong>7 open</strong> ones:\n\n<strong>Serious</strong>\n• <strong>Usage missing</strong> in Lipa\n• second</p>',
    );
  });
  it('leaves other text alone and never makes HTML of it [kills: a minus sign or a tag changed]', () => {
    expect(html('-500.00 loss, 2 * 3, 5 ** 2')).toBe('<p>-500.00 loss, 2 * 3, 5 ** 2</p>');
    expect(html('**<img src=x>**')).toBe('<p><strong>&lt;img src=x&gt;</strong></p>');
  });
});
