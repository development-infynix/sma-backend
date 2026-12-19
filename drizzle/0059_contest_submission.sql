ALTER TABLE "contest_participants" ADD COLUMN "state" text;--> statement-breakpoint
ALTER TABLE "contest_participants" ADD COLUMN "submitted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "contest_participants" ADD COLUMN "decided_by" text;--> statement-breakpoint
ALTER TABLE "contest_participants" ADD COLUMN "decided_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "contest_participants" ADD COLUMN "reason" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "contest_participants" ADD CONSTRAINT "contest_participants_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contest_participants" ADD CONSTRAINT "contest_participants_state_check" CHECK ("contest_participants"."state" in ('sent', 'verified', 'rejected') and ("contest_participants"."state" <> 'rejected' or "contest_participants"."reason" <> ''));--> statement-breakpoint
ALTER TABLE "contest_participants" ADD CONSTRAINT "contest_participants_decided_check" CHECK (("contest_participants"."state" is null) = ("contest_participants"."submitted_at" is null)
        and coalesce("contest_participants"."state" in ('verified', 'rejected'), false) = ("contest_participants"."decided_by" is not null) and ("contest_participants"."decided_by" is null) = ("contest_participants"."decided_at" is null));--> statement-breakpoint
-- Tasks were checked one by one until now: whoever had every one verified has completed the contest.
UPDATE "contest_participants" p SET "state" = 'verified', "submitted_at" = e.at, "decided_at" = e.at, "decided_by" = e.by
FROM (
  SELECT contest_id, user_id, count(*) AS done, max(verified_at) AS at, (array_agg(verified_by ORDER BY verified_at DESC))[1] AS by
  FROM "contest_entries" WHERE status = 'verified' GROUP BY contest_id, user_id
) e
WHERE e.contest_id = p.contest_id AND e.user_id = p.user_id
  AND e.done >= (SELECT count(*) FROM "contest_tasks" t WHERE t.contest_id = p.contest_id);
