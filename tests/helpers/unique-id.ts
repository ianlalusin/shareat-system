/**
 * Collision-proof suffixes for test fixture ids, codes, emails and external ids.
 *
 * `Date.now()` plus a per-process counter is NOT unique: CI runs test files in parallel workers
 * against one database, and two workers reach the same millisecond with the same counter value
 * (organizations_code_unique, person_credentials_external_id_unique). A random tail makes the
 * value unique across processes too. Pure — no DB, no env — so any test file may import it.
 * Use these instead of a bare `Date.now()` anywhere a value must be unique in a shared table.
 */
import { randomBytes } from 'node:crypto';

const hex = (): string => randomBytes(3).toString('hex');

/** `<ms><6 hex>` — letters and digits, no separators. */
export const uniqueStamp = (): string => `${Date.now()}${hex()}`;

/** `<ms in base 36><6 hex>` — shorter; for ids that were `Date.now().toString(36)`. */
export const uniqueStamp36 = (): string => `${Date.now().toString(36)}${hex()}`;

/** `<ms><6 random digits>` — digits only, for ids that must stay numeric (page ids). */
export const uniqueStampDigits = (): string => `${Date.now()}${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}`;
