ALTER TABLE "users" DROP CONSTRAINT "users_role_check";--> statement-breakpoint
ALTER TABLE "role_menus" DROP CONSTRAINT "role_menus_role_check";--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_role_check" CHECK ("users"."role" in ('admin', 'cluster', 'manager', 'staff', 'hr'));--> statement-breakpoint
ALTER TABLE "role_menus" ADD CONSTRAINT "role_menus_role_check" CHECK ("role_menus"."role" in ('cluster', 'manager', 'staff', 'hr'));--> statement-breakpoint
-- HR starts with Leaves, the only menu it may have (leave-module.md L17). The other roles get
-- Leaves when its screens are built, so nobody sees an empty menu in the meantime.
INSERT INTO "role_menus" ("role", "menu") VALUES ('hr', 'leaves') ON CONFLICT DO NOTHING;
