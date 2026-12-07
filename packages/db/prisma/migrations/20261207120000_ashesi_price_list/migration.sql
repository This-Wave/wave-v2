-- Ashesi price list (owner 2026-12-07): Small 65, Medium 80, Large 110, Extra large 185.
-- Keys stay ripple/wave/swell/tide; only the labels changed (in code).
-- No zone pricing any more: the API ignores zones.delivery_fee, and it is set
-- to 0 here so nothing that still reads it shows an add-on.

INSERT INTO "platform_config" ("key", "value", "updated_at") VALUES
  ('size_price_ripple', '65.00', now()),
  ('size_price_wave',   '80.00', now()),
  ('size_price_swell',  '110.00', now()),
  ('size_price_tide',   '185.00', now())
ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value", "updated_at" = now();

UPDATE "zones" SET "delivery_fee" = 0, "updated_at" = now();
