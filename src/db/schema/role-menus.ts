import { check, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

/** The sidebar menus each role may use (BR-42). A row means the menu is on; admin has no rows. */
export const roleMenus = pgTable(
  'role_menus',
  {
    role: text('role').notNull(),
    menu: text('menu').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.role, table.menu] }),
    check('role_menus_role_check', sql`${table.role} in ('cluster', 'manager', 'staff', 'hr')`),
  ],
);
