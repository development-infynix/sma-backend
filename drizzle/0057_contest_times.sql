ALTER TABLE "contests" DROP CONSTRAINT "contests_join_check";--> statement-breakpoint
ALTER TABLE "contests" ADD COLUMN "start_time" text DEFAULT '00:00' NOT NULL;--> statement-breakpoint
ALTER TABLE "contests" ADD COLUMN "end_time" text DEFAULT '23:59' NOT NULL;--> statement-breakpoint
ALTER TABLE "contests" ADD COLUMN "join_time" text DEFAULT '23:59' NOT NULL;--> statement-breakpoint
ALTER TABLE "contests" ADD CONSTRAINT "contests_times_check" CHECK ("contests"."start_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and "contests"."end_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
        and ("contests"."end_date" > "contests"."start_date" or "contests"."end_time" > "contests"."start_time"));--> statement-breakpoint
ALTER TABLE "contests" ADD CONSTRAINT "contests_join_check" CHECK ("contests"."join_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
        and ("contests"."join_by" < "contests"."end_date" or ("contests"."join_by" = "contests"."end_date" and "contests"."join_time" <= "contests"."end_time")));