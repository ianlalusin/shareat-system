import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { REDACT_CENSOR, REDACT_PATHS } from '../src/logger';

/** T-760 S-21: every secret-shaped key added to the logger list is hidden, at the root and one level down. Synthetic values only. */
const ADDED = [
  'passwordHash', 'secretHash', 'lookupHash', 'v1BcryptHash', 'v1Hash', 'tokenHash', 'keyHash', 'matchToken', 'staffPasscode',
  'appSecret', 'appSecretEnc', 'verifyToken', 'verifyTokenEnc', 'pageToken', 'pageTokenEnc', 'keystore', 'oobCode',
];

function capture() {
  const lines: string[] = [];
  const log = pino({ level: 'info', redact: { paths: REDACT_PATHS, censor: REDACT_CENSOR } }, { write: (s: string) => void lines.push(s) });
  return { log, out: () => lines.join('') };
}

describe('T-760 S-21 - the logger hides the added secret-shaped keys', () => {
  it.each(ADDED)('%s is hidden at the root and nested', (key) => {
    const { log, out } = capture();
    log.info({ [key]: 'SYNTH-ROOT', ctx: { [key]: 'SYNTH-NESTED' } }, 'x');
    expect(out()).not.toMatch(/SYNTH-/);
    expect(out()).toContain(REDACT_CENSOR);
  });
  it('a plain key is still shown (the list did not become a blanket)', () => {
    const { log, out } = capture();
    log.info({ link: 'SYNTH-LINK-VISIBLE' }, 'x');
    expect(out()).toContain('SYNTH-LINK-VISIBLE');
  });
});
