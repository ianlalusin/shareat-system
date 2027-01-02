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
    { REHEARSAL_DATABASE_URL: COPY, DATABASE_URL: DEV, REHEARSAL_DIR: journalDir, V1_ERP_FIRESTORE_KEY_PATH: keyFile, POS_API_URL: '', POS_API_KEY: '', ...over },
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

const POS = { POS_API_URL: 'http://pos.made-up.example:9999', POS_API_KEY: 'made-up-pos-key-1234' };

describe('T-809: the POS settings come from the window only', () => {
  const beside = mkdtempSync(path.join(tmpdir(), 't809-cwd-'));
  writeFileSync(path.join(beside, '.env.local'), Object.entries(POS).map(([k, v]) => `${k}=${v}`).join('\n'));
  afterAll(() => rmSync(beside, { recursive: true, force: true }));

  /** The real command, run in a folder whose .env.local holds the POS settings. */
  const fromFolder = (over: Record<string, string>, extra: string[] = []) => {
    const env: Record<string, string | undefined> = {
      ...process.env, SYSTEM_DATABASE_URL: '', REHEARSAL_DATABASE_URL: COPY, DATABASE_URL: DEV, REHEARSAL_DIR: journalDir,
      V1_ERP_FIRESTORE_KEY_PATH: keyFile, TSX_TSCONFIG_PATH: path.join(repoRoot, 'tsconfig.json'),
    };
    delete env.POS_API_URL;
    delete env.POS_API_KEY;
    const r = spawnSync(
      process.execPath,
      [tsx, path.join(repoRoot, 'scripts', 'cutover-rehearsal.ts'), 'practice', '--store', '00000000-0000-0000-0000-000000000001', '--from', '2026-12-01', '--to', '2026-12-31',
        '--by', '00000000-0000-0000-0000-000000000002', '--confirm-database', 'shareat_rehearsal_20270102', ...extra],
      { cwd: beside, encoding: 'utf8', env: { ...env, ...over } as NodeJS.ProcessEnv },
    );
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };

  const cases: [string, Record<string, string>][] = [
    ['both are missing', {}],
    ['the key is missing', { POS_API_URL: POS.POS_API_URL }],
    ['the address is missing', { POS_API_KEY: POS.POS_API_KEY }],
  ];
  for (const [name, over] of cases) {
    it(`refuses before any write when ${name}, even when .env.local holds them`, () => {
      const r = fromFolder(over);
      expect(r.out).toMatch(/REFUSED.*POS_API_URL.*POS_API_KEY/);
      expect(r.out).toContain('--without-sales');
      expect(r.code).toBe(2);
      for (const value of Object.values(POS)) expect(r.out).not.toContain(value);
      expect(existsSync(journalDir)).toBe(false);
    }, 60_000);
  }

  it('--without-sales says in one line that sales days and handovers will refuse, and goes on to the copy', () => {
    const r = fromFolder({}, ['--without-sales']);
    expect(r.out).toMatch(/without sales: sales days and handovers will refuse/);
    expect(r.out).toContain('could not read the copy');
  }, 60_000);

  it('passes the two settings to the child only when they are handed to it', async () => {
    const { practiceChildEnv } = await import('../../scripts/lib/rehearsal/practice');
    const parent = { PATH: process.env.PATH, ...POS };
    expect(practiceChildEnv(parent, COPY, keyFile, repoRoot)).not.toHaveProperty('POS_API_KEY');
    expect(practiceChildEnv(parent, COPY, keyFile, repoRoot, POS)).toMatchObject({ ...POS, LOG_LEVEL: 'fatal' });
  });
});

describe('T-809: an address that overrides the checked database or user is refused', () => {
  for (const key of ['database', 'db', 'dbname', 'user']) {
    it(`refuses ?${key}= on the target`, () => {
      const r = practice({ REHEARSAL_DATABASE_URL: `${COPY}?${key}=shareat_live` });
      expect(r.out).toMatch(/would override the checked database or user/);
      expect(r.code).toBe(2);
      expect(existsSync(journalDir)).toBe(false);
    }, 60_000);
  }
  it('refuses DATABASE_URL naming the copy through an override', () => {
    const r = practice({ DATABASE_URL: `${DEV}?database=shareat_rehearsal_20270102` });
    expect(r.out).toMatch(/would override the checked database or user/);
    expect(r.code).toBe(2);
  }, 60_000);
  it('replay.ts refuses it in either address', async () => {
    const { systemUrlRefusal } = await import('../../scripts/lib/rehearsal/guards');
    expect(systemUrlRefusal({ DATABASE_URL: DEV, SYSTEM_DATABASE_URL: `${DEV}?database=shareat_live` })).toMatch(/SYSTEM_DATABASE_URL/);
    expect(systemUrlRefusal({ DATABASE_URL: `${DEV}?user=other`, SYSTEM_DATABASE_URL: DEV })).toMatch(/SYSTEM_DATABASE_URL/);
    expect(systemUrlRefusal({ DATABASE_URL: `${DEV}?sslmode=require`, SYSTEM_DATABASE_URL: DEV })).toBeNull();
  });
});

describe('T-809: one scrubber for every sentence on the screen', () => {
  it('an error nobody caught names no host', () => {
    const r = run('scripts/cutover-rehearsal.ts', ['start', '--confirm-database', 'shareat_rehearsal_20270102'], { REHEARSAL_DATABASE_URL: COPY, DATABASE_URL: DEV, REHEARSAL_DIR: journalDir });
    expect(r.out).toContain('FAILED. ');
    expect(r.out).not.toContain('127.0.0.1');
    expect(r.code).toBe(1);
  }, 60_000);

  it('drops the v1 ids and paths, the name, the amounts and the hosts of a real refusal, and keeps the date', async () => {
    const { scrubSentence } = await import('../../scripts/lib/rehearsal/practice');
    const out = scrubSentence(
      'stores/V1ST0RE/transfers/aB9xQ2: stores/V1ST0RE/transfers/aB9xQ2 was kept: Test Ben still owes 1050 and PHP 75.5 for 6f1d2c1e-1111-2222-3333-444455556666 on 2026-12-01; could not reach db-made-up.example.com:25060 or 10.1.2.3:5432 or localhost:5435 (C:\\private\\key.json)',
      ['Test Ben', 'V1ST0RE'],
    );
    expect(out).toContain('was kept');
    expect(out).toContain('2026-12-01');
    for (const secret of ['stores/', 'V1ST0RE', 'aB9xQ2', 'Test Ben', '1050', '75.5', '6f1d2c1e', 'made-up.example', '25060', '10.1.2.3', 'localhost', 'private', 'key.json']) {
      expect(out, out).not.toContain(secret);
    }
  });
});

describe('T-809: the double-entry check', () => {
  it('counts a second entry for a record already posted, also while other records land', async () => {
    const { doubledEntries } = await import('../../scripts/lib/rehearsal/practice');
    const before = [{ id: '1', source: 'expense|a' }];
    expect(doubledEntries(before, [...before, { id: '2', source: 'expense|b' }], 1)).toBe(0);
    expect(doubledEntries(before, [...before, { id: '2', source: 'expense|b' }, { id: '3', source: 'expense|a' }], 1)).toBe(1);
    expect(doubledEntries(before, [...before, { id: '2', source: 'expense|b' }], 0)).toBe(1);
  });
});
