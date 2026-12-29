ALTER TABLE "calendar_events" DROP CONSTRAINT "calendar_events_badge_check";--> statement-breakpoint
ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_badge_check" CHECK ("calendar_events"."badge" is null or ("calendar_events"."type" = 'announcement' and (
            ("calendar_events"."kind" = 'notice' and "calendar_events"."badge" in
             ('warning', 'urgent', 'reminder', 'instruction', 'policy-update', 'congratulations', 'achievements'))
            or ("calendar_events"."kind" = 'event' and "calendar_events"."badge" in
             ('offer', 'celebration', 'contest', 'training', 'launch', 'holiday', 'closure')))));