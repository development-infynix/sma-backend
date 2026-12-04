CREATE TABLE "checklist_days_off" (
	"from_date" date PRIMARY KEY NOT NULL,
	"days" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
-- The days off set so far become the rule from the start, so past days keep how they show now.
INSERT INTO "checklist_days_off" ("from_date", "days") SELECT DATE '2000-01-01', "value" FROM "settings" WHERE "key" = 'checklist_exempt_days' AND "value" <> '';--> statement-breakpoint
DELETE FROM "settings" WHERE "key" = 'checklist_exempt_days';
