-- Standard delivery moves from Monday + Thursday (mask 18) to
-- Monday + Wednesday + Saturday (2 + 8 + 64 = 74), owner 2026-12-09.
-- Only replaces the value seeded by 20261209160000; a value an admin has
-- already changed in Config is left alone.
UPDATE "platform_config" SET "value" = '74', "updated_at" = now()
WHERE "key" = 'standard_days_mask' AND "value" = '18';
