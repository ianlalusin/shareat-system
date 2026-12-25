/** T-753 (audit S-01, DEF-1039) — the Android signing secrets are reachable only from the `release` job, which runs on main
 * inside the `apk-signing` GitHub environment (deployment branches: main). The `build` job (pull requests and other refs)
 * names no environment and mentions no secret. Text-level job parser (no YAML parser in the repo). */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

export const MAIN_ONLY = "github.event_name != 'pull_request' && github.ref == 'refs/heads/main'";

/** Jobs sit at 2-space indent directly under `jobs:`; comments are dropped first. */
export function splitJobs(workflow: string): Record<string, string> {
  const text = workflow.replace(/\r\n/g, '\n').replace(/^\s*#.*\n/gm, '');
  const after = text.split(/\njobs:\n/)[1] ?? '';
  const jobs: Record<string, string> = {};
  for (const chunk of after.split(/\n(?=  [A-Za-z0-9_-]+:\n)/)) {
    const id = /^\s{2}([A-Za-z0-9_-]+):/.exec(chunk)?.[1];
    if (id) jobs[id] = chunk;
  }
  return jobs;
}

export function splitSteps(job: string): { name: string; body: string; ifExpr: string | null }[] {
  const chunks = job.split(/\n(?=      - )/).slice(1);
  return chunks.map((body) => {
    const name = /name:\s*(.+)/.exec(body)?.[1]?.trim() ?? body.split('\n')[0]!.trim();
    const ifExpr = /\n\s+if:\s*(.+)/.exec(body)?.[1]?.trim() ?? null;
    return { name, body, ifExpr };
  });
}

const jobIf = (job: string) => /\n    if:\s*(.+)/.exec(job)?.[1]?.trim() ?? null;

export function violations(workflow: string): string[] {
  const jobs = splitJobs(workflow);
  const out: string[] = [];
  const { build, release } = jobs;
  if (!build) out.push('no build job');
  if (!release) out.push('no release job');
  for (const [id, body] of Object.entries(jobs)) if (id !== 'release' && /secrets\.ANDROID_/.test(body)) out.push(`secrets.ANDROID_ outside release (job ${id})`);
  if (build && /secrets\./.test(build)) out.push('build job mentions secrets.');
  if (build && /environment:/.test(build)) out.push('build job names an environment');
  if (release) {
    if (!/\n    environment:\s*apk-signing\s*(\n|$)/.test(release)) out.push('release job lacks environment: apk-signing');
    if (jobIf(release) !== MAIN_ONLY) out.push('release job lacks the main-only job-level if');
  }
  return out;
}

const text = readFileSync(path.resolve(__dirname, '..', '..', '.github', 'workflows', 'pos-shell-build.yml'), 'utf8');

describe('T-753 pos-shell-build.yml: signing secrets only behind the apk-signing environment (S-01)', () => {
  it('has no violation', () => {
    expect(violations(text)).toEqual([]);
  });
  it('the build job has the PR/non-main if, no environment, no secrets', () => {
    const build = splitJobs(text).build!;
    expect(jobIf(build)).toBe("github.event_name == 'pull_request' || github.ref != 'refs/heads/main'");
    expect(build).not.toMatch(/environment:|secrets\./);
    expect(build).toContain('name: build ${{ matrix.target }}-shell');
  });
  it('the release job is main-only, in apk-signing, and its secret steps are exactly gate, decode and release assemble', () => {
    const release = splitJobs(text).release!;
    expect(jobIf(release)).toBe(MAIN_ONLY);
    expect(release).toMatch(/\n    environment: apk-signing\n/);
    expect(release).toContain('name: release ${{ matrix.target }}-shell');
    const names = splitSteps(release).filter((s) => /secrets\.ANDROID_/.test(s.body)).map((s) => s.name);
    expect(names).toEqual(['Signing gate', 'Decode keystore', 'Assemble release APK']);
  });
  it('the build job still assembles the debug APK on every PR, unconditionally', () => {
    const dbg = splitSteps(splitJobs(text).build!).find((s) => s.name.startsWith('Assemble debug APK'))!;
    expect(dbg.ifExpr).toBeNull();
  });
  it('the release job falls back to a debug build when the gate says not release', () => {
    const dbg = splitSteps(splitJobs(text).release!).find((s) => s.name.startsWith('Assemble debug APK'))!;
    expect(dbg.ifExpr).toBe("steps.gate.outputs.signing != 'release'");
  });
  it('has a workflow-level permissions: contents: read', () => {
    expect(text.replace(/\r\n/g, '\n')).toMatch(/\npermissions:\n  contents: read\n/);
  });
  it('the two jobs use different concurrency groups', () => {
    const g = (j: string) => /group:\s*(.+)/.exec(splitJobs(text)[j]!)?.[1]?.trim();
    expect(g('build')).toBeTruthy();
    expect(g('release')).toBeTruthy();
    expect(g('build')).not.toBe(g('release'));
  });
  it('the guard detects each violation (self-check)', () => {
    const lf = text.replace(/\r\n/g, '\n');
    const mutate = (from: string, to: string) => {
      const m = lf.replace(from, to);
      expect(m).not.toBe(lf);
      return violations(m);
    };
    expect(mutate('    environment: apk-signing\n', '')).toContain('release job lacks environment: apk-signing');
    expect(mutate(`    if: ${MAIN_ONLY}\n`, '')).toContain('release job lacks the main-only job-level if');
    expect(mutate('      - name: Install\n        run: npm ci --no-audit --no-fund\n\n      - name: Set up Java 17', '      - name: Install\n        run: npm ci --no-audit --no-fund\n        env:\n          X: ${{ secrets.ANDROID_KEY_ALIAS }}\n\n      - name: Set up Java 17')).toContain('secrets.ANDROID_ outside release (job build)');
    expect(mutate('    runs-on: ubuntu-latest\n    # job level', '    runs-on: ubuntu-latest\n    environment: apk-signing\n    # job level')).toContain('build job names an environment');
  });
});

/** T-753 S3: a pull request runs its own copy of every workflow it triggers, so no other file may read the keys either. */
export function strayKeyAccess(file: string, workflow: string): string[] {
  const text = workflow.replace(/\r\n/g, '\n').replace(/^\s*#.*\n/gm, '');
  const release = file === 'pos-shell-build.yml' ? splitJobs(text).release : undefined;
  const out: string[] = [];
  // T-753 S4, one time: the recover job may read the keys, only while all three locks hold. Delete with the workflow.
  let allowed = release;
  const recover = file === 'key-recovery.yml' ? splitJobs(text).recover : undefined;
  if (recover) {
    const missing: string[] = [];
    if (!/\n    environment:\s*apk-signing\s*(\n|$)/.test(recover)) missing.push('recover job lacks environment: apk-signing');
    if (jobIf(recover) !== MAIN_ONLY) missing.push('recover job lacks the main-only job-level if');
    if (text.match(/^on:.*$/gm)?.join() !== 'on: workflow_dispatch') missing.push('trigger is not workflow_dispatch only');
    if (missing.length === 0) allowed = recover;
    out.push(...missing.map((m) => `${file}: ${m}`));
  }
  if (/secrets\.ANDROID_/.test(allowed ? text.replace(allowed, '') : text)) out.push(`${file}: secrets.ANDROID_ outside the release job`);
  if (/^\s*secrets:\s*inherit\b/m.test(text)) out.push(`${file}: secrets: inherit`);
  return out;
}

describe('T-753 S3: no other workflow reaches the signing keys', () => {
  const dir = path.resolve(__dirname, '..', '..', '.github', 'workflows');
  const read = (f: string) => readFileSync(path.join(dir, f), 'utf8').replace(/\r\n/g, '\n');

  it('secrets.ANDROID_ appears only in the release job of pos-shell-build.yml, and no job inherits secrets', () => {
    const files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
    expect(files).toEqual(expect.arrayContaining(['app-build.yml', 'ci.yml', 'pos-shell-build.yml']));
    expect(files.flatMap((f) => strayKeyAccess(f, read(f)))).toEqual([]);
  });

  it('the guard detects a key read and an inherit put back (self-check)', () => {
    const key = '          X: ${{ secrets.ANDROID_KEY_ALIAS }}\n';
    expect(strayKeyAccess('app-build.yml', read('app-build.yml') + key)).toEqual(['app-build.yml: secrets.ANDROID_ outside the release job']);
    expect(strayKeyAccess('ci.yml', read('ci.yml') + '    secrets: inherit\n')).toEqual(['ci.yml: secrets: inherit']);
  });
});

describe('T-753 S4: the one-time key recovery uploads only locked files', () => {
  const lf = readFileSync(path.resolve(__dirname, '..', '..', '.github', 'workflows', 'key-recovery.yml'), 'utf8').replace(/\r\n/g, '\n');

  /** The upload path is `locked/` and every Lock the key line that names it (bar the mkdir) writes it with openssl cms -encrypt. */
  function uploadViolations(workflow: string): string[] {
    const out: string[] = [];
    const paths = [...workflow.matchAll(/^\s+path:\s*(.*)$/gm)].map((m) => m[1]);
    if (paths.join() !== 'locked/') out.push('upload path is not locked/ only');
    const lock = splitSteps(splitJobs(workflow).recover ?? '').find((s) => s.name === 'Lock the key')?.body ?? '';
    const writes = lock.split('\n').map((l) => l.trim()).filter((l) => l.includes('locked') && l !== 'mkdir -p locked');
    if (writes.length === 0 || writes.some((l) => !/^openssl cms -encrypt [^;&|>]*-out "locked\/[^"]*" "\$cert"$/.test(l))) out.push('locked/ is written by something other than openssl cms -encrypt');
    return out;
  }

  it('has no violation', () => {
    expect(strayKeyAccess('key-recovery.yml', lf)).toEqual([]);
    expect(uploadViolations(lf)).toEqual([]);
  });

  it('the guard reports each lock taken away (self-check)', () => {
    const mutate = (from: string, to: string) => {
      const m = lf.replace(from, to);
      expect(m).not.toBe(lf);
      return strayKeyAccess('key-recovery.yml', m);
    };
    const stray = 'key-recovery.yml: secrets.ANDROID_ outside the release job';
    expect(mutate('    environment: apk-signing\n', '')).toEqual(['key-recovery.yml: recover job lacks environment: apk-signing', stray]);
    expect(mutate(`    if: ${MAIN_ONLY}\n`, '')).toEqual(['key-recovery.yml: recover job lacks the main-only job-level if', stray]);
    expect(mutate('on: workflow_dispatch\n', 'on: [workflow_dispatch, pull_request]\n')).toEqual(['key-recovery.yml: trigger is not workflow_dispatch only', stray]);
    expect(strayKeyAccess('other.yml', lf)).toEqual(['other.yml: secrets.ANDROID_ outside the release job']);
  });

  it('the upload guard detects another path and an unlocked file (self-check)', () => {
    expect(uploadViolations(lf.replace('path: locked/', 'path: .'))).toEqual(['upload path is not locked/ only']);
    expect(uploadViolations(lf.replace('          mkdir -p locked\n', '          mkdir -p locked\n          cp "$jks" locked/\n'))).toEqual(['locked/ is written by something other than openssl cms -encrypt']);
    expect(uploadViolations(lf.replace('          mkdir -p locked\n', '          mkdir -p locked\n          cp "$jks" locked\n'))).toEqual(['locked/ is written by something other than openssl cms -encrypt']);
  });
});
