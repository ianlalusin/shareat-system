/**
 * T-695 - the "What it means" sentence beside each permission on the person table. Pure: takes one row (`PermissionRowData`) and the store being looked at, returns words.
 * Exact phrases (a test pins them): "From Cashier at Lipa" - "From Cashier and Server at Lipa" - "From their role (Manager)" - "Given to this person at Lipa" -
 * "Given to this person at all their stores" - "Off for this person at Lipa (still on at Malvar)" - "Off for this person at all their stores" - "Not given".
 * An organisation-level permission drops the store part ("Given to this person", "Off for this person").
 */
import type { PermissionRowData } from '@shareat/domain';

export function roleTitle(role: string): string {
  const spaced = role.replace(/_/g, ' ').toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function joinNames(names: readonly string[]): string {
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

export function permissionSentence(row: PermissionRowData, here: { storeId: string | null; storeName: string | null }): string {
  const storeLevel = row.scope === 'store';
  const at = storeLevel && here.storeName ? ` at ${here.storeName}` : '';
  if (storeLevel && row.blockedAllStores === true) return 'Off for this person at all their stores';
  if (row.blockedHere) {
    const elsewhere = row.onStoreNames.filter((n) => n !== here.storeName);
    return `Off for this person${at}${storeLevel && elsewhere.length > 0 ? ` (still on at ${joinNames(elsewhere)})` : ''}`;
  }
  if (!row.personHere) return 'Not given';
  if (row.roleName) return `From their role (${roleTitle(row.roleName)})`;
  if (row.jobHere) return `From ${joinNames(row.jobNames)}${at}`;
  const grant = row.exceptions.find((e) => e.kind === 'grant' && (e.storeId === null || e.storeId === here.storeId));
  if (grant && storeLevel && grant.storeId === null) return 'Given to this person at all their stores';
  return `Given to this person${at}`;
}
