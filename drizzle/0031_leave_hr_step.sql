ALTER TABLE "leave_activity_log" DROP CONSTRAINT "leave_activity_log_action_check";--> statement-breakpoint
ALTER TABLE "leaves" DROP CONSTRAINT "leaves_status_check";--> statement-breakpoint
ALTER TABLE "leaves" DROP CONSTRAINT "leaves_decided_check";--> statement-breakpoint
ALTER TABLE "leave_settings" ADD COLUMN "admin_approval" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "leaves" ADD COLUMN "hr_decided_by" text;--> statement-breakpoint
ALTER TABLE "leaves" ADD COLUMN "hr_decided_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "leaves" ADD COLUMN "hr_note" text;--> statement-breakpoint
ALTER TABLE "leaves" ADD CONSTRAINT "leaves_hr_decided_by_users_id_fk" FOREIGN KEY ("hr_decided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_activity_log" ADD CONSTRAINT "leave_activity_log_action_check" CHECK ("leave_activity_log"."action" in ('applied', 'attached', 'hr_approved', 'approved', 'rejected', 'cancelled'));--> statement-breakpoint
ALTER TABLE "leaves" ADD CONSTRAINT "leaves_hr_note_check" CHECK ("leaves"."hr_note" is null or char_length("leaves"."hr_note") <= 1000);--> statement-breakpoint
ALTER TABLE "leaves" ADD CONSTRAINT "leaves_status_check" CHECK ("leaves"."status" in ('pending', 'hr_approved', 'approved', 'rejected', 'cancelled'));--> statement-breakpoint
ALTER TABLE "leaves" ADD CONSTRAINT "leaves_decided_check" CHECK (("leaves"."status" in ('pending', 'hr_approved')) = ("leaves"."decided_at" is null));