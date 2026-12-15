ALTER TABLE "calendar_events" ADD COLUMN "group_id" text;--> statement-breakpoint
CREATE INDEX "calendar_events_group_id_idx" ON "calendar_events" USING btree ("group_id");