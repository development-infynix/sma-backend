CREATE TABLE "sales_person_targets" (
	"salon_id" text NOT NULL,
	"user_id" text NOT NULL,
	"month" date NOT NULL,
	"service" integer DEFAULT 0 NOT NULL,
	"product" integer DEFAULT 0 NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_person_targets_salon_id_user_id_month_pk" PRIMARY KEY("salon_id","user_id","month"),
	CONSTRAINT "sales_person_targets_month_check" CHECK (extract(day from "sales_person_targets"."month") = 1),
	CONSTRAINT "sales_person_targets_service_check" CHECK ("sales_person_targets"."service" between 0 and 999999999),
	CONSTRAINT "sales_person_targets_product_check" CHECK ("sales_person_targets"."product" between 0 and 999999999)
);
--> statement-breakpoint
ALTER TABLE "sales_person_targets" ADD CONSTRAINT "sales_person_targets_salon_id_salons_id_fk" FOREIGN KEY ("salon_id") REFERENCES "public"."salons"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_person_targets" ADD CONSTRAINT "sales_person_targets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_person_targets" ADD CONSTRAINT "sales_person_targets_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sales_person_targets_user_month_idx" ON "sales_person_targets" USING btree ("user_id","month");