CREATE TABLE "contest_participants" (
	"contest_id" text NOT NULL,
	"user_id" text NOT NULL,
	"salon_id" text NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	"removed_by" text,
	CONSTRAINT "contest_participants_contest_id_user_id_pk" PRIMARY KEY("contest_id","user_id"),
	CONSTRAINT "contest_participants_removed_check" CHECK (("contest_participants"."removed_at" is null) = ("contest_participants"."removed_by" is null))
);
--> statement-breakpoint
ALTER TABLE "contests" ADD COLUMN "join_by" date;--> statement-breakpoint
-- Contests from before: open to join until they end.
UPDATE "contests" SET "join_by" = "end_date";--> statement-breakpoint
ALTER TABLE "contests" ALTER COLUMN "join_by" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "contest_participants" ADD CONSTRAINT "contest_participants_contest_id_contests_id_fk" FOREIGN KEY ("contest_id") REFERENCES "public"."contests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contest_participants" ADD CONSTRAINT "contest_participants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contest_participants" ADD CONSTRAINT "contest_participants_salon_id_salons_id_fk" FOREIGN KEY ("salon_id") REFERENCES "public"."salons"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contest_participants" ADD CONSTRAINT "contest_participants_removed_by_users_id_fk" FOREIGN KEY ("removed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "contest_participants_user_idx" ON "contest_participants" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "contests" ADD CONSTRAINT "contests_join_check" CHECK ("contests"."join_by" <= "contests"."end_date");--> statement-breakpoint
-- Whoever already sent in work has joined.
INSERT INTO "contest_participants" ("contest_id", "user_id", "salon_id", "joined_at")
SELECT DISTINCT ON ("contest_id", "user_id") "contest_id", "user_id", "salon_id", "created_at"
FROM "contest_entries" ORDER BY "contest_id", "user_id", "created_at" DESC;
