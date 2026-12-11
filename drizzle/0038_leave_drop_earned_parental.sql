ALTER TABLE "leave_settings" DROP CONSTRAINT "leave_settings_types_check";--> statement-breakpoint
ALTER TABLE "leaves" DROP CONSTRAINT "leaves_type_check";--> statement-breakpoint
-- Earned / annual and maternity / paternity leave are gone: drop any leave of those types and take them off the settings.
DELETE FROM "leaves" WHERE "type" in ('earned', 'parental');--> statement-breakpoint
UPDATE "leave_settings" SET "leave_types" = array_remove(array_remove("leave_types", 'earned'), 'parental');--> statement-breakpoint
UPDATE "leave_settings" SET "leave_types" = array['casual','sick','emergency','comp_off','unpaid']::text[] WHERE cardinality("leave_types") = 0;--> statement-breakpoint
ALTER TABLE "leave_settings" ALTER COLUMN "leave_types" SET DEFAULT array['casual','sick','emergency','comp_off','unpaid']::text[];--> statement-breakpoint
ALTER TABLE "leave_settings" ADD CONSTRAINT "leave_settings_types_check" CHECK (cardinality("leave_settings"."leave_types") >= 1 and "leave_settings"."leave_types" <@ array['casual','sick','emergency','comp_off','unpaid']::text[]);--> statement-breakpoint
ALTER TABLE "leaves" ADD CONSTRAINT "leaves_type_check" CHECK ("leaves"."type" in ('casual', 'sick', 'emergency', 'comp_off', 'unpaid'));