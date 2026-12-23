/**
 * Server-only reads and display helpers for `/settings/business-rules`. T-512 (T-511 S5c).
 *
 * The page gate (`requirePageAccess('/settings/business-rules')`, `manage_business_rules`, admin only) is the READ control, and
 * `listBusinessRules` checks the same capability itself. No rule is decided here: which row is in force, the labels and the bounds all
 * come from the domain's registry and rule book.
 */
import { listBusinessRules, stockLoweringToday, type BusinessRuleChange, type BusinessRuleItem } from '@shareat/domain';
import type { Actor } from '@shareat/auth';
import { addDays, mediumBusinessDate, toBusinessDate, type BusinessDate } from '@shareat/core/datetime';
import { peso } from '../../../lib/format';
import { withOrgPrincipal } from '../../expenses/lib';

export { withOrgPrincipal };

/** The group headings, in the order the page shows them. */
export const RULE_GROUPS = [
  { namespace: 'settlement', heading: 'Settlement' },
  { namespace: 'tax', heading: 'Tax' },
  { namespace: 'pos', heading: 'POS' },
  { namespace: 'expenses', heading: 'Expense alerts' },
  { namespace: 'social', heading: 'Customer messages' },
  { namespace: 'attendance', heading: 'Camera clock-in' },
  { namespace: 'stock', heading: 'Stock' },
  { namespace: 'daily_review', heading: 'Daily review' },
  { namespace: 'customer', heading: 'Customer app' },
  { namespace: 'loyalty', heading: 'Loyalty' },
  { namespace: 'replay', heading: 'Replay v1' },
  { namespace: 'pages', heading: 'Staff pages' },
  { namespace: 'checklists', heading: 'Checklists' },
  { namespace: 'online', heading: 'Online ordering' },
] as const;

export interface RulesView {
  /** Manila today: the earliest day a new value may start. */
  readonly today: string;
  /** The day the change form starts on unless the admin picks another. */
  readonly tomorrow: string;
  /** T-673 S3: the stores the "Lower stock at each sale" setting applies to today (On AND menu-rules usage AND new POS live). */
  readonly lowersStockAt: readonly { readonly id: string; readonly name: string }[];
  /** The setting's On/Off word on the stores' own business date (the same day the store list uses), not the calendar today. */
  readonly lowersStockFlagOn: boolean;
  readonly groups: readonly { readonly key: string; readonly heading: string; readonly items: readonly BusinessRuleItem[] }[];
}

export async function rulesView(actor: Actor): Promise<RulesView> {
  const [items, lowering] = await withOrgPrincipal(actor.orgId, async (tx) => [await listBusinessRules(tx, actor), await stockLoweringToday(tx, actor)] as const);
  const today = toBusinessDate();
  return {
    today,
    tomorrow: addDays(today, 1),
    lowersStockAt: lowering.stores,
    lowersStockFlagOn: lowering.flagOn,
    groups: RULE_GROUPS.map((g) => ({ key: g.namespace, heading: g.heading, items: items.filter((i) => i.namespace === g.namespace) })),
  };
}

type RuleUnit = BusinessRuleItem['unit'];

/** The On / Off switch of a `flag` rule (T-575): the box posts "1" or "0". On first, as the default reads. */
export const FLAG_OPTIONS = [
  { value: '1', label: 'On' },
  { value: '0', label: 'Off' },
] as const;

/** '70.000000' -> '₱70.00' for money, '0.500000' -> '0.5%' for a percent, '16.000000' -> '4:00 p.m.' for an hour, '90.000000' -> '90 min' for minutes, '4.000000' -> '4 hours' (T-621), '7.000000' -> '7 days', '1.000000' -> 'On' for a flag, '1.500000' -> '1.5×' for a multiplier (T-639), '4.000000' -> '4' for a count. Exact: text surgery, no floats. */
export function showValue(unit: RuleUnit, text: string): string {
  if (unit === 'money') return peso(inputValue('money', text));
  if (unit === 'hour') {
    const h = Number(inputValue('hour', text));
    return `${h % 12 || 12}:00 ${['a.m.', 'p.m.'][Math.floor(h / 12)]}`;
  }
  if (unit === 'minutes') return `${inputValue('minutes', text)} min`;
  if (unit === 'hours') {
    const h = inputValue('hours', text);
    return `${h} ${h === '1' ? 'hour' : 'hours'}`;
  }
  if (unit === 'days') {
    const d = inputValue('days', text);
    return `${d} ${d === '1' ? 'day' : 'days'}`;
  }
  if (unit === 'flag') return inputValue('flag', text) === '0' ? 'Off' : 'On';
  if (unit === 'times') return `${inputValue('times', text)}×`;
  if (unit === 'count') return inputValue('count', text);
  return `${inputValue('percent', text)}%`;
}

/** What goes in the box: money at two places ('70.00'), a percent without trailing zeros ('0.5'), an hour, minutes, hours or days as a whole number ('4', '90', '7'), a flag as '1' or '0', a multiplier like a percent ('1.5'), a count as a whole number. */
export function inputValue(unit: RuleUnit, text: string): string {
  const [whole = '0', frac = ''] = text.split('.');
  if (unit === 'money') return `${whole}.${frac.padEnd(2, '0').slice(0, 2)}`;
  if (unit === 'hour' || unit === 'minutes' || unit === 'hours' || unit === 'days' || unit === 'count') return whole;
  if (unit === 'flag') return whole === '0' ? '0' : '1';
  const trimmed = frac.replace(/0+$/, '');
  return trimmed ? `${whole}.${trimmed}` : whole;
}

/** '2026-12-01' -> 'Dec 1, 2026'. */
export function showDay(day: string): string {
  return mediumBusinessDate(day as BusinessDate);
}

/** The ids that win a start day shared by several rows: the newest of them is in force (history is newest first, so the first of each day). */
export function sharedDayWinners(item: BusinessRuleItem): ReadonlySet<string> {
  const seen = new Map<string, { first: string; n: number }>();
  for (const c of item.history) {
    const day = seen.get(c.effectiveFrom);
    if (day) day.n += 1;
    else seen.set(c.effectiveFrom, { first: c.id, n: 1 });
  }
  return new Set([...seen.values()].filter((d) => d.n > 1).map((d) => d.first));
}

/** 'from Dec 1, 2026', or 'since the start' for the starting value (the only row nobody set, dated far in the past). */
export function fromWords(change: BusinessRuleChange): string {
  return change.setByName === null ? 'since the start' : `from ${showDay(change.effectiveFrom)}`;
}

/** The Manila day a row was made. */
export function madeOn(change: BusinessRuleChange): string {
  return showDay(toBusinessDate(change.createdAt));
}

/** The one line under the "Lower stock at each sale" rule: which stores it applies to today, in words. */
export function lowersStockWords(on: boolean, stores: readonly { name: string }[]): string {
  if (stores.length > 0) return `Applies today to: ${stores.map((s) => s.name).join(', ')}.`;
  return on ? 'Applies to no store today: a store needs its usage source set to the menu rules and its new POS live.' : 'Applies to no store while it is Off.';
}
