-- A category stores its exact sRGB colour instead of a hue. Each stored hue h becomes oklch(l c h) midway between its light
-- and dark tone, l = 0.685 + 0.065 * cos(h - 85 degrees) and c = 0.115: OKLCH to OKLab, to cone responses, to linear sRGB,
-- clamped to sRGB before the gamma step, because a hue around 200 lies outside it.
ALTER TABLE "categories" ADD COLUMN "colour" text;--> statement-breakpoint
UPDATE "categories" SET "colour" = "converted"."colour" FROM (
	WITH "oklab" AS (
		SELECT "id", 0.685 + 0.065 * cosd("hue" - 85) AS "l", 0.115 * cosd("hue") AS "a", 0.115 * sind("hue") AS "b" FROM "categories"
	), "cones" AS (
		SELECT "id",
			power("l" + 0.3963377774 * "a" + 0.2158037573 * "b", 3) AS "long",
			power("l" - 0.1055613458 * "a" - 0.0638541728 * "b", 3) AS "medium",
			power("l" - 0.0894841775 * "a" - 1.2914855480 * "b", 3) AS "short"
		FROM "oklab"
	), "channels" AS (
		SELECT "id", "position", least(greatest("linear", 0), 1) AS "linear" FROM "cones", LATERAL (VALUES
			(1, 4.0767416621 * "long" - 3.3077115913 * "medium" + 0.2309699292 * "short"),
			(2, -1.2684380046 * "long" + 2.6097574011 * "medium" - 0.3413193965 * "short"),
			(3, -0.0041960863 * "long" - 0.7034186147 * "medium" + 1.7076147010 * "short")
		) AS "rgb" ("position", "linear")
	)
	SELECT "id", '#' || string_agg(lpad(to_hex(round(255 * CASE
		WHEN "linear" <= 0.0031308 THEN 12.92 * "linear"
		ELSE 1.055 * power("linear", 1 / 2.4) - 0.055
	END)::integer), 2, '0'), '' ORDER BY "position") AS "colour"
	FROM "channels" GROUP BY "id"
) AS "converted" WHERE "converted"."id" = "categories"."id";--> statement-breakpoint
ALTER TABLE "categories" ALTER COLUMN "colour" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "categories" DROP CONSTRAINT "categories_hue_check";--> statement-breakpoint
ALTER TABLE "categories" DROP COLUMN "hue";--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_colour_check" CHECK ("categories"."colour" ~ '^#[0-9a-f]{6}$');