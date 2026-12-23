/** T-532 S3 — the POS shell workflow: triggers, secrets gate, artifact name, and that no other app is what it builds. Text-level (no YAML parser in the repo). */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const text = readFileSync(path.resolve(__dirname, '..', '..', '.github', 'workflows', 'pos-shell-build.yml'), 'utf8').replace(/\r\n/g, '\n');

describe('pos-shell-build.yml (T-532 S3)', () => {
  it('runs on apps/pos-shell changes and on manual dispatch, nothing wider', () => {
    expect(text).toContain("- 'apps/pos-shell/**'");
    expect(text).toContain('workflow_dispatch:');
    // every app path trigger is the shell's own (T-588: apps/pos is gone; a sibling app path must never creep in)
    expect([...text.matchAll(/- 'apps\/([^']*)'/g)].map((m) => m[1])).toEqual(['pos-shell/**', 'pos-shell/**']);
  });
  it('builds apps/pos-shell only and gates signing through apk-signing-gate with all four secrets', () => {
    expect([...text.matchAll(/apps\/([\w-]+)/g)].filter((m) => m[1] !== 'pos-shell')).toEqual([]);
    expect(text).not.toMatch(/apps\/pos-shell\/\.\.\//);
    expect(text).toContain('node scripts/apk-signing-gate.mjs');
    for (const s of ['ANDROID_KEYSTORE_BASE64', 'ANDROID_KEYSTORE_PASSWORD', 'ANDROID_KEY_ALIAS', 'ANDROID_KEY_PASSWORD']) expect(text).toContain(`secrets.${s}`);
  });
  it('the release steps need signing == release; the artifact is <target>-shell-<run>.apk (T-661: pos and erp legs)', () => {
    // T-753 S2: the main-only guard is the release job's own `if` + `environment: apk-signing`; the step keeps the gate condition
    expect(text).toMatch(/Assemble release APK\n\s+if: steps\.gate\.outputs\.signing == 'release'/);
    expect(text).toContain('environment: apk-signing');
    expect(text).toContain('name: ${{ matrix.target }}-shell-${{ github.run_number }}.apk');
    expect(text).toContain('target: pos, app_id: net.shareat.erppos');
    expect(text).toContain('target: erp, app_id: net.shareat.erp2');
    expect(text).toContain('SHELL_TARGET: ${{ matrix.target }}');
    expect(text).toContain('fail-fast: false');
    // concurrency lives on the job (matrix is not visible at workflow level) and names the target
    expect(text).toMatch(/\n    concurrency:\n      group: pos-shell-.*matrix\.target/);
    expect(text).not.toMatch(/^concurrency:/m);
  });
  it('runs on a GitHub-hosted runner, never the self-hosted one', () => {
    expect(text).toContain('runs-on: ubuntu-latest');
    expect(text).not.toContain('CI_RUNNER');
  });
});
