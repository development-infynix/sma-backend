CREATE TABLE "point_awards" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"salon_id" text,
	"source" text NOT NULL,
	"source_id" text NOT NULL,
	"source_key" text DEFAULT '' NOT NULL,
	"label" text NOT NULL,
	"points" integer NOT NULL,
	"earned_on" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "point_awards_once" UNIQUE("source","source_id","source_key","user_id"),
	CONSTRAINT "point_awards_points_check" CHECK ("point_awards"."points" > 0)
);
--> statement-breakpoint
ALTER TABLE "lists" ADD COLUMN "points" integer;--> statement-breakpoint
ALTER TABLE "record_items" ADD COLUMN "list_points" integer;--> statement-breakpoint
ALTER TABLE "point_awards" ADD CONSTRAINT "point_awards_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "point_awards" ADD CONSTRAINT "point_awards_salon_id_salons_id_fk" FOREIGN KEY ("salon_id") REFERENCES "public"."salons"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "point_awards_user_earned_idx" ON "point_awards" USING btree ("user_id","earned_on");--> statement-breakpoint
ALTER TABLE "lists" ADD CONSTRAINT "lists_points_check" CHECK ("lists"."points" is null or "lists"."points" > 0);