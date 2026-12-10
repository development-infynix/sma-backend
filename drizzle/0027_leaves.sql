CREATE TABLE "leave_activity_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"leave_id" text NOT NULL,
	"actor_id" text,
	"action" text NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_activity_log_action_check" CHECK ("leave_activity_log"."action" in ('applied', 'approved', 'rejected', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "leaves" (
	"id" text PRIMARY KEY NOT NULL,
	"person_id" text NOT NULL,
	"applied_by" text NOT NULL,
	"salon_id" text,
	"type" text NOT NULL,
	"from_date" date NOT NULL,
	"to_date" date NOT NULL,
	"half" text DEFAULT 'full' NOT NULL,
	"reason" text NOT NULL,
	"contact" text,
	"cover" text,
	"attachment_key" text,
	"attachment_name" text,
	"attachment_size" integer,
	"attachment_content_type" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leaves_attachment_key_unique" UNIQUE("attachment_key"),
	CONSTRAINT "leaves_type_check" CHECK ("leaves"."type" in ('casual', 'sick', 'earned', 'emergency', 'comp_off', 'unpaid', 'parental')),
	CONSTRAINT "leaves_half_check" CHECK ("leaves"."half" in ('full', 'first', 'second')),
	CONSTRAINT "leaves_status_check" CHECK ("leaves"."status" in ('pending', 'approved', 'rejected', 'cancelled')),
	CONSTRAINT "leaves_range_check" CHECK ("leaves"."to_date" >= "leaves"."from_date" and "leaves"."to_date" - "leaves"."from_date" < 60),
	CONSTRAINT "leaves_half_day_check" CHECK ("leaves"."half" = 'full' or "leaves"."from_date" = "leaves"."to_date"),
	CONSTRAINT "leaves_decided_check" CHECK (("leaves"."status" = 'pending') = ("leaves"."decided_at" is null)),
	CONSTRAINT "leaves_reason_check" CHECK (char_length("leaves"."reason") between 1 and 1000),
	CONSTRAINT "leaves_contact_check" CHECK ("leaves"."contact" is null or char_length("leaves"."contact") <= 40),
	CONSTRAINT "leaves_cover_check" CHECK ("leaves"."cover" is null or char_length("leaves"."cover") <= 200),
	CONSTRAINT "leaves_note_check" CHECK ("leaves"."decision_note" is null or char_length("leaves"."decision_note") <= 1000)
);
--> statement-breakpoint
ALTER TABLE "leave_activity_log" ADD CONSTRAINT "leave_activity_log_leave_id_leaves_id_fk" FOREIGN KEY ("leave_id") REFERENCES "public"."leaves"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_activity_log" ADD CONSTRAINT "leave_activity_log_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leaves" ADD CONSTRAINT "leaves_person_id_users_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leaves" ADD CONSTRAINT "leaves_applied_by_users_id_fk" FOREIGN KEY ("applied_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leaves" ADD CONSTRAINT "leaves_salon_id_salons_id_fk" FOREIGN KEY ("salon_id") REFERENCES "public"."salons"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leaves" ADD CONSTRAINT "leaves_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "leave_activity_log_leave_idx" ON "leave_activity_log" USING btree ("leave_id","id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "leaves_person_from_idx" ON "leaves" USING btree ("person_id","from_date");--> statement-breakpoint
CREATE INDEX "leaves_salon_from_idx" ON "leaves" USING btree ("salon_id","from_date");--> statement-breakpoint
CREATE INDEX "leaves_status_from_idx" ON "leaves" USING btree ("status","from_date");--> statement-breakpoint
-- Leaves is on for every role that applies (leave-module.md L17); HR has it since 0026.
INSERT INTO "role_menus" ("role", "menu") VALUES ('cluster', 'leaves'), ('manager', 'leaves'), ('staff', 'leaves') ON CONFLICT DO NOTHING;
