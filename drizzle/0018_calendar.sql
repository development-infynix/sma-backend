CREATE TABLE "calendar_event_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"event_id" text NOT NULL,
	"actor_id" text,
	"action" text NOT NULL,
	"from_status" text,
	"to_status" text,
	"note" text,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "calendar_events" (
	"id" text PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"status" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"created_by" text,
	"assignee_id" text,
	"salon_id" text,
	"priority" text,
	"reject_count" integer DEFAULT 0 NOT NULL,
	"previous_status" text,
	"hold_reason" text,
	"hold_until" timestamp with time zone,
	"cancel_reason" text,
	"remarks" text,
	"extension_until" timestamp with time zone,
	"extension_reason" text,
	"location" text,
	"audience_all" boolean,
	"audience_salon_ids" text[],
	"image_key" text,
	"image_name" text,
	"image_content_type" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "calendar_events_image_key_unique" UNIQUE("image_key"),
	CONSTRAINT "calendar_events_type_check" CHECK ("calendar_events"."type" in ('task', 'meeting', 'announcement')),
	CONSTRAINT "calendar_events_title_check" CHECK (length(trim("calendar_events"."title")) between 1 and 200),
	CONSTRAINT "calendar_events_description_check" CHECK ("calendar_events"."description" is null or length("calendar_events"."description") <= 5000),
	CONSTRAINT "calendar_events_window_check" CHECK ("calendar_events"."ends_at" >= "calendar_events"."starts_at"),
	CONSTRAINT "calendar_events_status_check" CHECK (("calendar_events"."type" = 'task' and "calendar_events"."status" in
             ('assigned', 'in_progress', 'on_review', 'on_hold', 'cancel_requested', 'completed', 'cancelled', 'failed'))
       or ("calendar_events"."type" in ('meeting', 'announcement') and "calendar_events"."status" in ('scheduled', 'cancelled'))),
	CONSTRAINT "calendar_events_shape_check" CHECK (("calendar_events"."type" = 'task' and "calendar_events"."priority" in ('low', 'normal', 'high')
            and "calendar_events"."location" is null and "calendar_events"."audience_all" is null and "calendar_events"."audience_salon_ids" is null
            and "calendar_events"."image_key" is null)
       or ("calendar_events"."type" = 'meeting' and "calendar_events"."location" is not null and "calendar_events"."assignee_id" is null
            and "calendar_events"."priority" is null and "calendar_events"."audience_all" is null and "calendar_events"."audience_salon_ids" is null
            and "calendar_events"."image_key" is null)
       or ("calendar_events"."type" = 'announcement' and "calendar_events"."audience_all" is not null
            and ("calendar_events"."audience_all" or coalesce(cardinality("calendar_events"."audience_salon_ids"), 0) > 0)
            and "calendar_events"."assignee_id" is null and "calendar_events"."priority" is null and "calendar_events"."location" is null)),
	CONSTRAINT "calendar_events_reject_count_check" CHECK ("calendar_events"."reject_count" >= 0),
	CONSTRAINT "calendar_events_hold_check" CHECK (("calendar_events"."status" = 'on_hold') = ("calendar_events"."hold_until" is not null)
       and ("calendar_events"."status" not in ('on_hold', 'cancel_requested') or "calendar_events"."previous_status" is not null)),
	CONSTRAINT "calendar_events_extension_check" CHECK (("calendar_events"."extension_until" is null) = ("calendar_events"."extension_reason" is null)),
	CONSTRAINT "calendar_events_image_check" CHECK (("calendar_events"."image_key" is null and "calendar_events"."image_name" is null and "calendar_events"."image_content_type" is null)
       or ("calendar_events"."image_key" is not null and "calendar_events"."image_name" is not null and "calendar_events"."image_content_type" is not null))
);
--> statement-breakpoint
CREATE TABLE "calendar_meeting_members" (
	"event_id" text NOT NULL,
	"user_id" text NOT NULL,
	CONSTRAINT "calendar_meeting_members_event_id_user_id_pk" PRIMARY KEY("event_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "calendar_event_log" ADD CONSTRAINT "calendar_event_log_event_id_calendar_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."calendar_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_event_log" ADD CONSTRAINT "calendar_event_log_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_assignee_id_users_id_fk" FOREIGN KEY ("assignee_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_salon_id_salons_id_fk" FOREIGN KEY ("salon_id") REFERENCES "public"."salons"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_meeting_members" ADD CONSTRAINT "calendar_meeting_members_event_id_calendar_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."calendar_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_meeting_members" ADD CONSTRAINT "calendar_meeting_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "calendar_event_log_event_idx" ON "calendar_event_log" USING btree ("event_id","id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "calendar_events_type_ends_at_idx" ON "calendar_events" USING btree ("type","ends_at");--> statement-breakpoint
CREATE INDEX "calendar_events_starts_at_idx" ON "calendar_events" USING btree ("starts_at");--> statement-breakpoint
CREATE INDEX "calendar_events_assignee_id_idx" ON "calendar_events" USING btree ("assignee_id");--> statement-breakpoint
CREATE INDEX "calendar_events_created_by_idx" ON "calendar_events" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "calendar_events_salon_id_idx" ON "calendar_events" USING btree ("salon_id");--> statement-breakpoint
CREATE INDEX "calendar_events_open_deadline_idx" ON "calendar_events" USING btree ("ends_at") WHERE "calendar_events"."status" in ('assigned', 'in_progress');--> statement-breakpoint
CREATE INDEX "calendar_events_hold_until_idx" ON "calendar_events" USING btree ("hold_until") WHERE "calendar_events"."status" = 'on_hold';--> statement-breakpoint
CREATE INDEX "calendar_meeting_members_user_id_idx" ON "calendar_meeting_members" USING btree ("user_id");--> statement-breakpoint
-- One Calendar menu replaces the placeholder Tasks and Notices menus (calendar-module.md D1):
-- every role that had either one gets calendar, then the old rows go.
INSERT INTO "role_menus" ("role", "menu")
SELECT DISTINCT "role", 'calendar' FROM "role_menus" WHERE "menu" IN ('tasks', 'notices')
ON CONFLICT DO NOTHING;--> statement-breakpoint
DELETE FROM "role_menus" WHERE "menu" IN ('tasks', 'notices');
