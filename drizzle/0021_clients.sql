CREATE TABLE "client_activity_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"actor_id" text,
	"action" text NOT NULL,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "client_activity_log_action_check" CHECK ("client_activity_log"."action" in ('created', 'updated'))
);
--> statement-breakpoint
CREATE TABLE "client_imports" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"file_name" text NOT NULL,
	"status" text DEFAULT 'processing' NOT NULL,
	"row_count" integer NOT NULL,
	"added_count" integer DEFAULT 0 NOT NULL,
	"duplicate_count" integer DEFAULT 0 NOT NULL,
	"skipped_count" integer DEFAULT 0 NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "client_imports_name_check" CHECK (length(trim("client_imports"."name")) between 1 and 120),
	CONSTRAINT "client_imports_file_name_check" CHECK (length(trim("client_imports"."file_name")) between 1 and 255),
	CONSTRAINT "client_imports_status_check" CHECK ("client_imports"."status" in ('processing', 'completed', 'failed')),
	CONSTRAINT "client_imports_row_count_check" CHECK ("client_imports"."row_count" between 0 and 500)
);
--> statement-breakpoint
CREATE TABLE "clients" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text,
	"phone" text,
	"custom_fields" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"source" text NOT NULL,
	"import_id" text,
	"salon_id" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "clients_name_check" CHECK (length(trim("clients"."name")) between 1 and 200),
	CONSTRAINT "clients_email_check" CHECK ("clients"."email" is null or ("clients"."email" = lower(trim("clients"."email")) and length("clients"."email") between 3 and 320)),
	CONSTRAINT "clients_phone_check" CHECK ("clients"."phone" is null or "clients"."phone" ~ '^[0-9]{7,15}$'),
	CONSTRAINT "clients_contact_check" CHECK ("clients"."email" is not null or "clients"."phone" is not null),
	CONSTRAINT "clients_custom_fields_check" CHECK (jsonb_typeof("clients"."custom_fields") = 'object'),
	CONSTRAINT "clients_source_check" CHECK ("clients"."source" in ('manual', 'imported'))
);
--> statement-breakpoint
ALTER TABLE "client_activity_log" ADD CONSTRAINT "client_activity_log_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_activity_log" ADD CONSTRAINT "client_activity_log_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_imports" ADD CONSTRAINT "client_imports_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clients" ADD CONSTRAINT "clients_import_id_client_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."client_imports"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clients" ADD CONSTRAINT "clients_salon_id_salons_id_fk" FOREIGN KEY ("salon_id") REFERENCES "public"."salons"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clients" ADD CONSTRAINT "clients_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "client_activity_log_client_idx" ON "client_activity_log" USING btree ("client_id","id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "client_imports_created_at_idx" ON "client_imports" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "clients_email_key" ON "clients" USING btree ("email") WHERE "clients"."email" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "clients_phone_key" ON "clients" USING btree ("phone") WHERE "clients"."phone" is not null;--> statement-breakpoint
CREATE INDEX "clients_created_at_idx" ON "clients" USING btree ("created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "clients_import_id_idx" ON "clients" USING btree ("import_id");--> statement-breakpoint
-- The new Clients menu (clients-module.md D7): on for cluster and salon managers; staff start off.
INSERT INTO "role_menus" ("role", "menu") VALUES ('cluster', 'clients'), ('manager', 'clients')
ON CONFLICT DO NOTHING;