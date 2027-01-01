/**
 * T-801 section 5 - the words of a voucher's terms: `{last day}` and `{minimum}` are filled when shown, a line with `{minimum}` is left out when there is none, any other `{...}` is refused
 * at save. Terms are words for people: no rule is ever read from them.
 */
import { formatBusinessDateTime } from '@shareat/core/datetime';
import { formatMoney, money } from '@shareat/core/money';
import { refuse } from '../shared/refusal';

export const TERMS_MAX = 2000;
const LAST_DAY = '{last day}';
const MINIMUM = '{minimum}';

/** The text as it is stored: LF line ends, trimmed; null when empty. */
export function checkTerms(raw: unknown): string | null {
  const text = typeof raw === 'string' ? raw.replace(/\r\n?/g, '\n').trim() : '';
  if (text === '') return null;
  if (text.length > TERMS_MAX) throw refuse('voucher: terms too long', `The terms can be at most ${TERMS_MAX.toLocaleString('en-US')} characters.`);
  const unknown = (text.match(/\{[^{}]*\}|[{}]/g) ?? []).find((f) => f !== LAST_DAY && f !== MINIMUM);
  if (unknown) throw refuse('voucher: unknown fill-in', `${unknown} is not a fill-in. Use {last day} or {minimum}.`);
  return text;
}

export function fillTerms(terms: string | null, o: { expiresAt: Date; minBill: string | null }): string | null {
  if (!terms) return null;
  const day = formatBusinessDateTime(o.expiresAt, { dateStyle: 'medium' });
  const out = terms
    .split('\n')
    .filter((line) => o.minBill !== null || !line.includes(MINIMUM))
    .map((line) => line.split(LAST_DAY).join(day).split(MINIMUM).join(o.minBill === null ? '' : formatMoney(money(o.minBill))))
    .join('\n');
  return out === '' ? null : out;
}
