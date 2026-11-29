import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * T-640 (security audit): `callAi` enforces switches, caps and limits but does NOT authorize the feature that calls it ("who may ask Ask ERP" is the feature's own `authorize()`).
 * So every caller of `callAi` outside packages/domain/src/ai must authorize in the same function, BEFORE the call.
 * T-641 added `callAiWithTools` (the tool loop, which calls `callAi` from inside packages/domain/src/ai) and the first real caller, Ask ERP; the census now watches BOTH names, and the
 * real-tree test below proves it sees at least that one caller (a scan that finds nothing must not read as "no ungated caller").
 */
const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..', '..');
const ENTRY_POINTS = new Set(['callAi', 'callAiWithTools']);
// T-654: `authorizeSocialDraft` is the gate of a feature NO PERSON asks (the Messenger drafter answers a customer): it proves the channel is active and in the organisation the system acts for.
const GATES = new Set(['authorize', 'authorizeHub', 'authorizeOrgLevel', 'loadAndAuthorize', 'requirePageAccess', 'authorizeSocialDraft']);

function callersWithoutGate(source: string, file: string): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.ES2022, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const bad: string[] = [];
  const name = (c: ts.CallExpression): string | null => (ts.isIdentifier(c.expression) ? c.expression.text : ts.isPropertyAccessExpression(c.expression) ? c.expression.name.text : null);
  const topLevel = (n: ts.Node): ts.Node => {
    let cur = n;
    while (cur.parent && !ts.isSourceFile(cur.parent)) cur = cur.parent;
    return cur;
  };
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && ENTRY_POINTS.has(name(n) ?? '')) {
      const fn = topLevel(n);
      let gated = false;
      const scan = (m: ts.Node): void => {
        if (ts.isCallExpression(m) && GATES.has(name(m) ?? '') && m.getEnd() <= n.getStart(sf)) gated = true;
        ts.forEachChild(m, scan);
      };
      scan(fn);
      if (!gated) bad.push(`${file}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return bad;
}

describe('T-640 every caller of callAi authorizes first', () => {
  it('the real tree: no caller outside packages/domain/src/ai is ungated, and the scan really finds the Ask ERP caller [kills: an AI feature that asks the model before checking who may; a blind scan]', () => {
    const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' })
      .split('\0')
      .filter((f) => /^(apps\/[^/]+\/src|packages\/domain\/src|scripts)\/.*\.tsx?$/.test(f) && !f.startsWith('packages/domain/src/ai/') && !f.includes('/tests/'));
    const callers = files.filter((f) => /callAi(?:WithTools)?\(/.test(readFileSync(join(ROOT, f), 'utf8')));
    expect(callers.length, 'the census found no caller of callAi or callAiWithTools at all: it is blind, or Ask ERP was removed').toBeGreaterThan(0);
    const bad = callers.flatMap((f) => callersWithoutGate(readFileSync(join(ROOT, f), 'utf8'), f));
    expect(bad).toEqual([]);
  });

  it('control: a caller that authorizes first passes [kills: a checker that flags everything]', () => {
    const ok = `export async function askErp(tx: Tx, actor: Actor, q: string) { await authorize(tx, actor, 'view_financial_reports', {}); return callAi(run, actor, { feature: 'ask_erp', messages: [], maxOutputTokens: 5 }); }`;
    expect(callersWithoutGate(ok, 'x.ts')).toEqual([]);
  });

  it('control: no authorize at all is caught [kills: a checker that is blind]', () => {
    const bad = `export async function askErp(tx: Tx, actor: Actor, q: string) { return callAi(run, actor, { feature: 'ask_erp', messages: [], maxOutputTokens: 5 }); }`;
    expect(callersWithoutGate(bad, 'x.ts')).toEqual(['x.ts:1']);
  });

  it('control: the tool loop entry point is watched too [kills: a census that only knows the old name]', () => {
    const ok = `export async function a(tx: Tx, actor: Actor) { await authorize(tx, actor, 'use_ask_erp', {}); return callAiWithTools(run, actor, {}); }`;
    expect(callersWithoutGate(ok, 'w.ts')).toEqual([]);
    const bad = `export async function b(tx: Tx, actor: Actor) { return callAiWithTools(run, actor, {}); }`;
    expect(callersWithoutGate(bad, 'v.ts')).toEqual(['v.ts:1']);
  });

  it('control: authorizing AFTER the call, or in another function, does not count [kills: a gate in the wrong place]', () => {
    const after = `export async function a(tx: Tx, actor: Actor) { const r = await callAi(run, actor, {}); await authorize(tx, actor, 'x', {}); return r; }`;
    expect(callersWithoutGate(after, 'y.ts')).toEqual(['y.ts:1']);
    const other = `async function gate(tx: Tx, actor: Actor) { await authorize(tx, actor, 'x', {}); }\nexport async function b(tx: Tx, actor: Actor) { return callAi(run, actor, {}); }`;
    expect(callersWithoutGate(other, 'z.ts')).toEqual(['z.ts:2']);
  });
});

/**
 * T-641 (security audit): `continuation` on `AiCallInput` skips the person's daily limit for rounds 2 and later of ONE question. It is for the tool loop only (packages/domain/src/ai/loop.ts);
 * a feature that set it on a first call would never be limited. So no source file outside packages/domain/src/ai may set it.
 */
const SETS_CONTINUATION = /\bcontinuation\s*:/;
/**
 * T-654: `automated` on `AiCallInput` skips the person's daily limit for a feature no person asks. Only the social drafter (packages/domain/src/social/drafter.ts) may set it.
 */
const SETS_AUTOMATED = /\bautomated\s*:/;
describe('T-654 only the social drafter may set `automated`', () => {
  it('no source file outside packages/domain/src/ai and the drafter sets it [kills: a feature that opts itself out of the daily limit]', () => {
    const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' })
      .split('\0')
      .filter((f) => /^(apps\/[^/]+\/src|packages\/[^/]+\/src|scripts)\/.*\.tsx?$/.test(f) && !f.startsWith('packages/domain/src/ai/') && f !== 'packages/domain/src/social/drafter.ts' && !f.includes('/tests/'));
    expect(files.filter((f) => SETS_AUTOMATED.test(readFileSync(join(ROOT, f), 'utf8')))).toEqual([]);
  });
  it('control: the drafter does set it, so the pattern is not blind [kills: a pattern that matches nothing]', () => {
    expect(SETS_AUTOMATED.test(readFileSync(join(ROOT, 'packages/domain/src/social/drafter.ts'), 'utf8'))).toBe(true);
    expect(SETS_AUTOMATED.test('callAiWithTools(run, actor, { feature: x, automated: true })')).toBe(true);
    expect(SETS_AUTOMATED.test('callAiWithTools(run, actor, { feature: x })')).toBe(false);
  });
});

describe('T-641 only the tool loop may set `continuation`', () => {
  it('no source file outside packages/domain/src/ai sets it [kills: a feature that opts itself out of the daily limit]', () => {
    const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' })
      .split('\0')
      .filter((f) => /^(apps\/[^/]+\/src|packages\/[^/]+\/src|scripts)\/.*\.tsx?$/.test(f) && !f.startsWith('packages/domain/src/ai/') && !f.includes('/tests/'));
    const bad = files.filter((f) => SETS_CONTINUATION.test(readFileSync(join(ROOT, f), 'utf8')));
    expect(bad).toEqual([]);
  });
  it('control: the loop itself does set it, so the pattern is not blind [kills: a pattern that matches nothing]', () => {
    expect(SETS_CONTINUATION.test(readFileSync(join(ROOT, 'packages/domain/src/ai/loop.ts'), 'utf8'))).toBe(true);
    expect(SETS_CONTINUATION.test('callAi(run, actor, { feature: x, continuation: true })')).toBe(true);
    expect(SETS_CONTINUATION.test('callAi(run, actor, { feature: x })')).toBe(false);
  });
});
