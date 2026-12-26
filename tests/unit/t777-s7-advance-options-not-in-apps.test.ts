import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/** T-777 S7 ruling 2 / S6 ruling 3: the `opts` argument of the salary advance writers and of the cash release is for the replay only. No screen may pass it. */
const APPS = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', 'apps');
const PLAIN_ARGS: Readonly<Record<string, number>> = { recordSalaryAdvance: 3, recordSalaryAdvanceRepayment: 3, releaseCashRequest: 3 };

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === 'node_modules' || e.name.startsWith('.')) return [];
    const path = join(dir, e.name);
    return e.isDirectory() ? sources(path) : /\.tsx?$/.test(e.name) ? [path] : [];
  });
}

export function callsOf(fileName: string, code: string): { name: string; args: number }[] {
  const out: { name: string; args: number }[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = ts.isPropertyAccessExpression(node.expression) ? node.expression.name : node.expression;
      if (ts.isIdentifier(callee) && Object.hasOwn(PLAIN_ARGS, callee.text)) out.push({ name: callee.text, args: node.arguments.length });
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true));
  return out;
}

describe('T-777 S7: only the replay passes a date to the salary advance writers', () => {
  it('the check sees a fourth argument', () => {
    expect(callsOf('x.ts', 'recordSalaryAdvance(tx, actor, input, { businessDate });')).toEqual([{ name: 'recordSalaryAdvance', args: 4 }]);
  });

  it('every call under apps/ passes tx, actor and input only', () => {
    const calls = sources(APPS).flatMap((f) => {
      const code = readFileSync(f, 'utf8');
      return code.includes('recordSalaryAdvance') || code.includes('releaseCashRequest') ? callsOf(f, code).map((c) => ({ ...c, file: f })) : [];
    });
    expect(calls.map((c) => c.name)).toEqual(expect.arrayContaining(['recordSalaryAdvance', 'recordSalaryAdvanceRepayment', 'releaseCashRequest']));
    expect(calls.filter((c) => c.args !== PLAIN_ARGS[c.name])).toEqual([]);
  });
});
