/** T-809 - the replay practice command: refusals before any write, the child's environment, the summary scrubber, replay.ts's two databases. */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const repoRoot = path.resolve(__dirname, '../..');
const tsx = path.join(repoRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const work = mkdtempSync(path.join(tmpdir(), 't809-'));
const keyFile = path.join(work, 'key.json');
writeFileSync(keyFile, '{}');
afterAll(() => rmSync(work, { recursive: true, force: true }));

// Nothing listens on port 1: a run that got past the guards would fail to connect, not write.
const COPY = 'postgres://u:p@127.0.0.1:1/shareat_rehearsal_20270102';
const DEV = 'postgres://u:p@127.0.0.1:1/shareat_dev';
const journalDir = path.join(work, 'journal');

const run = (script: string, args: string[], env: Record<string, string>) => {
  const r = spawnSync(process.execPath, [tsx, script, ...args], { cwd: repoRoot, encoding: 'utf8', env: { ...process.env, SYSTEM_DATABASE_URL: '', ...env } });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};
const practice = (over: Record<string, string> = {}, database = 'shareat_rehearsal_20270102') =>
  run(
    'scripts/cutover-rehearsal.ts',
    ['practice', '--store', '00000000-0000-0000-0000-000000000001', '--from', '2026-12-01', '--to', '2026-12-31', '--by', '00000000-0000-0000-0000-000000000002', '--confirm-database', database],
    { REHEARSAL_DATABASE_URL: COPY, DATABASE_URL: DEV, REHEARSAL_DIR: journalDir, V1_ERP_FIRESTORE_KEY_PATH: keyFile, ...over },
  );

describe('T-809: every guard refuses before any write', () => {
  const cases: [string, () => { code: number | null; out: string }, RegExp][] = [
    ['a database that is not named as a rehearsal copy', () => practice({ REHEARSAL_DATABASE_URL: DEV.replace('dev', 'live'), DATABASE_URL: DEV }, 'shareat_live'), /does not match shareat_rehearsal_YYYYMMDD/],
    ['DATABASE_URL naming the copy', () => practice({ DATABASE_URL: COPY }), /same host and database as DATABASE_URL/],
    ['a wrong typed name', () => practice({}, 'shareat_rehearsal_20270101'), /typed database name does not match/],
    ['no v1 key path', () => practice({ V1_ERP_FIRESTORE_KEY_PATH: '' }), /V1_ERP_FIRESTORE_KEY_PATH/],
    ['a v1 key path with no file', () => practice({ V1_ERP_FIRESTORE_KEY_PATH: path.join(work, 'absent.json') }), /V1_ERP_FIRESTORE_KEY_PATH/],
  ];
  for (const [name, go, sentence] of cases) {
    it(`refuses ${name}`, () => {
      const r = go();
      expect(r.out).toMatch(sentence);
      expect(r.code).toBe(2);
      expect(existsSync(journalDir)).toBe(false);
    }, 60_000);
  }
});

describe('T-809: the replay child environment is built from scratch', () => {
  it('holds the copy twice, the key path and a throwaway secret, and none of the other settings', async () => {
    const { practiceChildEnv } = await import('../../scripts/lib/rehearsal/practice');
    const forbidden = {
      FIREBASE_SERVICE_ACCOUNT_KEY: 'x', FIREBASE_PROJECT_ID: 'x', FIREBASE_STORAGE_BUCKET: 'x', NEXT_PUBLIC_FIREBASE_API_KEY: 'x', SPACES_KEY: 'x', POS_API_URL: 'x', POS_API_KEY: 'x',
      CAPTURE_ERP_SA_KEY_FILE: 'x', AI_KEYS_MASTER_KEY: 'x', BACKUP_HEARTBEAT_URL: 'x', SESSION_SECRET: 'production-secret', TEST_DATABASE_URL: DEV,
    };
    const env = practiceChildEnv({ PATH: process.env.PATH, ...forbidden }, COPY, keyFile, repoRoot);
    expect(env.DATABASE_URL).toBe(COPY);
    expect(env.SYSTEM_DATABASE_URL).toBe(COPY);
    expect(env.V1_ERP_FIRESTORE_KEY_PATH).toBe(keyFile);
    expect(env.SESSION_SECRET).not.toBe('production-secret');
    expect(env.SESSION_SECRET!.length).toBeGreaterThanOrEqual(32);
    for (const name of Object.keys(forbidden).filter((n) => n !== 'SESSION_SECRET')) expect(env).not.toHaveProperty(name);
  });
});

describe('T-809: a printed refusal carries no amount, name or id', () => {
  it('removes pesos, known names, ids and quoted text, and keeps the sentence', async () => {
    const { scrubSentence } = await import('../../scripts/lib/rehearsal/practice');
    const out = scrubSentence(
      'supplier Meat Co is not linked: ₱1,200.50 on v1 account online__W for 6f1d2c1e-1111-2222-3333-444455556666, "Office bank" is retired, invoice ZX81AB77',
      ['Meat Co', 'online__W'],
    );
    expect(out).toContain('is not linked');
    expect(out).toContain('is retired');
    for (const secret of ['Meat Co', '1,200', 'online__W', '6f1d2c1e', 'Office bank', 'ZX81AB77']) expect(out).not.toContain(secret);
  });
});

describe('T-809: replay.ts refuses two different databases', () => {
  const ARGS: string[] = [];
  const go = (system: string) => run('scripts/replay.ts', ARGS, { DATABASE_URL: DEV, SYSTEM_DATABASE_URL: system });
  for (const [name, other] of [['another database', COPY], ['another host', DEV.replace('127.0.0.1', '127.0.0.2')]] as const) {
    it(`refuses ${name}`, () => {
      const r = go(other);
      expect(r.out).toMatch(/SYSTEM_DATABASE_URL names another host or database/);
      expect(r.code).toBe(2);
    }, 60_000);
  }
  it('another user of the same database passes the check', () => {
    expect(go(DEV.replace('u:p@', 'admin:q@')).out).toMatch(/are all required/);
  }, 60_000);
});
