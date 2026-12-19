ALTER TABLE "contest_entries" DROP CONSTRAINT "contest_entries_qty_check";--> statement-breakpoint
ALTER TABLE "contests" DROP CONSTRAINT "contests_target_check";--> statement-breakpoint
ALTER TABLE "contest_entries" DROP COLUMN "qty";--> statement-breakpoint
ALTER TABLE "contests" DROP COLUMN "item";--> statement-breakpoint
ALTER TABLE "contests" DROP COLUMN "target_qty";--> statement-breakpoint
ALTER TABLE "contests" DROP COLUMN "image";