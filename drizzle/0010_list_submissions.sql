CREATE TABLE "record_list_submissions" (
	"record_id" text NOT NULL,
	"list_id" text NOT NULL,
	"submitted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"submitted_by" text NOT NULL,
	CONSTRAINT "record_list_submissions_record_id_list_id_pk" PRIMARY KEY("record_id","list_id")
);
--> statement-breakpoint
ALTER TABLE "record_list_submissions" ADD CONSTRAINT "record_list_submissions_record_id_records_id_fk" FOREIGN KEY ("record_id") REFERENCES "public"."records"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "record_list_submissions" ADD CONSTRAINT "record_list_submissions_submitted_by_users_id_fk" FOREIGN KEY ("submitted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;