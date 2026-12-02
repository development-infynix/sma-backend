ALTER TABLE "settings_log" ADD COLUMN "subject_salon_id" text;--> statement-breakpoint
CREATE INDEX "settings_log_subject_salon_id_idx" ON "settings_log" USING btree ("subject_salon_id");--> statement-breakpoint
UPDATE "settings_log" l SET "subject_salon_id" = coalesce(
  (SELECT u."salon_id" FROM "users" u WHERE u."id" = l."subject_id"),
  (SELECT s."id" FROM "salons" s WHERE s."manager_id" = l."subject_id" AND s."archived" = false)
)
WHERE l."action" = 'user_edited' AND NOT EXISTS (
  SELECT 1 FROM "settings_log" m WHERE m."action" = 'salon_assigned' AND m."subject_id" = l."subject_id" AND m."id" > l."id"
);
