/**
 * T-654 S2 (migration 0297, docs/tasks/654-social-inbox-and-sold-out.md) - "Sold out today" on the POS.
 *
 * One row says: at this store, this menu item (or one size of it) is sold out for THIS business day. It applies only to its `business_date`: nothing is cleared at day end and
 * tomorrow's menu is simply a new business date with no row (no cron). `cleared_at` set means staff pressed "Available again" before the day ended.
 *
 * NOTE: ENABLE + FORCE ROW LEVEL SECURITY, the org-isolation policy, the same-org composite FKs, the cleared-pair CHECK, the partial UNIQUE INDEX on
 * (store, item, COALESCE(variant, the nil uuid), business_date) WHERE cleared_at IS NULL (an expression index drizzle cannot say: "one ACTIVE row per store, item, size and day", the
 * whole item being variant NULL) and the column-level UPDATE grant (cleared_*) are hand-added in migration 0297. No DELETE is granted: a sold-out mark is a fact about a day.
 */
import { sql } from 'drizzle-orm';
import { check, date, foreignKey, index, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { menuItemVariants, menuItems } from './menu';
import { organizations } from './organizations';
import { persons } from './persons';
import { stores } from './stores';

export const MENU_SOLD_OUT_REASONS = ['manual', 'auto_stock'] as const;
export type MenuSoldOutReason = (typeof MENU_SOLD_OUT_REASONS)[number];

export const menuSoldOut = pgTable(
  'menu_sold_out',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    storeId: uuid('store_id')
      .notNull()
      .references(() => stores.id, { onDelete: 'restrict' }),
    menuItemId: uuid('menu_item_id')
      .notNull()
      .references(() => menuItems.id, { onDelete: 'restrict' }),
    /** NULL = the whole item (every size). */
    variantId: uuid('variant_id').references(() => menuItemVariants.id, { onDelete: 'restrict' }),
    /** The store's business day (the POS rule: the day starts at pos.business_day_start_hour and never goes back past a day close). */
    businessDate: date('business_date').notNull(),
    setByPersonId: uuid('set_by_person_id')
      .notNull()
      .references(() => persons.id, { onDelete: 'restrict' }),
    setAt: timestamp('set_at', { withTimezone: true }).notNull().defaultNow(),
    clearedByPersonId: uuid('cleared_by_person_id').references(() => persons.id, { onDelete: 'restrict' }),
    clearedAt: timestamp('cleared_at', { withTimezone: true }),
    /** T-673 S2, migration 0309: 'manual' = a person marked it; 'auto_stock' = the system did, because stock reached zero (only these are ever cleared by the system). */
    reason: text('reason', { enum: MENU_SOLD_OUT_REASONS }).notNull().default('manual'),
  },
  (t) => [
    unique('menu_sold_out_org_id_unique').on(t.orgId, t.id),
    index('menu_sold_out_store_date_idx').on(t.storeId, t.businessDate),
    // NOTE: menu_sold_out_active_unique UNIQUE (store_id, menu_item_id, COALESCE(variant_id, nil uuid), business_date) WHERE cleared_at IS NULL, hand-added in migration 0297.
    check('menu_sold_out_reason_check', sql`${t.reason} in ('manual','auto_stock')`),
    check('menu_sold_out_cleared_pair_check', sql`(${t.clearedAt} is null) = (${t.clearedByPersonId} is null)`),
    foreignKey({ columns: [t.orgId, t.storeId], foreignColumns: [stores.orgId, stores.id], name: 'menu_sold_out_store_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.menuItemId], foreignColumns: [menuItems.orgId, menuItems.id], name: 'menu_sold_out_item_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.variantId], foreignColumns: [menuItemVariants.orgId, menuItemVariants.id], name: 'menu_sold_out_variant_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.setByPersonId], foreignColumns: [persons.orgId, persons.id], name: 'menu_sold_out_set_by_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.clearedByPersonId], foreignColumns: [persons.orgId, persons.id], name: 'menu_sold_out_cleared_by_same_org_fk' }).onDelete('restrict'),
  ],
);

export type MenuSoldOutRow = typeof menuSoldOut.$inferSelect;
