CREATE TABLE "deep_clean_photos" (
	"deep_clean_id" text NOT NULL,
	"pair" integer NOT NULL,
	"side" text NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "deep_clean_photos_deep_clean_id_pair_side_pk" PRIMARY KEY("deep_clean_id","pair","side"),
	CONSTRAINT "deep_clean_photos_side_check" CHECK ("deep_clean_photos"."side" in ('before', 'after'))
);
--> statement-breakpoint
ALTER TABLE "deep_clean_photos" ADD CONSTRAINT "deep_clean_photos_deep_clean_id_deep_cleans_id_fk" FOREIGN KEY ("deep_clean_id") REFERENCES "public"."deep_cleans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Photos already there become the first pair.
INSERT INTO "deep_clean_photos" ("deep_clean_id", "pair", "side", "key", "name")
SELECT d."id", 1, x.side, x.photo->>'key', x.photo->>'name'
FROM "deep_cleans" d CROSS JOIN LATERAL (VALUES ('before', d."before_photo"), ('after', d."after_photo")) AS x(side, photo)
WHERE x.photo->>'key' IS NOT NULL;--> statement-breakpoint
ALTER TABLE "deep_cleans" DROP COLUMN "before_photo";--> statement-breakpoint
ALTER TABLE "deep_cleans" DROP COLUMN "after_photo";