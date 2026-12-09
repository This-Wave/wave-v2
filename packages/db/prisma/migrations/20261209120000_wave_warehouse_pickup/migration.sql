-- Wave warehouse as a pickup point at every campus (owner, 2026-12-09).
-- The sender drops the parcel at the warehouse; the app recognises it by zone
-- code 'W' (WAREHOUSE_ZONE_CODE) and shows the description as its address.
-- Listed after the five Accra areas. No zone pricing, so the fee is 0.
-- Re-runnable: every statement is a no-op the second time.

INSERT INTO "zones" ("id", "code", "name", "city", "delivery_fee", "sort_order", "updated_at")
VALUES (gen_random_uuid(), 'W', 'Wave warehouse', 'Accra', 0, 6, NOW())
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "checkpoints" ("id", "university_id", "zone_id", "name", "description", "updated_at")
SELECT gen_random_uuid(), u."id", z."id", 'Wave warehouse', 'Red Basket, Gulf Hill Street, Achimota, Accra', NOW()
FROM "universities" u CROSS JOIN "zones" z
WHERE z."code" = 'W' AND u."is_active"
  AND NOT EXISTS (SELECT 1 FROM "checkpoints" c WHERE c."university_id" = u."id" AND c."zone_id" = z."id");
