import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * T-625 S1 - the checked-in Firebase deploy config points at v2's OWN project and the bucket stays deny-all.
 * Mutants: .firebaserc default -> the old hub project; storage.rules gains `allow read: if request.auth != null`;
 * firebase.json loses its "storage" entry (then `firebase deploy --only storage` would deploy nothing).
 */
const root = path.resolve(__dirname, '..', '..');
const read = (rel: string): string => readFileSync(path.join(root, rel), 'utf8');

describe('T-625 firebase/ deploy config', () => {
  it('.firebaserc default is shareat-system (never the shared v1 projects)', () => {
    const rc = JSON.parse(read('firebase/.firebaserc')) as { projects: Record<string, string> };
    expect(rc.projects.default).toBe('shareat-system');
    expect(Object.values(rc.projects).join(' ')).not.toMatch(/hub-v2|studio-7300228488/);
  });

  it('firebase.json deploys storage.rules next to the Firestore rules', () => {
    const cfg = JSON.parse(read('firebase/firebase.json')) as { storage?: { rules?: string }; firestore?: { rules?: string } };
    expect(cfg.storage?.rules).toBe('storage.rules');
    expect(cfg.firestore?.rules).toBe('firestore.rules');
  });

  it('storage.rules is deny-all except ONE write-only exception (T-659 S2: a terminal creates its own punch photo, nothing reads it)', () => {
    const code = read('firebase/storage.rules').split(/\r?\n/).filter((l) => !l.trim().startsWith('//')).join('\n');
    const allows = (code.match(/allow\s[^;]*;/g) ?? []).map((a) => a.replace(/\s+/g, ' '));
    // the catch-all is still deny-all, and it is the LAST statement
    expect(allows[allows.length - 1]).toBe('allow read, write: if false;');
    // the one exception is a create, and every other verb on that same path is refused flat
    expect(allows.filter((a) => /^allow create:/.test(a))).toHaveLength(1);
    expect(allows).toContain('allow read, update, delete: if false;');
    // nothing else grants anything
    expect(allows.filter((a) => !/if false;$/.test(a) && !/^allow create:/.test(a))).toEqual([]);
  });
});
