import { index, pgTable, text, integer, boolean, check } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

export const lists = pgTable(
  'lists',
  {
    id: text('id').primaryKey(),
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    sort: integer('sort').notNull(),
    editable: boolean('editable').notNull().default(true),
  },
  (table) => [check('lists_kind_check', sql`${table.kind} in ('day', 'closing', 'deepclean')`)],
);

export const listItems = pgTable(
  'list_items',
  {
    id: text('id').primaryKey(),
    listId: text('list_id')
      .notNull()
      .references(() => lists.id),
    text: text('text').notNull(),
    sort: integer('sort').notNull(),
  },
  (table) => [index('list_items_list_id_sort_idx').on(table.listId, table.sort)],
);
