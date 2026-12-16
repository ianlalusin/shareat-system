/**
 * T-663 R6 guard 2: every `catch` arm / `.catch(` that follows an awaited `*Action(` call in a `.tsx` under apps/erp/src/{app,components} calls `actionFailureSentence`.
 * A catch that writes its own sentence is how "Check the internet" ended up on crashes, expired pages and deadlocks. Baseline 0.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(__dirname, '../src');

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.tsx$/.test(e.name) && !/\.test\.tsx$/.test(e.name)) out.push(p);
  }
  return out;
}
/** Index of the bracket that closes the one at `at` (forward) / opens the one at `at` (backward). Strings holding a bare bracket are not handled: none exist in the scanned arms. */
function matchFwd(s: string, at: number, open: string, close: string): number {
  let depth = 0;
  for (let i = at; i < s.length; i++) {
    if (s[i] === open) depth++;
    else if (s[i] === close && --depth === 0) return i;
  }
  return -1;
}
function matchBack(s: string, at: number, open: string, close: string): number {
  let depth = 0;
  for (let i = at; i >= 0; i--) {
    if (s[i] === close) depth++;
    else if (s[i] === open && --depth === 0) return i;
  }
  return -1;
}

/** `file:line` of every catch arm after an awaited `*Action(` that does not call the helper. Exported for the self-test below. */
export function unhelpedCatches(file: string, s: string): string[] {
  const hits: string[] = [];
  const lineOf = (i: number) => `${file}:${s.slice(0, i).split('\n').length}`;
  for (const m of s.matchAll(/\bcatch\b\s*(\([^)]*\))?\s*\{/g)) {
    const before = s.lastIndexOf('}', m.index);
    if (before < 0 || s.slice(before + 1, m.index).trim() !== '') continue; // not a try/catch arm
    const tryBody = s.slice(matchBack(s, before, '{', '}'), before);
    if (!/\bawait\b[^;]*?Action\)?\s*\(/.test(tryBody)) continue;
    const open = m.index + m[0].length - 1;
    if (!s.slice(open, matchFwd(s, open, '{', '}')).includes('actionFailureSentence')) hits.push(lineOf(m.index));
  }
  for (const m of s.matchAll(/\.catch\(/g)) {
    // Walk back along the promise chain (`x(...).then(...).catch(`) looking for an `*Action(` call.
    let i = m.index;
    let afterAction = false;
    for (let hop = 0; hop < 8 && !afterAction; hop++) {
      while (i > 0 && /\s/.test(s[i - 1]!)) i--;
      if (s[i - 1] !== ')') break;
      const open = matchBack(s, i - 1, '(', ')');
      const head = s.slice(Math.max(0, open - 80), open);
      if (/Action\)?\s*$/.test(head)) afterAction = true;
      else if (/\.(then|finally)\s*$/.test(head)) i = open - (head.length - head.search(/\s*\.(then|finally)\s*$/));
      else break;
    }
    if (!afterAction) continue;
    const open = m.index + m[0].length - 1;
    if (!s.slice(open, matchFwd(s, open, '(', ')')).includes('actionFailureSentence')) hits.push(lineOf(m.index));
  }
  return hits;
}

describe('T-663 every catch after a server action uses the one failure sentence', () => {
  it('no screen writes its own sentence in a catch after an awaited *Action( [kills: a catch arm with its own NO_CONNECTION]', () => {
    const offenders = [SRC + '/app', SRC + '/components'].flatMap((d) => walk(d)).flatMap((f) => unhelpedCatches(path.relative(SRC, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('the scanner sees a bare catch and a .catch( (the guard is not vacuous)', () => {
    const bare = "async function f() {\n  try {\n    const r = await saveAction({});\n  } catch {\n    setProblem('x');\n  }\n}";
    const chained = "void loadAction({})\n  .then((r) => {\n    if (r) go();\n  })\n  .catch(() => setProblem('x'));";
    const ok = "try {\n  await saveAction({});\n} catch (err) {\n  setProblem(actionFailureSentence(err));\n}";
    expect(unhelpedCatches('a.tsx', bare)).toEqual(['a.tsx:4']);
    expect(unhelpedCatches('a.tsx', chained)).toHaveLength(1);
    expect(unhelpedCatches('a.tsx', ok)).toEqual([]);
  });
});
