CREATE TABLE "point_stars" (
	"user_id" text NOT NULL,
	"number" integer NOT NULL,
	"points" integer NOT NULL,
	"earned_on" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "point_stars_user_id_number_pk" PRIMARY KEY("user_id","number"),
	CONSTRAINT "point_stars_points_check" CHECK ("point_stars"."points" > 0)
);
--> statement-breakpoint
ALTER TABLE "point_stars" ADD CONSTRAINT "point_stars_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;