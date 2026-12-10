CREATE TABLE "leave_settings" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"notice_days" integer DEFAULT 3 NOT NULL,
	"sick_report_required" boolean DEFAULT true NOT NULL,
	"leave_types" text[] DEFAULT array['casual','sick','earned','emergency','comp_off','unpaid','parental']::text[] NOT NULL,
	"policies" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_settings_id_check" CHECK ("leave_settings"."id"),
	CONSTRAINT "leave_settings_notice_check" CHECK ("leave_settings"."notice_days" between 0 and 60),
	CONSTRAINT "leave_settings_types_check" CHECK (cardinality("leave_settings"."leave_types") >= 1 and "leave_settings"."leave_types" <@ array['casual','sick','earned','emergency','comp_off','unpaid','parental']::text[]),
	CONSTRAINT "leave_settings_policies_check" CHECK (jsonb_typeof("leave_settings"."policies") = 'array')
);
--> statement-breakpoint
ALTER TABLE "leave_activity_log" DROP CONSTRAINT "leave_activity_log_action_check";--> statement-breakpoint
ALTER TABLE "leave_settings" ADD CONSTRAINT "leave_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_activity_log" ADD CONSTRAINT "leave_activity_log_action_check" CHECK ("leave_activity_log"."action" in ('applied', 'approved', 'rejected', 'cancelled', 'attached'));--> statement-breakpoint
INSERT INTO "leave_settings" ("id", "notice_days", "sick_report_required", "policies") VALUES (true, 3, true, '[
  {"title": "Plan ahead", "text": "Apply for casual and earned leave at least the notice days before it starts, so your salon manager can move booked clients and arrange cover."},
  {"title": "Sick leave", "text": "Tell your salon manager by phone before your shift starts. Attach a doctor''s note or medical certificate; HR approves sick leave only with it."},
  {"title": "Peak season", "text": "Leave in the Onam, Vishu and Christmas weeks and in the wedding season is approved only in special cases. Apply early."},
  {"title": "Comp off", "text": "Comp off is for a weekly off or holiday you worked. Take it within 30 days of that day."},
  {"title": "Absence without leave", "text": "Being away without approved leave counts as unpaid leave and is noted on your record."}
]'::jsonb) ON CONFLICT DO NOTHING;
