/**
 * T-701 S3: a price setup's rule in the words a person reads. Pure, so a test can pin it.
 * Fixed is a peso price; Cost + ₱ and Cost + % add to the item's cost (costBasisFor, labour included). A negative figure is a discount: "Cost - 5%".
 */
import { peso } from '@/lib/format';

export type SetupMode = 'fixed' | 'fixed_markup' | 'percent_markup';

const plain = (v: string): string => (v.includes('.') ? v.replace(/0+$/, '').replace(/\.$/, '') : v);

export function setupRuleText(mode: SetupMode | null, rate: string | null): string {
  if (!mode || rate === null) return 'No rule yet - add one';
  const negative = rate.startsWith('-');
  const abs = negative ? rate.slice(1) : rate;
  const pesos = abs.replace(/(\.\d\d)\d*$/, '$1'); // numeric(14,4) keeps 44.0000; a peso figure has two places
  if (mode === 'fixed') return peso(pesos);
  const sign = negative ? '-' : '+';
  return mode === 'percent_markup' ? `Cost ${sign} ${plain(abs)}%` : `Cost ${sign} ${peso(pesos)}`;
}

/** The figure typed into the Edit, from what is stored: peso figures at two places, a percent without trailing zeros. */
export function setupFigureInput(mode: SetupMode | null, rate: string | null): string {
  if (!mode || rate === null) return '';
  return mode === 'percent_markup' ? plain(rate) : Number(rate).toFixed(2);
}
