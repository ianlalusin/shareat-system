import { describe, expect, it } from 'vitest';
import { tocFault, uploadVerificationFault } from '../../scripts/lib/backup/run-backup';

/** T-663 S-20 - the backup's own checks tell their causes apart. MUTANT: the old one-sentence "upload verification failed" / "failed or found no entries". */
describe('uploadVerificationFault', () => {
  it('head missing / size mismatch / sha mismatch / ok are four different answers', () => {
    const missing = uploadVerificationFault('k', null, 10, 'h');
    const size = uploadVerificationFault('k', { size: 9, meta: { sha256: 'h' } }, 10, 'h');
    const sha = uploadVerificationFault('k', { size: 10, meta: { sha256: 'x' } }, 10, 'h');
    expect(missing).toMatch(/missing from the store/);
    expect(size).toMatch(/size mismatch/);
    expect(sha).toMatch(/sha256 mismatch/);
    expect(new Set([missing, size, sha]).size).toBe(3);
    expect(uploadVerificationFault('k', { size: 10, meta: { sha256: 'h' } }, 10, 'h')).toBeNull();
  });
});
describe('tocFault', () => {
  it('a non-zero exit is not an empty dump', () => {
    expect(tocFault(1, 0)).toMatch(/failed \(exit 1\)/);
    expect(tocFault(0, 0)).toMatch(/dump is empty/);
    expect(tocFault(0, 3)).toBeNull();
  });
});
