/**
 * T-760 B (S-21): the build files are least-privilege and pinned.
 *
 * Text-level checks (no YAML parser in the repo). For every file in `.github/workflows`:
 *  - every `uses:` names a full 40-hex commit id (a local `./.github/workflows/...` call is the only exception);
 *  - there is a top-level `permissions:` block;
 * and `deploy.yml` names `environment: production` and trusts `DEPLOY_KNOWN_HOSTS` alone when it is set.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const dir = path.resolve(__dirname, '..', '..', '.github', 'workflows');
const files = readdirSync(dir).filter((f) => f.endsWith('.yml'));
const readLf = (f: string) => readFileSync(path.join(dir, f), 'utf8').replace(/\r\n/g, '\n');

/** Every `uses:` reference that is not a local path and does not end in `@<40 hex>`. */
function unpinnedUses(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split('\n')) {
    const m = /^\s*(?:-\s+)?uses:\s*(\S+)/.exec(line);
    if (!m) continue;
    const ref = m[1]!;
    if (ref.startsWith('./')) continue;
    if (!/@[0-9a-f]{40}$/.test(ref)) out.push(ref);
  }
  return out;
}

function hasTopLevelPermissions(text: string): boolean {
  return /^permissions:/m.test(text);
}

/** The text of the "Set up the deploy key" step's run block. */
function keyStep(text: string): string {
  const s = text.indexOf('- name: Set up the deploy key');
  const e = text.indexOf('- name:', s + 10);
  return text.slice(s, e);
}

describe('workflow hardening (T-760 B)', () => {
  it('finds the workflow files', () => {
    expect(files.length).toBeGreaterThanOrEqual(6);
  });

  // pos-shell-build.yml: its `permissions:` block is added when T-753 (which rewrites that file) merges; this task
  // only pins its `uses:` lines so the two branches merge cleanly. Remove this exemption then.
  const permissionsLater = new Set(['pos-shell-build.yml']);
  for (const f of files) {
    it(`${f}: every uses: is a full commit id`, () => {
      expect(unpinnedUses(readLf(f))).toEqual([]);
    });
    it.skipIf(permissionsLater.has(f))(`${f}: has a top-level permissions block`, () => {
      expect(hasTopLevelPermissions(readLf(f))).toBe(true);
    });
  }

  it('the pin check catches a tag, a branch and a short id; allows a local call', () => {
    expect(unpinnedUses('      - uses: actions/checkout@v4')).toEqual(['actions/checkout@v4']);
    expect(unpinnedUses('        uses: actions/cache@main')).toEqual(['actions/cache@main']);
    expect(unpinnedUses('      - uses: actions/cache@0057852')).toEqual(['actions/cache@0057852']);
    expect(unpinnedUses('    uses: ./.github/workflows/app-build.yml')).toEqual([]);
    expect(unpinnedUses('      - uses: actions/cache@0057852bfaa89a56745cba8c7296529d2fc39830 # v4')).toEqual([]);
  });

  it('the deploy job names environment: production', () => {
    const d = readLf('deploy.yml');
    const job = d.slice(d.indexOf('\n  deploy:\n'));
    expect(job).toMatch(/^ {4}environment: production$/m);
  });

  it('a set DEPLOY_KNOWN_HOSTS is used alone: strict checking, and the scan sits only in the else branch', () => {
    const step = keyStep(readLf('deploy.yml'));
    const ifAt = step.indexOf('if [ -n "$DEPLOY_KNOWN_HOSTS" ]');
    const elseAt = step.indexOf('\n          else\n');
    const fiAt = step.indexOf('\n          fi');
    expect(ifAt).toBeGreaterThan(-1);
    expect(elseAt).toBeGreaterThan(ifAt);
    expect(fiAt).toBeGreaterThan(elseAt);
    const setBranch = step.slice(ifAt, elseAt);
    const absentBranch = step.slice(elseAt, fiAt);
    expect(setBranch).toContain('> ~/.ssh/known_hosts');
    expect(setBranch).toContain('"$DEPLOY_KNOWN_HOSTS"');
    // the secret reaches the script only through the step's env, never pasted into the script text
    expect(step).toContain('DEPLOY_KNOWN_HOSTS: ${{ secrets.DEPLOY_KNOWN_HOSTS }}');
    expect(step.split('secrets.DEPLOY_KNOWN_HOSTS').length - 1).toBe(1);
    expect(setBranch).toContain('StrictHostKeyChecking yes');
    expect(setBranch).not.toContain('ssh-keyscan');
    expect(absentBranch).toContain('ssh-keyscan');
    expect(absentBranch).toContain('::warning::');
    // no scan anywhere outside the else branch
    expect(step.replace(absentBranch, '')).not.toContain('ssh-keyscan -H');
  });
});
