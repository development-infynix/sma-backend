ALTER TABLE "lists" DROP CONSTRAINT "lists_points_check";--> statement-breakpoint
ALTER TABLE "list_items" ADD COLUMN "points" integer;--> statement-breakpoint
ALTER TABLE "record_items" ADD COLUMN "points" integer;--> statement-breakpoint
ALTER TABLE "lists" DROP COLUMN "points";--> statement-breakpoint
ALTER TABLE "list_items" ADD CONSTRAINT "list_items_points_check" CHECK ("list_items"."points" is null or "list_items"."points" > 0);