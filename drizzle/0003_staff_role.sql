ALTER TABLE "users" DROP CONSTRAINT "users_role_check";--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "salon_id" text;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_salon_id_salons_id_fk" FOREIGN KEY ("salon_id") REFERENCES "public"."salons"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "users_salon_id_idx" ON "users" USING btree ("salon_id");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_salon_staff_check" CHECK ("users"."role" = 'staff' or "users"."salon_id" is null);--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_role_check" CHECK ("users"."role" in ('admin', 'cluster', 'manager', 'staff'));