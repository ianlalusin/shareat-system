import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FACE_EMBEDDING_DIM } from '@shareat/db/schema';
import { EMBEDDING_DIM, cosineSimilarity, isValidEmbedding, scoreText } from '../src/attendance/face-math';
import { RULE_REGISTRY } from '../src/business-rules/registry';

/**
 * T-659 S1 - the guards that need no database: the arithmetic, "templates never reach the publisher", "no literal where a rule belongs",
 * the schema/leaf agree on the model's size, and the five rules exist in the registry (the migration seeds NONE of them).
 */
const SRC = join(__dirname, '..', 'src');
const read = (...p: string[]) => readFileSync(join(SRC, ...p), 'utf8');
const walk = (dir: string, out: string[] = []): string[] => {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.ts$/.test(n)) out.push(p);
  }
  return out;
};

describe('face-math', () => {
  const v = (f: (i: number) => number) => Array.from({ length: EMBEDDING_DIM }, (_, i) => f(i));
  it('cosine similarity: identical = 1, scaled = 1, opposite = -1, orthogonal = 0', () => {
    const a = v((i) => Math.sin(i + 1));
    expect(cosineSimilarity(a, a)).toBeCloseTo(1, 10);
    expect(cosineSimilarity(a, a.map((x) => x * 7))).toBeCloseTo(1, 10);
    expect(cosineSimilarity(a, a.map((x) => -x))).toBeCloseTo(-1, 10);
    const x = v((i) => (i % 2 === 0 ? 1 : 0));
    const y = v((i) => (i % 2 === 1 ? 1 : 0));
    expect(cosineSimilarity(x, y)).toBeCloseTo(0, 10);
  });
  it('refuses mismatched lengths and zero vectors rather than returning NaN', () => {
    expect(() => cosineSimilarity([1, 2], [1, 2, 3])).toThrow(RangeError);
    expect(() => cosineSimilarity([0, 0], [1, 1])).toThrow(RangeError);
  });
  it('isValidEmbedding: exact length, finite, not all zero', () => {
    expect(isValidEmbedding(v(() => 0.5))).toBe(true);
    expect(isValidEmbedding(v(() => 0))).toBe(false);
    expect(isValidEmbedding(v(() => Number.NaN))).toBe(false);
    expect(isValidEmbedding(v(() => Infinity))).toBe(false);
    expect(isValidEmbedding([1, 2, 3])).toBe(false);
    expect(isValidEmbedding('x')).toBe(false);
  });
  it('scoreText fits numeric(6,5)', () => {
    expect(scoreText(0.123456789)).toBe('0.12346');
    expect(scoreText(-1)).toBe('-1.00000');
  });
  it('the leaf and the schema agree on the model size, and the DB CHECK says the same number', () => {
    expect(EMBEDDING_DIM).toBe(FACE_EMBEDDING_DIM);
    const sql = readFileSync(join(__dirname, '..', '..', 'db', 'migrations', '0299_t659_face_clock_in.sql'), 'utf8');
    expect(sql.match(new RegExp(`cardinality\\("embedding"\\) = ${EMBEDDING_DIM}`, 'g'))?.length).toBe(2);
  });
});

describe('templates never reach the publisher, the mirror or a device (bible s5.3)', () => {
  const FORBIDDEN = /attendance_face_|attendanceFace|attendancePunchFaces|FACE_EMBEDDING|listLiveForMatch/;
  it('nothing under packages/domain/src/sync, packages/sync-firestore or packages/db/src/repo/mirror-outbox.ts names a face table or reads a vector', () => {
    const roots = [join(SRC, 'sync'), join(SRC, '..', '..', 'sync-firestore', 'src')];
    const files = [...roots.flatMap((r) => walk(r)), join(SRC, '..', '..', 'db', 'src', 'repo', 'mirror-outbox.ts')];
    expect(files.length).toBeGreaterThan(3);
    const hits = files.filter((f) => FORBIDDEN.test(readFileSync(f, 'utf8')));
    expect(hits).toEqual([]);
  });
  it('the credential publisher does not select the face tables into a device document; clock_mode (a word, not a biometric) goes only in the store config document (T-659 S2)', () => {
    const publisher = read('sync', 'publisher.ts');
    expect(publisher).not.toMatch(/embedding|face_template|punch_face/);
    // the one place a device may learn the mode: the attendance_config document, once
    expect(publisher.match(/clock_mode/g)).toHaveLength(1);
    expect(/entity === 'attendance_config'[\s\S]*clock_mode as "clockMode"[\s\S]*from store_attendance_config/.test(publisher)).toBe(true);
  });
  it('only face.ts (the match) calls the one read that returns vectors', () => {
    const users = walk(SRC).filter((f) => /listLiveForMatch/.test(readFileSync(f, 'utf8')));
    expect(users.map((f) => f.slice(SRC.length + 1).replace(/\\/g, '/'))).toEqual(['attendance/face.ts']);
  });
});

describe('no literal where a rule belongs (Ian, 5 Nov)', () => {
  const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\/\/ .*$/gm, '');
  it('face.ts, face-math.ts and face-clock.ts hold no 0.5-style threshold, no 90, no 60 and no 0.6', () => {
    for (const f of ['face.ts', 'face-math.ts', 'face-clock.ts']) {
      const code = strip(read('attendance', f));
      expect(code, f).not.toMatch(/(?<![\w.])(0\.[3-9]\d*|90|60)(?![\w.])/);
    }
  });
});

describe('the match threshold is honest about being a placeholder', () => {
  it('the help text says 60 is a placeholder to be calibrated on real captures, on the server embedding (not Human similarity())', () => {
    const help = RULE_REGISTRY['attendance.face_match_threshold'].help;
    expect(help).toMatch(/PLACEHOLDER/);
    expect(help).toMatch(/calibrated on real captures/);
    expect(help).toMatch(/cosine/);
    expect(help).toMatch(/not the Human library/);
  });
});

describe('the five rules', () => {
  const k = RULE_REGISTRY;
  it('are in the registry with these defaults; migration 0299 seeds no rule row, the reader falls back to the registry default', () => {
    expect(k['attendance.face_match_threshold']).toMatchObject({ unit: 'percent', default: '60', namespace: 'attendance' });
    expect(k['attendance.face_photo_retention_days']).toMatchObject({ unit: 'days', default: '90', namespace: 'attendance' });
    expect(k['attendance.face_auto_templates']).toMatchObject({ unit: 'count', default: '5', namespace: 'attendance' });
    expect(k['attendance.face_auto_template_margin']).toMatchObject({ unit: 'percent', default: '10', namespace: 'attendance' });
    expect(k['attendance.face_challenge_seconds']).toMatchObject({ unit: 'count', default: '8', namespace: 'attendance' });
    // Unseeded on purpose (the T-639 / T-654 precedent): the reader falls back to the registry default, so no seed row can drift from it.
    const sql = readFileSync(join(__dirname, '..', '..', 'db', 'migrations', '0299_t659_face_clock_in.sql'), 'utf8');
    expect(sql).not.toMatch(/INSERT INTO "business_rule_values"/);
  });
});
