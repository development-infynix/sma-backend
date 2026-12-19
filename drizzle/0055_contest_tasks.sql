CREATE TABLE "contest_tasks" (
	"id" text PRIMARY KEY NOT NULL,
	"contest_id" text NOT NULL,
	"position" integer NOT NULL,
	"title" text NOT NULL,
	"target_qty" integer NOT NULL,
	"image" jsonb,
	CONSTRAINT "contest_tasks_target_check" CHECK ("contest_tasks"."target_qty" between 1 and 9999)
);
--> statement-breakpoint
-- Each contest from before becomes one task.
INSERT INTO "contest_tasks" ("id", "contest_id", "position", "title", "target_qty", "image")
SELECT "id", "id", 0, "item", "target_qty", "image" FROM "contests";--> statement-breakpoint
ALTER TABLE "contest_entries" ADD COLUMN "task_id" text;--> statement-breakpoint
UPDATE "contest_entries" SET "task_id" = "contest_id";--> statement-breakpoint
ALTER TABLE "contest_entries" ALTER COLUMN "task_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "contest_tasks" ADD CONSTRAINT "contest_tasks_contest_id_contests_id_fk" FOREIGN KEY ("contest_id") REFERENCES "public"."contests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "contest_tasks_contest_idx" ON "contest_tasks" USING btree ("contest_id","position");--> statement-breakpoint
ALTER TABLE "contest_entries" ADD CONSTRAINT "contest_entries_task_id_contest_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."contest_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "contest_entries_once_idx" ON "contest_entries" USING btree ("task_id","user_id") WHERE "contest_entries"."status" <> 'rejected';