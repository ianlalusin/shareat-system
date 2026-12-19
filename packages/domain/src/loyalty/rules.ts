/** T-734 - the loyalty business rules, read through the one rule book. Nothing about loyalty is a literal in code (Ian, 16 Dec 2026): every number is a rule with an ERP door (Business rules > Loyalty). */
import { toBusinessDate } from '@shareat/core/datetime';
import { loyaltyRepo, type Tx } from '@shareat/db';
import { loadRuleBook } from '../business-rules/rules';
import type { BusinessRuleKey } from '../business-rules/registry';

const KEYS: readonly BusinessRuleKey[] = [
  'loyalty.enabled',
  'loyalty.pesos_per_point',
  'loyalty.code_minutes',
  'loyalty.inactive_delete_enabled',
  'loyalty.login_max_tries',
  'loyalty.login_window_minutes',
  'loyalty.login_pause_minutes',
  'loyalty.card_code_minutes',
  'loyalty.card_code_length',
];

export interface LoyaltyRules {
  readonly enabled: boolean;
  readonly pesosPerPoint: number;
  readonly codeMinutes: number;
  readonly inactiveDeleteEnabled: boolean;
  readonly loginMaxTries: number;
  readonly loginWindowMinutes: number;
  readonly loginPauseMinutes: number;
  readonly cardCodeMinutes: number;
  readonly cardCodeLength: number;
}

export async function readLoyaltyRules(tx: Tx, orgId: string, onDate: string = toBusinessDate()): Promise<LoyaltyRules> {
  const b = await loadRuleBook(tx, orgId, KEYS);
  return {
    enabled: b.valueOn('loyalty.enabled', onDate).flag(),
    pesosPerPoint: b.valueOn('loyalty.pesos_per_point', onDate).count(),
    codeMinutes: b.valueOn('loyalty.code_minutes', onDate).minutes(),
    inactiveDeleteEnabled: b.valueOn('loyalty.inactive_delete_enabled', onDate).flag(),
    loginMaxTries: b.valueOn('loyalty.login_max_tries', onDate).count(),
    loginWindowMinutes: b.valueOn('loyalty.login_window_minutes', onDate).minutes(),
    loginPauseMinutes: b.valueOn('loyalty.login_pause_minutes', onDate).minutes(),
    cardCodeMinutes: b.valueOn('loyalty.card_code_minutes', onDate).minutes(),
    cardCodeLength: b.valueOn('loyalty.card_code_length', onDate).count(),
  };
}

/** Loyalty works at a store only when the organisation's master rule AND that store's own switch are on. */
export async function loyaltyOnAtStore(tx: Tx, orgId: string, storeId: string, rules?: LoyaltyRules): Promise<boolean> {
  const r = rules ?? (await readLoyaltyRules(tx, orgId));
  return r.enabled && (await loyaltyRepo.storeSwitchOn(tx, orgId, storeId));
}
