CREATE TABLE "record_rejections" (
	"record_id" text PRIMARY KEY NOT NULL,
	"level" text NOT NULL,
	"rejected_by" text NOT NULL,
	"rejected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"note" text NOT NULL,
	"photos" jsonb DEFAULT '[]'::jsonb NOT NULL,
	CONSTRAINT "record_rejections_level_check" CHECK ("record_rejections"."level" in ('cluster', 'admin'))
);
--> statement-breakpoint
ALTER TABLE "record_rejections" ADD CONSTRAINT "record_rejections_record_id_records_id_fk" FOREIGN KEY ("record_id") REFERENCES "public"."records"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "record_rejections" ADD CONSTRAINT "record_rejections_rejected_by_users_id_fk" FOREIGN KEY ("rejected_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;