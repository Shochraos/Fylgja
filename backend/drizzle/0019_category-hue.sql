ALTER TABLE "categories" DROP CONSTRAINT "categories_colour_check";--> statement-breakpoint
ALTER TABLE "categories" RENAME COLUMN "colour" TO "hue";--> statement-breakpoint
UPDATE "categories" SET "hue" = CASE "hue" WHEN 1 THEN 225 WHEN 2 THEN 140 WHEN 3 THEN 82 WHEN 4 THEN 42 WHEN 5 THEN 330 WHEN 6 THEN 185 WHEN 7 THEN 10 WHEN 8 THEN 290 WHEN 9 THEN 240 WHEN 10 THEN 110 END;--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_hue_check" CHECK ("categories"."hue" between 0 and 359);