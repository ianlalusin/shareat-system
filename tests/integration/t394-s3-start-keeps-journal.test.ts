import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { journalPath } from '../../scripts/lib/rehearsal/journal';
import { cli, dir, dropScenarioCopies, newRehearsalDb, start, stop, writeJournalFile } from './t394-s2-fixture';

/** T-394 S3: a second `start` used to replace the journal, dropping the predump record, the step timings and the purge commit time. */
describe('T-394 S3 - start never erases a journal that holds a predump or a purge', () => {
  beforeAll(start, 180_000);
  afterEach(dropScenarioCopies, 180_000);
  afterAll(stop, 180_000);

  it('refuses with exit 2 and leaves the journal byte for byte', async () => {
    const db = await newRehearsalDb();
    writeJournalFile(db, { steps: [{ code: 'purge', startedAt: '2026-12-23T01:00:00Z', endedAt: '2026-12-23T01:01:00Z' }] });
    const before = readFileSync(journalPath(dir, db), 'utf8');

    const r = cli(['start'], db);

    expect(r.status, r.text.slice(-400)).toBe(2);
    expect(r.text).toContain('already records');
    expect(readFileSync(journalPath(dir, db), 'utf8')).toBe(before);
  }, 300_000);
});
