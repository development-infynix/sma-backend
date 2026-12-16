INSERT INTO "role_menus" ("role", "menu")
SELECT DISTINCT "role", 'notices' FROM "role_menus" WHERE "menu" = 'calendar' AND "role" <> 'hr'
ON CONFLICT DO NOTHING;
