/**
 * T-722 (migration 0324, docs/tasks/722-diner-live-menu.md rule 6) - the optional photo of a menu item, shown to a diner as a square thumbnail.
 *
 * One row per item. The bytes live in the file broker (`stored_files`, purpose `menu_item_photo`); this row only points at the file. It is a separate table, not a column on
 * `menu_items`, so the diner role can be granted THIS row (and never `stored_files`, which also holds staff face photos, T-659): the diner reads `item_id` and `updated_at`
 * only, and the photo's link is signed server-side under the system principal for rows of this table alone.
 *
 * NOTE: ENABLE + FORCE ROW LEVEL SECURITY, the org-isolation policy, the same-org composite FKs and the column-level grants (the diner role: SELECT id, org_id, item_id, updated_at;
 * the app: SELECT, INSERT, UPDATE (stored_file_id, updated_by, updated_at), DELETE) are hand-added in migration 0324.
 */
import { sql } from 'drizzle-orm';
import { foreignKey, pgTable, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { menuItems } from './menu';
import { organizations } from './organizations';
import { persons } from './persons';
import { storedFiles } from './stored-files';

export const menuItemPhotos = pgTable(
  'menu_item_photos',
  {
    id: uuid('id').primaryKey().default(sql`uuidv7()`),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    itemId: uuid('item_id')
      .notNull()
      .references(() => menuItems.id, { onDelete: 'restrict' }),
    storedFileId: uuid('stored_file_id')
      .notNull()
      .references(() => storedFiles.id, { onDelete: 'restrict' }),
    updatedBy: uuid('updated_by')
      .notNull()
      .references(() => persons.id, { onDelete: 'restrict' }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('menu_item_photos_item_key').on(t.itemId),
    unique('menu_item_photos_file_key').on(t.storedFileId),
    foreignKey({ columns: [t.orgId, t.itemId], foreignColumns: [menuItems.orgId, menuItems.id], name: 'menu_item_photos_item_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.storedFileId], foreignColumns: [storedFiles.orgId, storedFiles.id], name: 'menu_item_photos_file_same_org_fk' }).onDelete('restrict'),
    foreignKey({ columns: [t.orgId, t.updatedBy], foreignColumns: [persons.orgId, persons.id], name: 'menu_item_photos_updated_by_same_org_fk' }).onDelete('restrict'),
  ],
);

export type MenuItemPhotoRow = typeof menuItemPhotos.$inferSelect;
