ALTER TABLE "leave_activity_log" DROP CONSTRAINT "leave_activity_log_action_check";--> statement-breakpoint
ALTER TABLE "leaves" DROP CONSTRAINT "leaves_reason_needed_check";--> statement-breakpoint
ALTER TABLE "leaves" ADD COLUMN "worked_on" date;--> statement-breakpoint
ALTER TABLE "leave_activity_log" ADD CONSTRAINT "leave_activity_log_action_check" CHECK ("leave_activity_log"."action" in ('applied', 'attached', 'hr_approved', 'approved', 'rejected', 'cancelled', 'onsite', 'unapproved_leave', 'worked_on'));--> statement-breakpoint
ALTER TABLE "leaves" ADD CONSTRAINT "leaves_worked_on_check" CHECK ("leaves"."worked_on" is null or "leaves"."type" = 'comp_off');--> statement-breakpoint
ALTER TABLE "leaves" ADD CONSTRAINT "leaves_comp_off_day_check" CHECK ("leaves"."type" <> 'comp_off' or "leaves"."from_date" = "leaves"."to_date");--> statement-breakpoint
ALTER TABLE "leaves" ADD CONSTRAINT "leaves_reason_needed_check" CHECK ("leaves"."type" in ('casual', 'comp_off') or "leaves"."reason" is not null);