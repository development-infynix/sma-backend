CREATE TABLE "settings_log" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "settings_log_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"action" text NOT NULL,
	"actor_id" text NOT NULL,
	"actor_name" text NOT NULL,
	"actor_role" text NOT NULL,
	"actor_salon_id" text,
	"subject_type" text,
	"subject_id" text,
	"subject_name" text,
	"subject_role" text,
	"from_salon_id" text,
	"from_salon_name" text,
	"to_salon_id" text,
	"to_salon_name" text,
	"details" jsonb
);
--> statement-breakpoint
CREATE INDEX "settings_log_actor_id_idx" ON "settings_log" USING btree ("actor_id");--> statement-breakpoint
CREATE INDEX "settings_log_actor_salon_id_idx" ON "settings_log" USING btree ("actor_salon_id");--> statement-breakpoint
CREATE INDEX "settings_log_from_salon_id_idx" ON "settings_log" USING btree ("from_salon_id");--> statement-breakpoint
CREATE INDEX "settings_log_to_salon_id_idx" ON "settings_log" USING btree ("to_salon_id");--> statement-breakpoint
CREATE INDEX "settings_log_subject_id_idx" ON "settings_log" USING btree ("subject_id");