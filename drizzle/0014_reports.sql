CREATE TABLE "report_steps" (
	"report_id" text NOT NULL,
	"level" text NOT NULL,
	"position" smallint NOT NULL,
	"approved_at" timestamp with time zone,
	"approved_by" text,
	"skipped" boolean DEFAULT false NOT NULL,
	CONSTRAINT "report_steps_report_id_level_pk" PRIMARY KEY("report_id","level"),
	CONSTRAINT "report_steps_position_unique" UNIQUE("report_id","position"),
	CONSTRAINT "report_steps_level_check" CHECK ("report_steps"."level" in ('manager', 'cluster', 'admin'))
);
--> statement-breakpoint
CREATE TABLE "reports" (
	"id" text PRIMARY KEY NOT NULL,
	"report_date" date NOT NULL,
	"reports" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by" text,
	"salon_id" text,
	"submitted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"edited_at" timestamp with time zone,
	"attachment_type" text,
	"attachment_url" text,
	"attachment_key" text,
	"attachment_name" text,
	"attachment_size" integer,
	"attachment_content_type" text,
	CONSTRAINT "reports_created_by_date_unique" UNIQUE("created_by","report_date"),
	CONSTRAINT "reports_attachment_key_unique" UNIQUE("attachment_key"),
	CONSTRAINT "reports_works_array_check" CHECK (jsonb_typeof("reports"."reports") = 'array'),
	CONSTRAINT "reports_attachment_type_check" CHECK ("reports"."attachment_type" is null or "reports"."attachment_type" in ('url', 'file')),
	CONSTRAINT "reports_attachment_shape_check" CHECK (("reports"."attachment_type" is null and "reports"."attachment_url" is null and "reports"."attachment_key" is null
            and "reports"."attachment_name" is null and "reports"."attachment_size" is null and "reports"."attachment_content_type" is null)
       or ("reports"."attachment_type" = 'url' and "reports"."attachment_url" is not null and "reports"."attachment_key" is null
            and "reports"."attachment_name" is null and "reports"."attachment_size" is null and "reports"."attachment_content_type" is null)
       or ("reports"."attachment_type" = 'file' and "reports"."attachment_url" is null and "reports"."attachment_key" is not null
            and "reports"."attachment_name" is not null and "reports"."attachment_size" is not null and "reports"."attachment_content_type" is not null))
);
--> statement-breakpoint
ALTER TABLE "report_steps" ADD CONSTRAINT "report_steps_report_id_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."reports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_steps" ADD CONSTRAINT "report_steps_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_salon_id_salons_id_fk" FOREIGN KEY ("salon_id") REFERENCES "public"."salons"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reports_report_date_idx" ON "reports" USING btree ("report_date");--> statement-breakpoint
CREATE INDEX "reports_created_by_idx" ON "reports" USING btree ("created_by");--> statement-breakpoint
-- Reports menu for every role that files (D9; staff included: not a locked menu for them).
INSERT INTO "role_menus" ("role", "menu") VALUES ('cluster', 'reports'), ('manager', 'reports'), ('staff', 'reports') ON CONFLICT DO NOTHING;--> statement-breakpoint
-- Approval chains at their defaults (D5); the due time starts unset.
INSERT INTO "settings" ("key", "value") VALUES ('report_chain_staff', 'manager,cluster,admin'), ('report_chain_manager', 'cluster,admin'), ('report_chain_cluster', 'admin'), ('report_due_time', '') ON CONFLICT DO NOTHING;
