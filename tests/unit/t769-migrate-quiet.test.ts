import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatMigrationError } from '../../packages/db/migrate-error';

/**
 * T-769 item 1 (DEF-1079) - the migrate step prints nothing about where it connects. The repository and its Actions
 * logs are public. Read-only on the source file.
 */
const SOURCE = readFileSync(resolve(__dirname, '../../packages/db/migrate.ts'), 'utf8');

function consoleCalls(src: string): string[] {
  const out: string[] = [];
  const re = /console\.\w+\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    let depth = 1;
    let i = m.index + m[0].length;
    for (; i < src.length && depth > 0; i++) {
      if (src[i] === '(') depth++;
      else if (src[i] === ')') depth--;
    }
    out.push(src.slice(m.index, i));
  }
  return out;
}

describe('migrate.ts is quiet about its target', () => {
  it('has console calls to inspect', () => {
    expect(consoleCalls(SOURCE).length).toBeGreaterThanOrEqual(3);
  });

  it('no console call references url, redacted, DATABASE_URL or host', () => {
    // mutant: the old `Applying migrations to ${redacted}` line comes back
    for (const call of consoleCalls(SOURCE)) {
      expect(call, call).not.toMatch(/\burl\b|redacted|DATABASE_URL|host/i);
    }
  });

  it('prints the error through the scrubbing helper, not raw', () => {
    // mutant: console.error('Migration FAILED:', error) comes back
    expect(SOURCE).toMatch(/console\.error\(`Migration FAILED: \$\{formatMigrationError\(error\)\}`\)/);
  });
});

describe('formatMigrationError', () => {
  it('strips the connection string and the host, keeps the class and message', () => {
    const text = formatMigrationError(new Error('connect ECONNREFUSED postgres://u:p@10.0.0.1:5432/db'));
    expect(text).not.toContain('10.0.0.1');
    expect(text).not.toContain('postgres://');
    expect(text).not.toContain('u:p');
    expect(text).toContain('Error');
    expect(text).toContain('ECONNREFUSED');
  });

  it('strips postgresql:// and host= fragments, and keeps the SQLSTATE code', () => {
    const err = Object.assign(new Error('failed postgresql://a:b@db.example.com/x host=db.example.com'), { code: '28P01' });
    const text = formatMigrationError(err);
    expect(text).toContain('28P01');
    expect(text).not.toContain('postgresql://');
    expect(text).not.toContain('db.example.com');
  });

  it('shows the Postgres cause of a drizzle-orm DrizzleQueryError, not the wrapper full of SQL', () => {
    // mutant: unwrapDrizzle returns its argument unchanged -> the migration's SQL text is printed and the SQLSTATE is lost
    class DrizzleQueryError extends Error {}
    const pg = Object.assign(new Error('0152: staff SE-900002 has no position'), { code: 'P0001' });
    const wrapped = new DrizzleQueryError('Failed query: select secret_sql_text from t', { cause: pg });
    const text = formatMigrationError(wrapped);
    expect(text).toContain('P0001');
    expect(text).toContain('SE-900002');
    expect(text).not.toContain('secret_sql_text');
  });

  it('handles a non-Error throw', () => {
    expect(formatMigrationError('postgres://u:p@h/db')).not.toContain('postgres://');
  });
});
