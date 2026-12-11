ALTER TABLE "leaves" DROP CONSTRAINT "leaves_reason_check";--> statement-breakpoint
ALTER TABLE "leaves" ALTER COLUMN "reason" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "leaves" ADD CONSTRAINT "leaves_reason_needed_check" CHECK ("leaves"."type" = 'casual' or "leaves"."reason" is not null);--> statement-breakpoint
ALTER TABLE "leaves" ADD CONSTRAINT "leaves_reason_check" CHECK ("leaves"."reason" is null or char_length("leaves"."reason") between 1 and 1000);