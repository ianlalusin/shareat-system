import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { QUARANTINE_REASONS } from '../../packages/db/schema/inbox-quarantine';
import { FACE_DEFER_MAX_MS } from '../../packages/core/src/face-constants';

/** T-659 S4 fix pass: the static guards (no database). */
const ROOT = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

describe('T-659 S4 fix pass - static guards', () => {
  it('1b: the storage rules suite runs in CI with Java and the storage emulator on 9199', () => {
    // mutant: the workflow is removed, or stops starting the emulator
    const wf = read('.github/workflows/firebase-rules.yml');
    expect(wf).toMatch(/setup-java@[0-9a-f]{40} # v4/);
    expect(wf).toMatch(/distribution: temurin/);
    expect(wf).toMatch(/java-version: '21'/);
    expect(wf).toMatch(/firebase-tools@13 emulators:exec --only storage --project shareat-rules/);
    expect(wf).toMatch(/workflow_dispatch/);
    expect(wf).toMatch(/'firebase\/\*\*'/);
    const cfg = JSON.parse(read('firebase/firebase.json')) as { storage: { rules: string }; emulators: { storage: { port: number } } };
    expect(cfg.storage.rules).toBe('storage.rules');
    expect(cfg.emulators.storage.port).toBe(9199);
  });

  it('1b: the tablet upload path matches the rule path and the file-name pattern', () => {
    // mutant: the client uploads under a path the rules do not allow
    const rules = read('firebase/storage.rules');
    expect(rules).toContain('match /punch-photos/{terminalId}/{fileName}');
    const pattern = /fileName\.matches\('([^']+)'\)/.exec(rules)![1]!;
    const face = read('apps/erp/src/app/clock/FaceClock.tsx');
    expect(face.match(/`punch-photos\/\$\{deviceId\}\/\$\{(id|clientPunchId)\}\.jpg`/g)).toHaveLength(2);
    const lane = read('apps/erp/src/lib/terminal/lane.ts');
    const mint = /export function mintClientPunchId\(\): string \{([\s\S]*?)\n\}/.exec(lane)![1]!;
    expect(mint).toBeTruthy();
    // a minted id plus ".jpg" must satisfy the rule's pattern
    const sample = 'cp-0123abcd-4567-4def-89ab-0123456789ab.jpg';
    expect(new RegExp(`^${pattern}$`).test(sample)).toBe(true);
  });

  it('2: the quarantine reason exists in the schema, the CHECK in migration 0315 and the 24 h cap is a day', () => {
    // mutant: the reason is added to the enum but not to the CHECK (the insert would fail), or the cap drifts
    expect(QUARANTINE_REASONS).toContain('face_deferred_too_long');
    const sql = read('packages/db/migrations/0315_t659_s4_quarantine_face_deferred.sql');
    for (const r of QUARANTINE_REASONS) expect(sql).toContain(`'${r}'`);
    expect(read('packages/db/schema/inbox-quarantine.ts')).toContain("'face_deferred_too_long')`");
    expect(FACE_DEFER_MAX_MS).toBe(24 * 60 * 60 * 1000);
  });

  it('2: the relay stamps the document create time as receivedAt and the ingestor ages deferrals from it', () => {
    // mutant: the cap measures the tablet clock (occurredAt), which is legitimately old for a punch queued offline, or a tablet could name its own arrival time
    expect(read('packages/sync-firestore/src/index.ts')).toContain('receivedAt: d.createTime?.toMillis()');
    const ing = read('packages/domain/src/sync/ingestor.ts');
    expect(ing).toContain('d?.receivedAt');
    expect(ing).not.toContain("d?.occurredAt === 'number'");
    expect(read('firebase/firestore.rules')).not.toMatch(/'receivedAt'/);
  });

  it('6: the 0314 header names 0314 / idx 314', () => {
    // mutant: the header goes back to 0313 / idx 313
    const head = read('packages/db/migrations/0314_t659_s4_face_nonces.sql').split('\n').slice(0, 2).join('\n');
    expect(head).toContain('-- 0314 - T-659 S4');
    expect(head).toContain('Journal idx 314: 0313');
    expect(head).not.toContain('idx 313');
  });

  it('4: the trial regex matches the v2 nonce prefix', () => {
    // mutant: ^v1. again
    const repo = read('packages/db/src/repo/attendance-face.ts');
    expect(repo).toContain("'^v2\\\\.[a-z_]+\\\\.[0-9]+\\\\.'");
    expect(repo).not.toContain("'^v1\\\\.");
  });
});
