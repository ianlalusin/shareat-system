/** T-753 (audit S-01, DEF-1039) — the Android signing secrets are reachable on main only.
 * Every step of pos-shell-build.yml whose env or run mentions secrets.ANDROID_ must carry the main-only `if`,
 * so a pull-request run (or a dispatch from another ref) never receives a keystore secret. Text-level step parser (no YAML parser in the repo). */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

export const MAIN_ONLY = "github.event_name != 'pull_request' && github.ref == 'refs/heads/main'";

export function splitSteps(workflow: string): { name: string; body: string; ifExpr: string | null }[] {
  const text = workflow.replace(/\r\n/g, '\n').replace(/^\s*#.*\n/gm, ''); // comments are not steps
  const chunks = text.split(/\n(?=      - )/).slice(1); // each step starts at 6-space indent "- "
  return chunks.map((body) => {
    const name = /name:\s*(.+)/.exec(body)?.[1]?.trim() ?? body.split('\n')[0]!.trim();
    const ifExpr = /\n\s+if:\s*(.+)/.exec(body)?.[1]?.trim() ?? null;
    return { name, body, ifExpr };
  });
}

export function unguardedSecretSteps(workflow: string): string[] {
  return splitSteps(workflow)
    .filter((s) => /secrets\.ANDROID_/.test(s.body))
    .filter((s) => !(s.ifExpr && s.ifExpr.includes(MAIN_ONLY)))
    .map((s) => s.name);
}

const text = readFileSync(path.resolve(__dirname, '..', '..', '.github', 'workflows', 'pos-shell-build.yml'), 'utf8');

describe('T-753 pos-shell-build.yml signs on main only (S-01)', () => {
  it('every step that touches secrets.ANDROID_* carries the main-only if', () => {
    expect(unguardedSecretSteps(text)).toEqual([]);
  });
  it('the three secret-bearing steps are exactly the gate, decode and release steps', () => {
    const names = splitSteps(text).filter((s) => /secrets\.ANDROID_/.test(s.body)).map((s) => s.name);
    expect(names).toEqual(['Signing gate', 'Decode keystore', 'Assemble release APK']);
  });
  it('the debug assemble step carries no secret and no main-only if, so a PR still proves the shell compiles', () => {
    const dbg = splitSteps(text).find((s) => s.name.startsWith('Assemble debug APK'))!;
    expect(dbg.body).not.toMatch(/secrets\./);
    expect(dbg.ifExpr).toBe("steps.gate.outputs.signing != 'release'");
  });
  it('has a workflow-level permissions: contents: read', () => {
    expect(text.replace(/\r\n/g, '\n')).toMatch(/\npermissions:\n  contents: read\n/);
  });
  it('the guard detects an unguarded step (self-check)', () => {
    const bad = text.replace(`        if: ${MAIN_ONLY} && steps.gate.outputs.signing == 'release'\n        run: echo`, `        if: steps.gate.outputs.signing == 'release'\n        run: echo`);
    expect(bad).not.toBe(text);
    expect(unguardedSecretSteps(bad)).toEqual(['Decode keystore']);
  });
});
