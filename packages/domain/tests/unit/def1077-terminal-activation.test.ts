import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const INGESTOR = readFileSync(join(__dirname, '..', '..', 'src', 'sync', 'ingestor.ts'), 'utf8');
const codeOnly = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

describe('DEF-1077: ingestor activates unactivated pasted-token terminals on first punch', () => {
  it('calls activateTerminal guarded by !terminal.activatedAt before touchLastSeen', () => {
    const code = codeOnly(INGESTOR);
    expect(code).toMatch(/import\s*\{\s*activateTerminal\s*\}\s*from\s*'\.\.\/attendance\/terminals'/);
    const guardIdx = code.indexOf('if (!terminal.activatedAt)');
    const activateIdx = code.indexOf('activateTerminal(tx, { terminalId: terminal.id })');
    const touchIdx = code.indexOf('clockTerminalsRepo.touchLastSeen(tx, terminal.id');
    expect(guardIdx).toBeGreaterThan(-1);
    expect(activateIdx).toBeGreaterThan(guardIdx);
    expect(touchIdx).toBeGreaterThan(activateIdx);
  });
});
