ALTER TABLE "contests" DROP CONSTRAINT "contests_period_check";--> statement-breakpoint
ALTER TABLE "contest_entries" DROP CONSTRAINT "contest_entries_submitted_by_users_id_fk";
--> statement-breakpoint
ALTER TABLE "contest_entries" DROP COLUMN "submitted_by";--> statement-breakpoint
ALTER TABLE "contests" DROP COLUMN "period";--> statement-breakpoint
ALTER TABLE "contests" DROP COLUMN "days";