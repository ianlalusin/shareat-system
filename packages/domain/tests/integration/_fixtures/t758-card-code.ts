/**
 * T-758 (audit S-09): sign-up now needs the card code the cashier gave for THAT phone. These helpers give existing sign-up tests a GOOD code (nothing is weakened: the new tests for wrong
 * and missing codes are in t758-loyalty-card-code.test.ts). The secret is a fixed test string of the minimum length; the rules are the registry defaults (15 minutes, 8 characters)
 * unless a test sets a rule row.
 */
import type { Tx } from '@shareat/db';
import { deriveCardCode, normalizePhone, signUpMember, type SignUpInput, type WhoDiner } from '../../../src';

export const CARD_SECRET = 'test-card-code-secret-0123456789abcdef';
export const CARD_DEPS = { secret: CARD_SECRET } as const;

/** The code a cashier would give for this phone now, at the default rules (or the given ones). */
export function cardCodeFor(orgId: string, phone: string, o: { minutes?: number; length?: number; nowMs?: number } = {}): string {
  return deriveCardCode(CARD_SECRET, orgId, normalizePhone(phone) ?? phone, o.minutes ?? 15, o.length ?? 8, o.nowMs ?? Date.now());
}

/** `signUpMember` with a good code for the phone typed; the result must be a success (a failed one is a test error, so a caller can destructure `memberId`). Thrown refusals pass through unchanged. */
export async function signUpGood(tx: Tx, who: WhoDiner, input: Omit<SignUpInput, 'cardCode'>) {
  const r = await signUpMember(tx, who, { ...input, cardCode: cardCodeFor(who.orgId, input.phone) }, CARD_DEPS);
  if (!r.ok) throw new Error(`sign-up answered: ${r.sentence}`);
  return r;
}
