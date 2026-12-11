ALTER TABLE "leave_activity_log" DROP CONSTRAINT "leave_activity_log_action_check";--> statement-breakpoint
ALTER TABLE "leaves" ADD COLUMN "attendance" text;--> statement-breakpoint
ALTER TABLE "leaves" ADD COLUMN "attendance_by" text;--> statement-breakpoint
ALTER TABLE "leaves" ADD COLUMN "attendance_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "leaves" ADD CONSTRAINT "leaves_attendance_by_users_id_fk" FOREIGN KEY ("attendance_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_activity_log" ADD CONSTRAINT "leave_activity_log_action_check" CHECK ("leave_activity_log"."action" in ('applied', 'attached', 'hr_approved', 'approved', 'rejected', 'cancelled', 'onsite', 'unapproved_leave'));--> statement-breakpoint
ALTER TABLE "leaves" ADD CONSTRAINT "leaves_attendance_check" CHECK ("leaves"."attendance" is null or ("leaves"."attendance" in ('onsite', 'unapproved') and "leaves"."status" = 'rejected'));