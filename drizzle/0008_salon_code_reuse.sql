ALTER TABLE "salons" DROP CONSTRAINT "salons_code_unique";--> statement-breakpoint
CREATE UNIQUE INDEX "salons_code_unique" ON "salons" USING btree ("code") WHERE "salons"."archived" = false;