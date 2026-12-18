CREATE TABLE "deep_clean_approvals" (
	"deep_clean_id" text NOT NULL,
	"level" text NOT NULL,
	"approved_at" timestamp with time zone DEFAULT now() NOT NULL,
	"approved_by" text NOT NULL,
	"final" boolean DEFAULT false NOT NULL,
	CONSTRAINT "deep_clean_approvals_deep_clean_id_level_pk" PRIMARY KEY("deep_clean_id","level"),
	CONSTRAINT "deep_clean_approvals_level_check" CHECK ("deep_clean_approvals"."level" in ('cluster', 'admin'))
);
--> statement-breakpoint
CREATE TABLE "deep_clean_items" (
	"deep_clean_id" text NOT NULL,
	"item_id" text NOT NULL,
	"text" text NOT NULL,
	"sort" integer NOT NULL,
	"checked" boolean DEFAULT false NOT NULL,
	CONSTRAINT "deep_clean_items_deep_clean_id_item_id_pk" PRIMARY KEY("deep_clean_id","item_id")
);
--> statement-breakpoint
CREATE TABLE "deep_cleans" (
	"id" text PRIMARY KEY NOT NULL,
	"salon_id" text NOT NULL,
	"date" date NOT NULL,
	"points" integer,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"before_photo" jsonb,
	"after_photo" jsonb,
	"completed_at" timestamp with time zone,
	"completed_by" text,
	"redo_note" text,
	"redo_by" text,
	"redo_at" timestamp with time zone,
	CONSTRAINT "deep_cleans_salon_date_unique" UNIQUE("salon_id","date"),
	CONSTRAINT "deep_cleans_points_check" CHECK ("deep_cleans"."points" is null or "deep_cleans"."points" > 0),
	CONSTRAINT "deep_cleans_completed_check" CHECK (("deep_cleans"."completed_at" is null) = ("deep_cleans"."completed_by" is null))
);
--> statement-breakpoint
ALTER TABLE "deep_clean_approvals" ADD CONSTRAINT "deep_clean_approvals_deep_clean_id_deep_cleans_id_fk" FOREIGN KEY ("deep_clean_id") REFERENCES "public"."deep_cleans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deep_clean_approvals" ADD CONSTRAINT "deep_clean_approvals_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deep_clean_items" ADD CONSTRAINT "deep_clean_items_deep_clean_id_deep_cleans_id_fk" FOREIGN KEY ("deep_clean_id") REFERENCES "public"."deep_cleans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deep_cleans" ADD CONSTRAINT "deep_cleans_salon_id_salons_id_fk" FOREIGN KEY ("salon_id") REFERENCES "public"."salons"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deep_cleans" ADD CONSTRAINT "deep_cleans_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deep_cleans" ADD CONSTRAINT "deep_cleans_completed_by_users_id_fk" FOREIGN KEY ("completed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deep_cleans" ADD CONSTRAINT "deep_cleans_redo_by_users_id_fk" FOREIGN KEY ("redo_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "deep_cleans_date_idx" ON "deep_cleans" USING btree ("date");