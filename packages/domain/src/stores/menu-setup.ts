/**
 * T-669 S3 - "Set up this store menu": a checklist of what a store still needs before it can sell from the new POS, each with a link to the screen that fixes it.
 *
 * ⛔ COMPUTED ON READ from the live tables and never stored (bible row 123, the same rule as `storeReadiness`): a stored "menu is set up" flag would go on saying yes after
 * someone retired the last table. Nothing here blocks anything; it is a guide, so every check is `blocking: false`.
 * Read with `manage_store_settings` at the store (the capability of every screen the links lead to). `ReadinessCheck` is the shape the store page already renders.
 */
import { storeMenuSetupRepo, type Tx } from '@shareat/db';
import { authorize, type Actor } from '@shareat/auth';
import { refillTimingsAreSet } from '../pos/refill-timings';
import { uuidInput } from '../pos/shared';
import type { ReadinessCheck } from './service';

/** The route each fix lives on, written once (plain literals, so a test can check each resolves to a real page without a database). */
export const MENU_SETUP_ROUTE = {
  prices: '/menu/prices',
  hours: '/menu?tab=hours',
  kitchen: '/menu?tab=kitchen',
  refill: '/menu/refill-rules',
  tablets: '/settings/tablets',
} as const;

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export async function storeMenuSetup(tx: Tx, actor: Actor, input: { storeId: string }): Promise<ReadinessCheck[]> {
  const storeId = uuidInput(input.storeId, 'That store');
  await authorize(tx, actor, 'manage_store_settings', { storeId });
  const orgId = actor.orgId;
  const priced = await storeMenuSetupRepo.countPricedVariants(tx, orgId, storeId);
  const dayparts = await storeMenuSetupRepo.countActiveDayparts(tx, orgId, storeId);
  const stations = await storeMenuSetupRepo.countActiveKitchenStations(tx, orgId, storeId);
  const routes = await storeMenuSetupRepo.countKitchenRoutes(tx, orgId, storeId);
  const tables = await storeMenuSetupRepo.countActiveTables(tx, orgId, storeId);
  const tablets = await storeMenuSetupRepo.countLiveTablets(tx, orgId, storeId);
  const refillSet = await refillTimingsAreSet(tx, orgId, storeId);
  const q = `?store=${storeId}`;

  return [
    {
      key: 'prices',
      label: 'Items are priced for this store',
      ok: priced > 0,
      kind: 'manual',
      blocking: false,
      detail: priced > 0 ? `${plural(priced, 'item size', 'item sizes')} priced here.` : 'Nothing is priced at this store yet, so the till has nothing to sell.',
      remedy: { href: `${MENU_SETUP_ROUTE.prices}${q}`, label: 'Set prices →' },
    },
    {
      key: 'hours',
      label: 'Menu hours are set',
      ok: dayparts > 0,
      kind: 'manual',
      blocking: false,
      detail: dayparts > 0 ? `${plural(dayparts, 'set of hours', 'sets of hours')}, like Lunch and Dinner.` : 'No lunch or dinner hours yet. Without them every price applies all day.',
      remedy: { href: `${MENU_SETUP_ROUTE.hours}${q}`, label: 'Set menu hours →' },
    },
    {
      key: 'kitchen',
      label: 'Kitchen stations are set up and items routed',
      ok: stations > 0 && routes > 0,
      kind: 'manual',
      blocking: false,
      detail:
        stations > 0 && routes > 0
          ? `${plural(stations, 'station', 'stations')}, ${plural(routes, 'item routed', 'items routed')}.`
          : stations === 0
            ? 'No kitchen station yet, so an order has no screen or slip to go to.'
            : 'Stations exist but no item is routed to one yet.',
      remedy: { href: `${MENU_SETUP_ROUTE.kitchen}${q}`, label: 'Set up the kitchen →' },
    },
    {
      key: 'tables',
      label: 'Tables are added',
      ok: tables > 0,
      kind: 'manual',
      blocking: false,
      detail: tables > 0 ? `${plural(tables, 'table', 'tables')}.` : 'No tables yet. Add them in the Tables section further down this page.',
      remedy: { href: `/admin/stores/${storeId}`, label: 'Add tables →' },
    },
    {
      key: 'refill',
      label: 'Refill rules are set',
      ok: refillSet,
      kind: 'manual',
      blocking: false,
      detail: refillSet ? 'This store has its own refill timings.' : 'Not set yet: the company defaults apply (60 seconds between refills, 10 minutes in the kitchen, 20 for the first serving).',
      remedy: { href: `${MENU_SETUP_ROUTE.refill}${q}`, label: 'Set refill rules →' },
    },
    {
      key: 'tablet',
      label: 'A cashier tablet is set up',
      ok: tablets > 0,
      kind: 'manual',
      blocking: false,
      detail: tablets > 0 ? `${plural(tablets, 'tablet', 'tablets')} paired.` : 'No tablet is paired to this store yet.',
      remedy: { href: MENU_SETUP_ROUTE.tablets, label: 'Set up a tablet →' },
    },
  ];
}
