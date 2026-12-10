CREATE TABLE "sales_role_targets" (
	"salon_id" text NOT NULL,
	"month" date NOT NULL,
	"role" text NOT NULL,
	"service" integer DEFAULT 0 NOT NULL,
	"product" integer DEFAULT 0 NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_role_targets_salon_id_month_role_pk" PRIMARY KEY("salon_id","month","role"),
	CONSTRAINT "sales_role_targets_role_check" CHECK ("sales_role_targets"."role" in ('manager', 'staff')),
	CONSTRAINT "sales_role_targets_month_check" CHECK (extract(day from "sales_role_targets"."month") = 1),
	CONSTRAINT "sales_role_targets_service_check" CHECK ("sales_role_targets"."service" between 0 and 999999999),
	CONSTRAINT "sales_role_targets_product_check" CHECK ("sales_role_targets"."product" between 0 and 999999999)
);
--> statement-breakpoint
ALTER TABLE "sales_role_targets" ADD CONSTRAINT "sales_role_targets_salon_id_salons_id_fk" FOREIGN KEY ("salon_id") REFERENCES "public"."salons"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_role_targets" ADD CONSTRAINT "sales_role_targets_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;