ALTER TABLE "leaves" DROP CONSTRAINT "leaves_contact_check";--> statement-breakpoint
ALTER TABLE "leaves" DROP CONSTRAINT "leaves_cover_check";--> statement-breakpoint
ALTER TABLE "leaves" DROP COLUMN "contact";--> statement-breakpoint
ALTER TABLE "leaves" DROP COLUMN "cover";