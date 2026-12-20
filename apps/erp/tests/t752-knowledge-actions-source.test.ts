import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * T-752 - the Knowledge section's server actions never put a document's text (or anything typed) in a redirect address or a flash. Source-shape guard: the text is read once, handed straight
 * to the domain function, and every redirect carries only a fixed sentence or `errorMessage(err)` (the domain's own sentence, which never echoes the text: tested in the domain suite).
 */
const SRC = readFileSync(join(__dirname, '..', 'src', 'app', 'settings', 'ai-hub', 'actions.ts'), 'utf8');
const SECTION = readFileSync(join(__dirname, '..', 'src', 'app', 'settings', 'ai-hub', 'KnowledgeSection.tsx'), 'utf8');

function bodyOf(name: string): string {
  const start = SRC.indexOf(`export async function ${name}(`);
  expect(start, `${name} exists`).toBeGreaterThan(-1);
  const next = SRC.indexOf('\nexport async function ', start + 10);
  return SRC.slice(start, next === -1 ? undefined : next);
}
const redirects = (fn: string): string[] => [...fn.matchAll(/redirectWithFlash\(([^;]*)\);/g)].map((m) => m[1]!);

describe('T-752 the Knowledge actions keep the text out of every address and message', () => {
  for (const name of ['saveKnowledgeAction', 'approveKnowledgeAction', 'retireKnowledgeAction']) {
    it(`${name}: every redirect is a fixed sentence or the domain's own error sentence; none reads the form`, () => {
      const fn = bodyOf(name);
      const all = redirects(fn);
      expect(all.length).toBeGreaterThanOrEqual(2);
      for (const args of all) {
        expect(args, `${name}: ${args}`).not.toMatch(/\bfd\b|formData|body|title|\.get\(|keepTyping|typed/);
        expect(args).toMatch(/^ROUTE, \{\}, \{ (error: errorMessage\(err\)|ok: ('[^'`$]*'|retired \? '[^'`$]*' : '[^'`$]*')) \}\)?$/);
      }
    });
  }

  it("the text is read once, inside the call to the domain function, and nowhere else in the file", () => {
    expect([...SRC.matchAll(/get\('body'\)/g)].length).toBe(1);
    const save = bodyOf('saveKnowledgeAction');
    expect(save.indexOf("get('body')")).toBeGreaterThan(save.indexOf('saveKnowledgeDraft('));
    expect(save).not.toMatch(/keepTyping|typedFor|cookies\(|headers\(/);
  });

  it('the screen opens a row by its id only: a GET form with one hidden id; the only links are the fixed Add and Cancel', () => {
    expect(SECTION).toContain('<input type="hidden" name="knowledge" value={id} />');
    expect([...SECTION.matchAll(/href=/g)].length).toBe(2);
    expect(SECTION).not.toMatch(/searchParams|useSearchParams|router\.(push|replace)/);
    expect(SECTION).toContain('Do not paste personal data (names with pay, ID numbers, phone numbers).');
  });
});
