ALTER TABLE "calendar_events" DROP CONSTRAINT "calendar_events_status_check";--> statement-breakpoint
ALTER TABLE "calendar_events" DROP CONSTRAINT "calendar_events_shape_check";--> statement-breakpoint
ALTER TABLE "calendar_events" ADD COLUMN "kind" text;--> statement-breakpoint
-- Announcements so far are dated: they become events (notices are new).
UPDATE "calendar_events" SET "kind" = 'event' WHERE "type" = 'announcement';--> statement-breakpoint
ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_status_check" CHECK (("calendar_events"."type" = 'task' and "calendar_events"."status" in
             ('assigned', 'in_progress', 'on_review', 'on_hold', 'cancel_requested', 'completed', 'cancelled', 'failed'))
       or ("calendar_events"."type" = 'meeting' and "calendar_events"."status" in ('scheduled', 'cancelled'))
       or ("calendar_events"."type" = 'announcement' and "calendar_events"."kind" = 'event' and "calendar_events"."status" in ('scheduled', 'cancelled'))
       or ("calendar_events"."type" = 'announcement' and "calendar_events"."kind" = 'notice' and "calendar_events"."status" in ('published', 'revoked')));--> statement-breakpoint
ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_shape_check" CHECK (("calendar_events"."type" = 'task' and "calendar_events"."priority" in ('low', 'normal', 'high') and "calendar_events"."kind" is null
            and "calendar_events"."location" is null and "calendar_events"."audience_all" is null and "calendar_events"."audience_salon_ids" is null
            and "calendar_events"."image_key" is null)
       or ("calendar_events"."type" = 'meeting' and "calendar_events"."location" is not null and "calendar_events"."assignee_id" is null and "calendar_events"."kind" is null
            and "calendar_events"."priority" is null and "calendar_events"."audience_all" is null and "calendar_events"."audience_salon_ids" is null
            and "calendar_events"."image_key" is null)
       or ("calendar_events"."type" = 'announcement' and "calendar_events"."kind" in ('notice', 'event') and "calendar_events"."audience_all" is not null
            and ("calendar_events"."audience_all" or coalesce(cardinality("calendar_events"."audience_salon_ids"), 0) > 0)
            and "calendar_events"."assignee_id" is null and "calendar_events"."priority" is null and "calendar_events"."location" is null));