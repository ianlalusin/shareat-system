import { describe, expect, it } from 'vitest';
import { EASY_PIN_SENTENCE, isEasyPin } from '@shareat/core/pin-rules';
import { STAFF_PIN_RULES, checkField } from '@shareat/domain/field-rules';

/**
 * T-761 S2 - easy PINs are refused. One unit test over the rule and the field rule the two forms share; the callers' actions are in
 * apps/erp/tests/integration/t761-s2-easy-pin-actions.test.ts. Each assertion names the mutant that turns it red.
 */
describe('isEasyPin', () => {
  it('refuses one digit six times, and a run up or down by one (no wrap-around)', () => {
    // mutant: the repeat arm is removed
    for (const p of ['000000', '111111', '999999', '555555']) expect(isEasyPin(p), p).toBe(true);
    // mutant: the upward run is removed
    for (const p of ['123456', '012345', '234567', '456789']) expect(isEasyPin(p), p).toBe(true);
    // mutant: the downward run is removed
    for (const p of ['654321', '987654', '543210', '876543']) expect(isEasyPin(p), p).toBe(true);
  });

  it('lets everything else through, including near misses and wrap-around', () => {
    // mutant: the rule treats "mostly a run" or a wrap-around as easy
    for (const p of ['135791', '123457', '123455', '111112', '901234', '678901', '123321', '121212', '246810', '112233']) expect(isEasyPin(p), p).toBe(false);
  });

  it('does not judge what is not six digits: the length rule owns that', () => {
    for (const p of ['', '1', '12345', '1234567', 'abcdef', '12345a', '111 11']) expect(isEasyPin(p), p).toBe(false);
  });
});

describe('the PIN field rule', () => {
  it('speaks the one sentence for an easy PIN, and the length sentence for a short one', () => {
    // mutant: `easyPin` is dropped from STAFF_PIN_RULES (the screen would accept what setPin then refuses)
    const easy = checkField(STAFF_PIN_RULES.pin, '123456');
    expect(easy.ok).toBe(false);
    if (!easy.ok) expect(easy.requirement).toBe(EASY_PIN_SENTENCE);
    expect(EASY_PIN_SENTENCE).toBe('Choose a PIN that is harder to guess.');
    const short = checkField(STAFF_PIN_RULES.pin, '12345');
    expect(short.ok).toBe(false);
    if (!short.ok) expect(short.requirement).toBe('A PIN must be exactly 6 digits.');
    expect(checkField(STAFF_PIN_RULES.pin, '135791')).toEqual({ ok: true, value: '135791' });
  });
});
