CREATE TABLE "record_items" (
	"record_id" text NOT NULL,
	"item_id" text NOT NULL,
	"list_id" text NOT NULL,
	"list_name" text NOT NULL,
	"list_sort" integer NOT NULL,
	"text" text NOT NULL,
	"sort" integer NOT NULL,
	"checked" boolean DEFAULT false NOT NULL,
	CONSTRAINT "record_items_record_id_item_id_pk" PRIMARY KEY("record_id","item_id")
);
--> statement-breakpoint
CREATE TABLE "records" (
	"id" text PRIMARY KEY NOT NULL,
	"salon_id" text NOT NULL,
	"date" date NOT NULL,
	"manager_id" text,
	"status" text DEFAULT 'open' NOT NULL,
	"submitted_at" timestamp with time zone,
	"submitted_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "records_salon_date_unique" UNIQUE("salon_id","date"),
	CONSTRAINT "records_status_check" CHECK ("records"."status" in ('open', 'submitted')),
	CONSTRAINT "records_submitted_check" CHECK (("records"."status" = 'submitted') = ("records"."submitted_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "record_items" ADD CONSTRAINT "record_items_record_id_records_id_fk" FOREIGN KEY ("record_id") REFERENCES "public"."records"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "records" ADD CONSTRAINT "records_salon_id_salons_id_fk" FOREIGN KEY ("salon_id") REFERENCES "public"."salons"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "records" ADD CONSTRAINT "records_manager_id_users_id_fk" FOREIGN KEY ("manager_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "records" ADD CONSTRAINT "records_submitted_by_users_id_fk" FOREIGN KEY ("submitted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "records_date_idx" ON "records" USING btree ("date");--> statement-breakpoint
INSERT INTO "role_menus" ("role", "menu") VALUES ('cluster', 'checklists'), ('manager', 'checklists') ON CONFLICT DO NOTHING;
--> statement-breakpoint
DELETE FROM "role_menus" WHERE "role" = 'staff' AND "menu" = 'checklists';
