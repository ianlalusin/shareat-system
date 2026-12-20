import { describe, expect, it } from 'vitest';
import { chunkDocument, MAX_CHUNK_CHARS } from '../../src/ask-erp/chunk-document';

/** T-752 - the pure chunker for private documents. Every text below is made up. */
const doc = (body: string, over: Partial<{ id: string; title: string; audience: 'everyone' | 'manager' | 'owner' }> = {}) => ({ id: 'd1', title: 'Made-up manual', audience: 'manager' as const, body, ...over });
const squash = (s: string) => s.replace(/\s+/g, '');

describe('T-752 chunkDocument', () => {
  it('a heading becomes the title of the chunks under it, and is not repeated as text [kills: headings lost, or left in the text]', () => {
    const chunks = chunkDocument(doc('Opening words before any heading.\n\n# Cleaning\n\nThe blue kettle is cleaned on Tuesdays.\n\n## Closing\n\nThe green ladle is hung up at night.'));
    expect(chunks.map((c) => c.title)).toEqual(['Made-up manual', 'Made-up manual - Cleaning', 'Made-up manual - Closing']);
    expect(chunks[1]!.text).toBe('The blue kettle is cleaned on Tuesdays.');
    expect(chunks.some((c) => c.text.includes('# '))).toBe(false);
  });

  it('a short line in capitals is a heading too; a sentence in capitals with a full stop is not', () => {
    const chunks = chunkDocument(doc('OPENING CHECKLIST\n\nTurn on the made-up lamp.\n\nALWAYS WASH YOUR HANDS.'));
    expect(chunks[0]!.title).toBe('Made-up manual - OPENING CHECKLIST');
    expect(chunks[0]!.text).toContain('ALWAYS WASH YOUR HANDS.');
  });

  it('no chunk is over 1,200 characters, however the text is shaped, and nothing is dropped [kills: a missing cut; a lost tail]', () => {
    const para = (n: number) => `Made-up sentence number ${n} about the blue kettle. `.repeat(12).trim();
    const long = 'x'.repeat(5000); // no space at all: a hard cut
    const body = `# One\n\n${para(1)}\n\n${para(2)}\n\n${para(3)}\n\n# Two\n\n${long}\n\n${para(4)}\n\n${Array.from({ length: 60 }, (_, i) => para(i + 10)).join(' ')}`;
    const chunks = chunkDocument(doc(body));
    expect(chunks.length).toBeGreaterThan(5);
    for (const c of chunks) expect(c.text.length, c.id).toBeLessThanOrEqual(MAX_CHUNK_CHARS);
    const expected = squash(body.replace(/^# .*$/gm, ''));
    expect(squash(chunks.map((c) => c.text).join(''))).toBe(expected);
  });

  it('paragraphs are packed together up to the limit, in reading order, with unique ids that name the document', () => {
    const chunks = chunkDocument(doc('First made-up paragraph.\n\nSecond made-up paragraph.\n\nThird made-up paragraph.', { id: 'abc' }));
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.text).toBe('First made-up paragraph.\n\nSecond made-up paragraph.\n\nThird made-up paragraph.');
    const many = chunkDocument(doc(Array.from({ length: 40 }, (_, i) => `${'w '.repeat(150)}${i}`).join('\n\n'), { id: 'abc' }));
    expect(new Set(many.map((c) => c.id)).size).toBe(many.length);
    expect(many.every((c) => c.id.startsWith('doc:abc:'))).toBe(true);
    expect(many.every((c) => c.source === 'Made-up manual' && c.audience === 'manager')).toBe(true);
  });

  it('Windows line endings are handled, and an empty or blank body gives no chunk', () => {
    expect(chunkDocument(doc('# A\r\n\r\nText one.\r\n\r\n# B\r\n\r\nText two.')).map((c) => c.text)).toEqual(['Text one.', 'Text two.']);
    expect(chunkDocument(doc(''))).toEqual([]);
    expect(chunkDocument(doc('  \n\n  \n'))).toEqual([]);
  });
});
