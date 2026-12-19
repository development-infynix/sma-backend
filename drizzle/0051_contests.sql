CREATE TABLE "contest_entries" (
	"id" text PRIMARY KEY NOT NULL,
	"contest_id" text NOT NULL,
	"salon_id" text NOT NULL,
	"user_id" text NOT NULL,
	"submitted_by" text NOT NULL,
	"date" date NOT NULL,
	"qty" integer NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"photos" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"verified_by" text,
	"verified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contest_entries_qty_check" CHECK ("contest_entries"."qty" between 1 and 50),
	CONSTRAINT "contest_entries_status_check" CHECK ("contest_entries"."status" in ('pending', 'verified', 'rejected')),
	CONSTRAINT "contest_entries_verified_check" CHECK (("contest_entries"."status" = 'pending') = ("contest_entries"."verified_by" is null) and ("contest_entries"."verified_by" is null) = ("contest_entries"."verified_at" is null))
);
--> statement-breakpoint
CREATE TABLE "contest_salons" (
	"contest_id" text NOT NULL,
	"salon_id" text NOT NULL,
	CONSTRAINT "contest_salons_contest_id_salon_id_pk" PRIMARY KEY("contest_id","salon_id")
);
--> statement-breakpoint
CREATE TABLE "contests" (
	"id" text PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"kind" text NOT NULL,
	"item" text NOT NULL,
	"target_qty" integer NOT NULL,
	"period" text NOT NULL,
	"days" text NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"points" integer,
	"description" text DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contests_kind_check" CHECK ("contests"."kind" in ('product', 'service')),
	CONSTRAINT "contests_period_check" CHECK ("contests"."period" in ('week', 'contest')),
	CONSTRAINT "contests_target_check" CHECK ("contests"."target_qty" between 1 and 9999),
	CONSTRAINT "contests_dates_check" CHECK ("contests"."end_date" >= "contests"."start_date"),
	CONSTRAINT "contests_points_check" CHECK ("contests"."points" is null or "contests"."points" >= 0)
);
--> statement-breakpoint
ALTER TABLE "contest_entries" ADD CONSTRAINT "contest_entries_contest_id_contests_id_fk" FOREIGN KEY ("contest_id") REFERENCES "public"."contests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contest_entries" ADD CONSTRAINT "contest_entries_salon_id_salons_id_fk" FOREIGN KEY ("salon_id") REFERENCES "public"."salons"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contest_entries" ADD CONSTRAINT "contest_entries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contest_entries" ADD CONSTRAINT "contest_entries_submitted_by_users_id_fk" FOREIGN KEY ("submitted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contest_entries" ADD CONSTRAINT "contest_entries_verified_by_users_id_fk" FOREIGN KEY ("verified_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contest_salons" ADD CONSTRAINT "contest_salons_contest_id_contests_id_fk" FOREIGN KEY ("contest_id") REFERENCES "public"."contests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contest_salons" ADD CONSTRAINT "contest_salons_salon_id_salons_id_fk" FOREIGN KEY ("salon_id") REFERENCES "public"."salons"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contests" ADD CONSTRAINT "contests_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "contest_entries_contest_user_idx" ON "contest_entries" USING btree ("contest_id","user_id");--> statement-breakpoint
CREATE INDEX "contest_entries_contest_salon_idx" ON "contest_entries" USING btree ("contest_id","salon_id");--> statement-breakpoint
CREATE INDEX "contest_entries_status_idx" ON "contest_entries" USING btree ("status");--> statement-breakpoint
CREATE INDEX "contests_active_end_idx" ON "contests" USING btree ("active","end_date");