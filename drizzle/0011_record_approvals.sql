CREATE TABLE "record_approvals" (
	"record_id" text NOT NULL,
	"level" text NOT NULL,
	"approved_at" timestamp with time zone DEFAULT now() NOT NULL,
	"approved_by" text NOT NULL,
	CONSTRAINT "record_approvals_record_id_level_pk" PRIMARY KEY("record_id","level"),
	CONSTRAINT "record_approvals_level_check" CHECK ("record_approvals"."level" in ('cluster', 'admin'))
);
--> statement-breakpoint
ALTER TABLE "record_approvals" ADD CONSTRAINT "record_approvals_record_id_records_id_fk" FOREIGN KEY ("record_id") REFERENCES "public"."records"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "record_approvals" ADD CONSTRAINT "record_approvals_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;