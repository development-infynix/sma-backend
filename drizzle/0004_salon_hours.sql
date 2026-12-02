ALTER TABLE "salons" ADD COLUMN "open_time" text;--> statement-breakpoint
ALTER TABLE "salons" ADD COLUMN "close_time" text;--> statement-breakpoint
ALTER TABLE "salons" ADD CONSTRAINT "salons_open_time_check" CHECK ("salons"."open_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');--> statement-breakpoint
ALTER TABLE "salons" ADD CONSTRAINT "salons_close_time_check" CHECK ("salons"."close_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');--> statement-breakpoint
ALTER TABLE "salons" ADD CONSTRAINT "salons_hours_check" CHECK ("salons"."close_time" > "salons"."open_time");