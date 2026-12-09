CREATE TABLE "payment_activity_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"payment_id" text NOT NULL,
	"actor_id" text,
	"action" text NOT NULL,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_activity_log_action_check" CHECK ("payment_activity_log"."action" in ('created', 'updated', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" text PRIMARY KEY NOT NULL,
	"salon_id" text NOT NULL,
	"client_id" text NOT NULL,
	"paid_on" date NOT NULL,
	"service" integer DEFAULT 0 NOT NULL,
	"product" integer DEFAULT 0 NOT NULL,
	"method" text NOT NULL,
	"note" text,
	"status" text DEFAULT 'paid' NOT NULL,
	"cancel_reason" text,
	"cancelled_at" timestamp with time zone,
	"cancelled_by" text,
	"recorded_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payments_method_check" CHECK ("payments"."method" in ('cash', 'upi', 'card')),
	CONSTRAINT "payments_status_check" CHECK ("payments"."status" in ('paid', 'cancelled')),
	CONSTRAINT "payments_service_check" CHECK ("payments"."service" between 0 and 999999999),
	CONSTRAINT "payments_product_check" CHECK ("payments"."product" between 0 and 999999999),
	CONSTRAINT "payments_total_check" CHECK ("payments"."service" + "payments"."product" > 0),
	CONSTRAINT "payments_cancelled_check" CHECK (("payments"."status" = 'cancelled') = ("payments"."cancelled_at" is not null)),
	CONSTRAINT "payments_note_check" CHECK ("payments"."note" is null or char_length("payments"."note") <= 500),
	CONSTRAINT "payments_cancel_reason_check" CHECK ("payments"."cancel_reason" is null or char_length("payments"."cancel_reason") <= 500)
);
--> statement-breakpoint
CREATE TABLE "sales_settings" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"target_close_day" integer DEFAULT 5 NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_settings_id_check" CHECK ("sales_settings"."id"),
	CONSTRAINT "sales_settings_target_close_day_check" CHECK ("sales_settings"."target_close_day" between 1 and 28)
);
--> statement-breakpoint
CREATE TABLE "sales_targets" (
	"salon_id" text NOT NULL,
	"month" date NOT NULL,
	"service" integer DEFAULT 0 NOT NULL,
	"product" integer DEFAULT 0 NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_targets_salon_id_month_pk" PRIMARY KEY("salon_id","month"),
	CONSTRAINT "sales_targets_month_check" CHECK (extract(day from "sales_targets"."month") = 1),
	CONSTRAINT "sales_targets_service_check" CHECK ("sales_targets"."service" between 0 and 999999999),
	CONSTRAINT "sales_targets_product_check" CHECK ("sales_targets"."product" between 0 and 999999999)
);
--> statement-breakpoint
ALTER TABLE "payment_activity_log" ADD CONSTRAINT "payment_activity_log_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_activity_log" ADD CONSTRAINT "payment_activity_log_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_salon_id_salons_id_fk" FOREIGN KEY ("salon_id") REFERENCES "public"."salons"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_cancelled_by_users_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_settings" ADD CONSTRAINT "sales_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_targets" ADD CONSTRAINT "sales_targets_salon_id_salons_id_fk" FOREIGN KEY ("salon_id") REFERENCES "public"."salons"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_targets" ADD CONSTRAINT "sales_targets_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payment_activity_log_payment_idx" ON "payment_activity_log" USING btree ("payment_id","id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "payments_salon_paid_on_idx" ON "payments" USING btree ("salon_id","paid_on" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "payments_client_id_idx" ON "payments" USING btree ("client_id");
-- The one Sales settings row (S17) and the tab defaults (S10): Sales already existed for cluster and
-- manager; staff gain Sales with Payments only.
INSERT INTO "sales_settings" ("id") VALUES (true) ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "role_menus" ("role", "menu") VALUES
  ('cluster', 'sales:targets'), ('cluster', 'sales:payments'),
  ('manager', 'sales:targets'), ('manager', 'sales:payments'),
  ('staff', 'sales'), ('staff', 'sales:payments')
ON CONFLICT DO NOTHING;
