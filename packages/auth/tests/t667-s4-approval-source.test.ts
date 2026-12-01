import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * T-667 S4 - manager PIN approvals need no set-up. Source guards for the two rules a behavioural test cannot see cheaply:
 *  1. Authority is computed IN FULL on every path (no short-circuit), so what a refusal costs does not say why it refused.
 *  2. The bucket a wrong PIN charges is the SIGNED-IN CASHIER's (`cashierPersonId`), and no terminal link feeds the formula.
 * Mutants (each red, then reverted): turn `isAdmin`/`holdsCapability` into a short-circuit; re-add a terminal-link term; charge the approver.
 */
const SRC = readFileSync(join(__dirname, '..', 'src', 'pos-approval.ts'), 'utf8');
const code = SRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

describe('verifyPosManagerApproval (source)', () => {
  it('computes every authority term unconditionally, each on its own awaited line before the verdict', () => {
    for (const term of ['verifyPin(pin, credential.secretHash)', 'personIsActiveAdmin(', "can(lookupTx, owner, 'approve_pos_correction'", 'personMaySignInToOrg(', 'personIsTerminal(']) {
      const line = code.split('\n').find((l) => l.includes(term));
      expect(line, term).toBeDefined();
      expect(line, `${term} must be a plain await, not behind ?: or &&`).toMatch(/^\s*const \w+ = await [\w.]+\(/);
      expect(line, term).not.toMatch(/\?|&&|\|\|/);
    }
    expect(code.indexOf('personIsTerminal(')).toBeLessThan(code.indexOf('if (!(verified'));
  });

  it('the verdict has no terminal-link term and reads no pos_terminal_links', () => {
    expect(code).not.toMatch(/terminalOk|terminalIsCredentialedToStore|posTerminalLinksRepo|terminalPersonId/);
  });

  it('a wrong PIN is charged to the cashier (both the lookup and the held-event miss)', () => {
    expect(code.match(/bucket: \{ actor: cashierPersonId \}/g)).toHaveLength(1);
    expect(code).toMatch(/bucket: \{ actor: input\.cashierPersonId \}/);
  });
});
