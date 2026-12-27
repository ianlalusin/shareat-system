/** T-778 WO-6a: staff reads and writes of `site_store_settings` (the public reads are in `site.ts`). */
import type { Decimal } from '@shareat/core/money';
import { and, eq } from 'drizzle-orm';
import { siteStoreSettings, type SiteStoreSettingsRow } from '../../schema/site-store-settings';
import type { Tx } from '../client';

type Insert = typeof siteStoreSettings.$inferInsert;
export type SiteSettingsPatch = Partial<Omit<Insert, 'orgId' | 'storeId' | 'updatedBy' | 'updatedAt' | 'deliveryFee' | 'deliveryRadiusKm' | 'minOrder' | 'lat' | 'lng'>> & {
  deliveryFee?: Decimal<'14,2'> | null;
  deliveryRadiusKm?: Decimal<'6,2'> | null;
  minOrder?: Decimal<'14,2'> | null;
  lat?: Decimal<'9,6'> | null;
  lng?: Decimal<'9,6'> | null;
};

const at = (orgId: string, storeId: string) => and(eq(siteStoreSettings.orgId, orgId), eq(siteStoreSettings.storeId, storeId));

export async function getSettings(tx: Tx, orgId: string, storeId: string, lock = false): Promise<SiteStoreSettingsRow | null> {
  const q = tx.select().from(siteStoreSettings).where(at(orgId, storeId));
  const [row] = await (lock ? q.for('update') : q);
  return row ?? null;
}

/** False when another save made the row first. */
export async function insertSettings(tx: Tx, orgId: string, storeId: string, personId: string, patch: SiteSettingsPatch): Promise<boolean> {
  const rows = await tx.insert(siteStoreSettings).values({ ...patch, orgId, storeId, updatedBy: personId }).onConflictDoNothing().returning({ storeId: siteStoreSettings.storeId });
  return rows.length === 1;
}

export async function updateSettings(tx: Tx, orgId: string, storeId: string, personId: string, patch: SiteSettingsPatch): Promise<void> {
  await tx.update(siteStoreSettings).set({ ...patch, updatedBy: personId, updatedAt: new Date() }).where(at(orgId, storeId));
}
