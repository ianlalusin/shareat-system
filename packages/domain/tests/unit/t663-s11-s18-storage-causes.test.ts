import { describe, expect, it } from 'vitest';
import { storageFaultReason } from '../../src/files/storage-fault';
import { storedUploadFailureOf, StoredUploadUnavailableError } from '../../src/settlement-intake/stored-upload';

/**
 * T-663 S-11 / S-18 - a storage failure is told by cause: gone / bucket / credentials / network. MUTANT: every storage error answers 'not_found' (an outage reads as a deleted file).
 */
describe('storageFaultReason', () => {
  const e = (message: string, code?: string | number) => Object.assign(new Error(message), code === undefined ? {} : { code });
  it.each([
    [e('No such object: b/o', 404), 'not_found'],
    [e('storage: x does not exist'), 'not_found'],
    [e('The specified bucket does not exist.', 404), 'bucket'],
    [e('caller does not have permission', 403), 'credentials'],
    [e('Could not load the default credentials'), 'credentials'],
    [e('getaddrinfo ENOTFOUND storage.googleapis.com', 'ENOTFOUND'), 'network'],
    [e('socket hang up', 'ECONNRESET'), 'network'],
    [new TypeError('boom'), 'unknown'],
  ])('%#', (err, reason) => expect(storageFaultReason(err)).toBe(reason));
  it('never returns the message (nothing to leak)', () => {
    expect(storageFaultReason(e('gs://secret-bucket/path/key.pem not found'))).toBe('not_found');
  });
});

describe('storedUploadFailureOf', () => {
  it('outage and credentials are their own reasons; anything else is the reader refusing', () => {
    expect(storedUploadFailureOf(new StoredUploadUnavailableError('storage_unavailable'))).toBe('storage_unavailable');
    expect(storedUploadFailureOf(new StoredUploadUnavailableError('storage_credentials'))).toBe('storage_credentials');
    expect(storedUploadFailureOf(new Error('The column is missing'))).toBe('reader_refused');
  });
});
