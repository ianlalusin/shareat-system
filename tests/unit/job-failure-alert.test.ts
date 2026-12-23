/**
 * WO-11 / DEF-632 — when a scheduled job fails on the server, one short alert is sent.
 *
 * Pins:
 *   1. Every `docs/ops/shareat-*.service` with a matching `.timer` (except the pinned
 *      `TIMER_ALERT_EXEMPT` list) has `OnFailure=shareat-job-failed@%n.service` in `[Unit]`.
 *      Adding a new timer job without it fails this test.
 *   2. The template `docs/ops/shareat-job-failed@.service` (and long-running services) has NO
 *      `OnFailure=`, loads no `EnvironmentFile=`, reads only `JOB_ALERT_URL=` from
 *      `/srv/shareat-shared/.env.local` (stripping quotes), passes `%i` as a shell argument
 *      (never pasted into command text), POSTs one short line (unit + timestamp) to
 *      `$JOB_ALERT_URL/fail` with `curl --max-time 10`, logs `no alert address set` and exits 0
 *      when unset/empty, and names no secret or log contents. A delivered alert is followed by a
 *      5 s wait and one plain request, so the check goes Up and the next failure alerts again.
 *   3. Stale "the host's mailer speaks up" comments are gone from alert-wired units.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = path.resolve(__dirname, '..', '..');
const OPS_DIR = path.join(repoRoot, 'docs', 'ops');
const TEMPLATE = 'shareat-job-failed@.service';
const ON_FAILURE = 'OnFailure=shareat-job-failed@%n.service';

/**
 * Timer-backed services deliberately excluded from OnFailure alerts, with a reason each so a new
 * job can never be skipped silently.
 */
const TIMER_ALERT_EXEMPT: Readonly<Record<string, string>> = {
  'shareat-firestore-relay.service':
    'runs every 2 minutes; OnFailure alerts would send hundreds of alerts a day (BOSS ruling, WO-11)',
};

const LONG_RUNNING_SERVICES = ['shareat-erp.service', 'shareat-customer.service'] as const;

/** Non-comment lines inside a given INI section (`[Unit]`, `[Service]`, etc.). */
function sectionDirectives(content: string, sectionName: string): string[] {
  const out: string[] = [];
  let inSection = false;
  for (const raw of content.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    if (line.startsWith('[') && line.endsWith(']')) {
      inSection = line === `[${sectionName}]`;
      continue;
    }
    if (inSection) out.push(line);
  }
  return out;
}

/**
 * Pure check over a map of `filename -> content` in `docs/ops/`.
 * Returns every timer-backed `.service` (outside `TIMER_ALERT_EXEMPT`) missing `ON_FAILURE` in `[Unit]`.
 */
export function missingOnFailure(opsFiles: Record<string, string>): string[] {
  const names = Object.keys(opsFiles);
  const timers = new Set(names.filter((f) => f.endsWith('.timer')).map((f) => f.slice(0, -'.timer'.length)));
  const missing: string[] = [];
  for (const name of names.filter((f) => f.endsWith('.service')).sort()) {
    const base = name.slice(0, -'.service'.length);
    if (!timers.has(base)) continue;
    if (TIMER_ALERT_EXEMPT[name] !== undefined) continue;
    const unitLines = sectionDirectives(opsFiles[name]!, 'Unit');
    if (!unitLines.includes(ON_FAILURE)) missing.push(name);
  }
  return missing;
}

function readOpsUnits(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of readdirSync(OPS_DIR)) {
    if (f.endsWith('.service') || f.endsWith('.timer')) {
      out[f] = readFileSync(path.join(OPS_DIR, f), 'utf8');
    }
  }
  return out;
}

/** Unescape systemd's `ExecStart=` quoting/escaping for the `-c '...'` argument (`\\`->`\`, `$$`->`$`, `%%`->`%`). */
function extractTemplateShellScript(unitText: string): { script: string; arg0: string; instanceArg: string } {
  const execLine = sectionDirectives(unitText, 'Service').find((l) => l.startsWith('ExecStart='));
  expect(execLine, 'ExecStart= directive in template').toBeDefined();
  const m = /^ExecStart=\/bin\/sh\s+-c\s+'((?:[^'\\]|\\.)*)'\s+(\S+)\s+(\S+)\s*$/.exec(execLine!);
  expect(m, `ExecStart must be '/bin/sh -c <script> <arg0> %i', got: ${execLine}`).not.toBeNull();
  const rawScript = m![1]!;
  // Every literal `%` and `$` inside the `-c '...'` script must be escaped for systemd (`%%`, `$$`).
  expect(rawScript.replace(/%%/g, ''), 'no unescaped % specifier inside -c script').not.toContain('%');
  expect(rawScript.replace(/\$\$/g, ''), 'no unescaped $ env ref inside -c script').not.toContain('$');
  // Systemd decodes C-style escapes (\\ -> \), specifier escapes (%% -> %), and env escapes ($$ -> $).
  const script = rawScript
    .replace(/\\\\/g, '\\')
    .replace(/\$\$/g, '$')
    .replace(/%%/g, '%');
  return { script, arg0: m![2]!, instanceArg: m![3]! };
}

describe('WO-11 / DEF-632 — scheduled job failure alerts', () => {
  const opsFiles = readOpsUnits();

  it('scans the real docs/ops unit set (non-vacuous floor)', () => {
    const timerBacked = Object.keys(opsFiles).filter(
      (f) => f.endsWith('.service') && opsFiles[`${f.slice(0, -'.service'.length)}.timer`] !== undefined,
    );
    expect(timerBacked.length).toBeGreaterThanOrEqual(19);
  });

  it('every .service with a matching .timer (except TIMER_ALERT_EXEMPT) has OnFailure=shareat-job-failed@%n.service in [Unit]', () => {
    expect(missingOnFailure(opsFiles)).toEqual([]);
  });

  it('MUTANT: a new timer-backed job without OnFailure= turns the guard red', () => {
    const mutated: Record<string, string> = {
      ...opsFiles,
      'shareat-new-nightly.timer': '[Timer]\nOnCalendar=daily\n',
      'shareat-new-nightly.service': '[Unit]\nDescription=New job\n[Service]\nType=oneshot\n',
    };
    expect(missingOnFailure(mutated)).toContain('shareat-new-nightly.service');
  });

  it('TIMER_ALERT_EXEMPT is pinned to shareat-firestore-relay.service only, with a reason, and the relay has no OnFailure=', () => {
    expect(Object.keys(TIMER_ALERT_EXEMPT)).toEqual(['shareat-firestore-relay.service']);
    expect(TIMER_ALERT_EXEMPT['shareat-firestore-relay.service']!.length).toBeGreaterThan(20);
    const relay = opsFiles['shareat-firestore-relay.service'];
    expect(relay).toBeDefined();
    expect(relay).not.toMatch(/^OnFailure=/m);
  });

  it('long-running services (erp, customer) do not carry OnFailure=', () => {
    for (const svc of LONG_RUNNING_SERVICES) {
      expect(opsFiles[svc], svc).toBeDefined();
      expect(opsFiles[svc], svc).not.toMatch(/^OnFailure=/m);
    }
  });

  it('no alert-wired service still carries the stale "host\'s mailer speaks up" comment', () => {
    const stale: string[] = [];
    for (const [name, text] of Object.entries(opsFiles)) {
      if (!name.endsWith('.service')) continue;
      if (TIMER_ALERT_EXEMPT[name] !== undefined) continue;
      if (/host's mailer speaks up/i.test(text)) stale.push(name);
    }
    expect(stale).toEqual([]);
  });
});

describe('WO-11 / DEF-632 — shareat-job-failed@.service template', () => {
  it('exists, is a hardened oneshot as shareat, has no OnFailure=, no [Install], and no EnvironmentFile=', () => {
    const filePath = path.join(OPS_DIR, TEMPLATE);
    expect(existsSync(filePath), `docs/ops/${TEMPLATE} must exist`).toBe(true);
    const text = readFileSync(filePath, 'utf8');
    const unit = sectionDirectives(text, 'Unit');
    const service = sectionDirectives(text, 'Service');
    const install = sectionDirectives(text, 'Install');

    expect(unit.some((l) => l.startsWith('OnFailure='))).toBe(false);
    expect(unit.some((l) => /postgresql\.service/.test(l))).toBe(false);
    expect(install).toEqual([]);

    expect(service).toContain('Type=oneshot');
    expect(service).toContain('User=shareat');
    expect(service).toContain('Group=shareat');
    expect(service).toContain('NoNewPrivileges=true');
    expect(service).toContain('PrivateTmp=true');
    expect(service).toContain('ProtectSystem=strict');
    expect(service).toContain('ProtectHome=true');
    expect(service.some((l) => l.startsWith('MemoryMax='))).toBe(true);
    expect(service.some((l) => l.startsWith('TimeoutStartSec='))).toBe(true);
    expect(service.some((l) => l.startsWith('EnvironmentFile='))).toBe(false);
  });

  it('passes %i as a shell argument (never pasted into command text), uses curl --max-time 10 to $JOB_ALERT_URL/fail, and names no secret or log dump', () => {
    const text = readFileSync(path.join(OPS_DIR, TEMPLATE), 'utf8');
    const { script, instanceArg } = extractTemplateShellScript(text);

    expect(instanceArg).toBe('%i');
    expect(script).not.toContain('%i');
    expect(script).toContain('JOB_ALERT_URL=');
    expect(script).toContain('/srv/shareat-shared/.env.local');
    expect(script).toContain('no alert address set');
    expect(script).toContain('curl');
    expect(script).toContain('--max-time 10');
    expect(script).toContain('/fail');

    // Never names any real secret, secret variable, or log-dumping tool.
    expect(text).not.toMatch(/https?:\/\/\S+/);
    expect(text).not.toMatch(/DATABASE_URL|SESSION_SECRET|FIREBASE_|SPACES_|PRIVATE KEY|journalctl|\/var\/log\//);
  });

  it('runs cleanly: empty/unset logs "no alert address set" and exits 0; quoted URL POSTs one short line without leaking other .env.local vars or executing %i', () => {
    const text = readFileSync(path.join(OPS_DIR, TEMPLATE), 'utf8');
    const { script, arg0 } = extractTemplateShellScript(text);

    const dir = mkdtempSync(path.join(tmpdir(), 'job-alert-'));
    try {
      const envFile = path.join(dir, '.env.local');
      const curlLog = path.join(dir, 'curl.log');
      const pwnMarker = path.join(dir, 'pwned');
      const posix = (p: string) => p.split(path.sep).join('/');

      const curlStub = [
        `curl() { { printf 'ARGS:'; printf ' [%s]' "$@"; printf '\\nENV_HAS_DB=%s\\nENV_HAS_OTHER=%s\\n' "$(printenv DATABASE_URL 2>/dev/null || true)" "$(printenv OTHER_SECRET_FROM_ENV_FILE 2>/dev/null || true)"; } >> "${posix(curlLog)}"; return 0; }`,
        'sleep() { :; }',
      ].join('\n');
      const patchedScript = `${curlStub}\n${script.replace('/srv/shareat-shared/.env.local', posix(envFile))}`;
      const cleanEnv = { ...process.env };
      delete cleanEnv.DATABASE_URL;
      delete cleanEnv.OTHER_SECRET_FROM_ENV_FILE;
      const runWith = (unitName: string) =>
        spawnSync('sh', ['-c', patchedScript, arg0, unitName], {
          encoding: 'utf8',
          env: cleanEnv,
        });

      // 1. Missing file -> logs "no alert address set", exit 0, curl never called.
      const missingRes = runWith('shareat-month-end.service');
      expect(missingRes.status, missingRes.stderr).toBe(0);
      expect(missingRes.stdout).toContain('no alert address set');
      expect(existsSync(curlLog)).toBe(false);

      // 2. Empty quoted value + secrets in file -> logs "no alert address set", exit 0.
      writeFileSync(envFile, 'DATABASE_URL=postgres://secret@host/db\nOTHER_SECRET_FROM_ENV_FILE=supersecret\nJOB_ALERT_URL=""\n', 'utf8');
      const emptyRes = runWith('shareat-month-end.service');
      expect(emptyRes.status, emptyRes.stderr).toBe(0);
      expect(emptyRes.stdout).toContain('no alert address set');
      expect(existsSync(curlLog)).toBe(false);

      // 3. Double-quoted URL with trailing slash and CR -> POSTs one line to <url>/fail, no secrets from .env.local in curl env.
      writeFileSync(
        envFile,
        'DATABASE_URL=postgres://secret@host/db\r\nOTHER_SECRET_FROM_ENV_FILE=supersecret\r\nJOB_ALERT_URL="https://alerts.example.invalid/abc/"\r\n',
        'utf8',
      );
      const okRes = runWith('shareat-month-end.service');
      expect(okRes.status, `${okRes.stdout}\n${okRes.stderr}`).toBe(0);
      expect(okRes.stdout).toBe('');
      const logged = readFileSync(curlLog, 'utf8');
      expect(logged).toContain('[--max-time] [10]');
      expect(logged).toContain('[-X] [POST]');
      expect(logged).toContain('[https://alerts.example.invalid/abc/fail]');
      expect(logged).toMatch(/\[shareat-month-end\.service failed at \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\]/);
      expect(logged).toContain('ENV_HAS_DB=\n');
      expect(logged).toContain('ENV_HAS_OTHER=\n');

      // 4. Single-quoted URL + metacharacter unit name -> quote stripped, metacharacter never executed.
      writeFileSync(envFile, "JOB_ALERT_URL='https://alerts.example.invalid/xyz'\n", 'utf8');
      const weirdUnit = `weird$(touch ${posix(pwnMarker)}).service`;
      const weirdRes = runWith(weirdUnit);
      expect(weirdRes.status, `${weirdRes.stdout}\n${weirdRes.stderr}`).toBe(0);
      expect(weirdRes.stdout).toBe('');
      expect(existsSync(pwnMarker)).toBe(false);
      expect(readFileSync(curlLog, 'utf8')).toContain('[https://alerts.example.invalid/xyz/fail]');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('re-arms after a delivered alert: fail POST, 5 s wait, one plain request; none after a failed POST or with no address', () => {
    const text = readFileSync(path.join(OPS_DIR, TEMPLATE), 'utf8');
    const { script, arg0 } = extractTemplateShellScript(text);

    const dir = mkdtempSync(path.join(tmpdir(), 'job-alert-'));
    try {
      const posix = (p: string) => p.split(path.sep).join('/');
      const envFile = path.join(dir, '.env.local');
      const calls = path.join(dir, 'calls.log');
      const run = (curlStatus: number) => {
        rmSync(calls, { force: true });
        const stubs = [
          `curl() { { printf 'curl'; printf ' [%s]' "$@"; printf '\\n'; } >> "${posix(calls)}"; return ${curlStatus}; }`,
          `sleep() { echo "sleep $1" >> "${posix(calls)}"; }`,
        ].join('\n');
        const patched = `${stubs}\n${script.replace('/srv/shareat-shared/.env.local', posix(envFile))}`;
        const res = spawnSync('sh', ['-c', patched, arg0, 'a.service'], { encoding: 'utf8' });
        expect(res.status, res.stderr).toBe(0);
        const lines = existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : [];
        return { lines, stdout: res.stdout };
      };

      writeFileSync(envFile, 'JOB_ALERT_URL="https://alerts.example.invalid/abc/"\n', 'utf8');
      const ok = run(0);
      expect(ok.lines).toHaveLength(3);
      expect(ok.lines[0]).toContain('[https://alerts.example.invalid/abc/fail]');
      expect(ok.lines[1]).toBe('sleep 5');
      expect(ok.lines[2]).toBe('curl [-fs] [--max-time] [10] [-o] [/dev/null] [https://alerts.example.invalid/abc]');

      const failed = run(22);
      expect(failed.lines).toHaveLength(1);
      expect(failed.lines[0]).toContain('/fail]');
      expect(failed.stdout).toContain('job alert delivery failed for a.service');

      writeFileSync(envFile, 'JOB_ALERT_URL=\n', 'utf8');
      expect(run(0).lines).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('TimeoutStartSec covers both requests and the wait', () => {
    const text = readFileSync(path.join(OPS_DIR, TEMPLATE), 'utf8');
    const { script } = extractTemplateShellScript(text);
    const seconds = (re: RegExp) => [...script.matchAll(re)].map((m) => Number(m[1]));
    const curls = seconds(/--max-time (\d+)/g);
    const waits = seconds(/sleep (\d+)/g);
    expect(curls).toEqual([10, 10]);
    expect(waits).toEqual([5]);
    const timeout = sectionDirectives(text, 'Service').find((l) => l.startsWith('TimeoutStartSec='))!;
    expect(Number(/=(\d+)s$/.exec(timeout)![1])).toBeGreaterThan([...curls, ...waits].reduce((a, b) => a + b, 0));
  });

  it('docs/ops/README.md documents the alert template, JOB_ALERT_URL, and how to test it once', () => {
    const readme = readFileSync(path.join(OPS_DIR, 'README.md'), 'utf8');
    expect(readme).toContain('shareat-job-failed@.service');
    expect(readme).toContain('JOB_ALERT_URL');
    expect(readme).toMatch(/systemctl start shareat-job-failed@/);
    expect(readme).toMatch(/period to 365 days/);
  });
});
