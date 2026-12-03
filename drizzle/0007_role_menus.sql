CREATE TABLE "role_menus" (
	"role" text NOT NULL,
	"menu" text NOT NULL,
	CONSTRAINT "role_menus_role_menu_pk" PRIMARY KEY("role","menu"),
	CONSTRAINT "role_menus_role_check" CHECK ("role_menus"."role" in ('cluster', 'manager', 'staff'))
);
--> statement-breakpoint
INSERT INTO "role_menus" ("role", "menu")
SELECT r.role, unnest(r.menus) FROM (VALUES
  ('cluster', ARRAY['dashboard','sales','notifications','approvals','tasks','deepclean','notices','records','contests','incentives','salons']),
  ('manager', ARRAY['today','sales','notifications','tasks','deepclean','contests','history','staff']),
  ('staff', ARRAY['tasks','notifications'])
) AS r(role, menus);
