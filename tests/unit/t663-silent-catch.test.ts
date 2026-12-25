/**
 * T-663 R4 + R5, the server half of "stop blaming the internet":
 *  - R4: every exported Server Action in `apps/erp/src/app/pos/**\/actions.ts` ends in the house pattern (`try { ... } catch (err) { return { ok: false, error: actionErrorMessage(err, name) } }`),
 *    directly or through a file-local wrapper that does (Lobby's `atStore`, Table code's `run`). An action that can THROW past its own catch (a store lookup, a pairing read) is the real cause behind
 *    the client's "something went wrong" sentence. Baseline 0. The other `app/**\/actions.ts` must each have a `catch`, or be on a named list (result type with no error arm).
 *  - R5: no silent catch. An empty `catch {}` (or one holding only a comment) in `packages/*\/src` or an `actions.ts` is refused unless it is on the named allow-list (at most 5, each with its reason);
 *    the rest is a ratchet that only goes down.
 * Each case names the mutant it kills.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const POS = join(ROOT, 'apps/erp/src/app/pos');
const APP = join(ROOT, 'apps/erp/src/app');

/** Ratchets: lower these when a number drops; never raise one. */
const SILENT_CATCH_BASELINE = 4;

/** Other ERP actions allowed to have no `catch`: their result type has no error arm. Named, each with its reason. */
const NO_CATCH_ALLOWED: readonly { action: string; why: string }[] = [
  { action: 'apps/erp/src/app/ap/actions.ts: checkInvoiceNumberAction', why: 'a live lookup typed { matches }: no error arm; the field shows nothing when the call fails' },
  { action: 'apps/erp/src/app/items/actions.ts: suggestItemCodeAction', why: 'a live lookup typed ItemCodeSuggestion: no error arm; the field shows nothing when the call fails' },
  { action: 'apps/erp/src/app/sign-in/actions.ts: signOutAction', why: 'returns void and ends in redirect(): there is no result to put an error in' },
  { action: 'apps/erp/src/app/stockroom/actions.ts: stockroomSignOutAction', why: 'returns void; the screen catches and says what failed' },
  { action: 'apps/erp/src/app/stockroom/actions.ts: stockroomTouchAction', why: 'a tap typed boolean: a lost call is ignored by the screen and the server still ends an idle session' },
];

/** R5 allow-list: a silent catch that is the right behaviour. `comment` is a fragment of the comment inside it. At most 5. */
const SILENT_ALLOWED: readonly { file: string; comment: string; why: string }[] = [
  { file: 'packages/ai/src/privacy.ts', comment: 'not JSON after all', why: 'the text is scrubbed as plain text next; nothing is lost' },
  { file: 'packages/domain/src/pos/v1-feed.ts', comment: 'not JSON', why: 'the HTTP status alone becomes the message; logging the parse failure adds nothing' },
  { file: 'packages/etl/src/master-data/snapshot.ts', comment: 'try the next encoding', why: 'a key may be JSON or base64 JSON; failure of both throws a named error right after' },
  { file: 'packages/domain/src/settlement-intake/grab-payouts.ts', comment: 'falls through to the refusal', why: 'falls straight into a named intake refusal' },
  { file: 'packages/etl/src/run.ts', comment: 'A land failure for ONE document', why: 'counted: sourceCount > landedCount fails the run in assertCaptureTallyReconciles' },
];

function walk(dir: string, pred: (p: string) => boolean, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.next') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, pred, out);
    else if (pred(p)) out.push(p);
  }
  return out;
}
const rel = (p: string) => relative(ROOT, p).split('\\').join('/');

/** Index of the bracket closing the one at `at`. Arrow `=>` is not an angle bracket. */
function close(s: string, at: number, open: string, end: string): number {
  let depth = 0;
  for (let i = at; i < s.length; i++) {
    if (open === '<' && s[i] === '=' && s[i + 1] === '>') {
      i++;
      continue;
    }
    if (s[i] === open) depth++;
    else if (s[i] === end && --depth === 0) return i;
  }
  return -1;
}

export interface Fn {
  name: string;
  exported: boolean;
  body: string;
}
/** Every top-level `async function` of a source file with its body text. */
export function functionsOf(s: string): Fn[] {
  const out: Fn[] = [];
  for (const m of s.matchAll(/^(export )?async function (\w+)\s*(?:<[^(]*>)?\(/gm)) {
    const paramsEnd = close(s, m.index + m[0].length - 1, '(', ')');
    let angle = 0;
    let bodyOpen = -1;
    for (let i = paramsEnd + 1; i < s.length; i++) {
      if (s[i] === '<') angle++;
      else if (s[i] === '>' && s[i - 1] !== '=') angle--;
      else if (s[i] === '{' && angle === 0) {
        bodyOpen = i;
        break;
      }
    }
    if (bodyOpen < 0) continue;
    out.push({ name: m[2]!, exported: m[1] !== undefined, body: s.slice(bodyOpen, close(s, bodyOpen, '{', '}') + 1) });
  }
  return out;
}

const CATCH = /\bcatch \(err\)[\s\S]*actionErrorMessage\(err\b/;
/** The house pattern needs the `try` to come BEFORE any `await` but `requireActor` (which redirects, and must): a store or pairing read ahead of it is what threw past the catch. */
const HOUSE = { test: (body: string) => CATCH.test(body) && !/\bawait\b/.test(body.slice(0, body.indexOf('try {')).replace(/await requireActor\([^)]*\)/g, '')) };
/** Exports of one `actions.ts` that do NOT end in the house pattern, directly or through a local wrapper that does. `test` is the pattern to look for. */
export function actionsWithoutPattern(source: string, test: { test: (body: string) => boolean }): string[] {
  const fns = functionsOf(source);
  const wrappers = fns.filter((f) => test.test(f.body)).map((f) => f.name);
  return fns.filter((f) => f.exported && !test.test(f.body) && !wrappers.some((w) => w !== f.name && new RegExp(`\\b${w}\\(`).test(f.body))).map((f) => f.name);
}

export interface Silent {
  file: string;
  line: number;
  comment: string;
}
/** Every `catch` whose body holds nothing but comments. Only a `}` before `catch` counts, so the word in prose is ignored. */
export function silentCatches(file: string, s: string): Silent[] {
  const out: Silent[] = [];
  for (const m of s.matchAll(/\}\s*catch\b\s*(\([^)]*\))?\s*\{/g)) {
    const open = m.index + m[0].length - 1;
    const raw = s.slice(open + 1, close(s, open, '{', '}'));
    const comment = [...raw.matchAll(/\/\*([\s\S]*?)\*\/|\/\/([^\n]*)/g)].map((c) => (c[1] ?? c[2] ?? '').trim()).join(' ');
    if (raw.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').trim() === '') out.push({ file, line: s.slice(0, m.index).split('\n').length, comment });
  }
  return out;
}

const isActions = (p: string) => /[\\/]actions[^\\/]*\.ts$/.test(p) && /^['"]use server['"]/m.test(readFileSync(p, 'utf8'));

describe('T-663 R4: every POS Server Action ends in the house pattern', () => {
  it('no exported POS action can throw past its own catch [kills: one POS action left without its catch]', () => {
    const offenders = walk(POS, isActions).flatMap((f) => actionsWithoutPattern(readFileSync(f, 'utf8'), HOUSE).map((n) => `${rel(f)}: ${n}`));
    expect(offenders).toEqual([]);
  });

  it('the POS scan really reads the eight action files (not vacuous)', () => {
    const files = walk(POS, isActions).map(rel);
    expect(files).toHaveLength(8);
    expect(files.flatMap((f) => functionsOf(readFileSync(join(ROOT, f), 'utf8')).filter((x) => x.exported))).toHaveLength(54);
  });

  it('the scanner flags an export with no catch, and one whose catch is not the house one', () => {
    const none = "export async function aAction(x: number): Promise<{ ok: boolean }> {\n  const s = await store();\n  return { ok: true };\n}\n";
    const plain = "export async function bAction(): Promise<{ ok: boolean }> {\n  try {\n    return { ok: true };\n  } catch (err) {\n    return { ok: false, error: errorMessage(err) };\n  }\n}\n";
    const good = "export async function cAction(): Promise<{ ok: boolean }> {\n  try {\n    return { ok: true };\n  } catch (err) {\n    return { ok: false, error: actionErrorMessage(err, 'cAction') };\n  }\n}\n";
    const viaWrapper = `${good.replace('export async function cAction', 'async function run')}export async function dAction() {\n  return run();\n}\n`;
    const lookupOutside = "export async function eAction(): Promise<{ ok: boolean }> {\n  const actor = await requireActor('/x');\n  const store = await actionStore(actor, 1);\n  try {\n    return { ok: true };\n  } catch (err) {\n    return { ok: false, error: actionErrorMessage(err, 'eAction') };\n  }\n}\n";
    expect(actionsWithoutPattern(lookupOutside, HOUSE)).toEqual(['eAction']);
    expect(actionsWithoutPattern(none, HOUSE)).toEqual(['aAction']);
    expect(actionsWithoutPattern(plain, HOUSE)).toEqual(['bAction']);
    expect(actionsWithoutPattern(good, HOUSE)).toEqual([]);
    expect(actionsWithoutPattern(viaWrapper, HOUSE)).toEqual([]);
  });

  it('every other ERP action has a catch, or is on the named list with its reason', () => {
    const files = walk(APP, (p) => isActions(p) && !p.startsWith(POS));
    const offenders = files.flatMap((f) => actionsWithoutPattern(readFileSync(f, 'utf8'), /\bcatch\b/).map((n) => `${rel(f)}: ${n}`));
    expect(offenders.sort()).toEqual(NO_CATCH_ALLOWED.map((a) => a.action).sort());
    for (const a of NO_CATCH_ALLOWED) expect(a.why.length).toBeGreaterThan(10);
  });
});

describe('T-663 R5: no silent catch', () => {
  const sources = (): string[] => {
    const pkgs = readdirSync(join(ROOT, 'packages')).flatMap((d) => (statSync(join(ROOT, 'packages', d, 'src'), { throwIfNoEntry: false })?.isDirectory() ? walk(join(ROOT, 'packages', d, 'src'), (p) => /\.tsx?$/.test(p) && !/\.test\.tsx?$/.test(p)) : []));
    return [...pkgs, ...walk(APP, isActions)];
  };
  const all = () => sources().flatMap((f) => silentCatches(rel(f), readFileSync(f, 'utf8')));
  const allowed = (c: Silent) => SILENT_ALLOWED.some((a) => a.file === c.file && c.comment.includes(a.comment));

  it('the allow-list stays at 5 entries or fewer, each with a reason', () => {
    expect(SILENT_ALLOWED.length).toBeLessThanOrEqual(5);
    for (const a of SILENT_ALLOWED) expect(a.why.length).toBeGreaterThan(10);
  });

  it('every allow-list entry still matches a real silent catch (no stale entries)', () => {
    const found = all();
    for (const a of SILENT_ALLOWED) expect(found.some((c) => c.file === a.file && c.comment.includes(a.comment)), `${a.file} / ${a.comment}`).toBe(true);
  });

  it('silent catches outside the allow-list only go down (ratchet) [kills: a new empty catch]', () => {
    const offenders = all().filter((c) => !allowed(c));
    expect(offenders.length, offenders.map((c) => `${c.file}:${c.line}`).join('\n')).toBeLessThanOrEqual(SILENT_CATCH_BASELINE);
  });

  it('openWebhookSecrets no longer swallows an unreadable secret [kills: an unreadable secret is silent]', () => {
    expect(all().some((c) => c.file === 'packages/domain/src/social/channels.ts')).toBe(false);
  });

  it('the scanner sees an empty catch and a comment-only one, but not a catch that logs', () => {
    const src = "try {\n  a();\n} catch {\n}\ntry {\n  b();\n} catch (e) {\n  // nothing to do\n}\ntry {\n  c();\n} catch (err) {\n  logger.warn({ err }, 'x');\n}\n// a `catch {}` in prose is not a catch\n";
    const found = silentCatches('x.ts', src);
    expect(found.map((c) => c.line)).toEqual([3, 7]);
    expect(found[1]!.comment).toBe('nothing to do');
  });
});
