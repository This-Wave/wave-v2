-- CreateEnum
CREATE TYPE "DeliveryCategory" AS ENUM ('standard', 'priority');

-- CreateEnum
CREATE TYPE "QuoteStatus" AS ENUM ('requested', 'quoted', 'accepted', 'declined', 'expired');

-- CreateEnum
CREATE TYPE "ShipmentStatus" AS ENUM ('planned', 'in_transit', 'arrived', 'closed');

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "allocated_transport_cost" DECIMAL(10,2),
ADD COLUMN     "campus_arrived_at" TIMESTAMP(3),
ADD COLUMN     "delivery_category" "DeliveryCategory" NOT NULL DEFAULT 'standard',
ADD COLUMN     "external_ref" TEXT,
ADD COLUMN     "external_tracking" TEXT,
ADD COLUMN     "financial_approved_at" TIMESTAMP(3),
ADD COLUMN     "financial_approved_by_id" TEXT,
ADD COLUMN     "financial_override_reason" TEXT,
ADD COLUMN     "handling_cost" DECIMAL(10,2),
ADD COLUMN     "hq_arrived_at" TIMESTAMP(3),
ADD COLUMN     "merchant" TEXT,
ADD COLUMN     "package_dims" TEXT,
ADD COLUMN     "package_weight_kg" DECIMAL(7,2),
ADD COLUMN     "picked_up_at" TIMESTAMP(3),
ADD COLUMN     "quote_accepted_at" TIMESTAMP(3),
ADD COLUMN     "quote_amount" DECIMAL(10,2),
ADD COLUMN     "quote_expires_at" TIMESTAMP(3),
ADD COLUMN     "quote_note" TEXT,
ADD COLUMN     "quote_status" "QuoteStatus",
ADD COLUMN     "quoted_at" TIMESTAMP(3),
ADD COLUMN     "quoted_by_id" TEXT,
ADD COLUMN     "shipment_id" TEXT,
ADD COLUMN     "uno_pickup_cost" DECIMAL(10,2);

-- CreateTable
CREATE TABLE "shipments" (
    "id" TEXT NOT NULL,
    "university_id" TEXT NOT NULL,
    "run_date" DATE NOT NULL,
    "category" "DeliveryCategory" NOT NULL DEFAULT 'standard',
    "status" "ShipmentStatus" NOT NULL DEFAULT 'planned',
    "invoice_amount" DECIMAL(10,2),
    "invoice_ref" TEXT,
    "total_weight_kg" DECIMAL(8,2),
    "allocation_method" TEXT NOT NULL DEFAULT 'weight',
    "allocated_at" TIMESTAMP(3),
    "notes" TEXT,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "shipments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "shipments_university_id_run_date_idx" ON "shipments"("university_id", "run_date");

-- CreateIndex
CREATE INDEX "orders_shipment_id_idx" ON "orders"("shipment_id");

-- CreateIndex
CREATE INDEX "orders_quote_status_idx" ON "orders"("quote_status");

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_university_id_fkey" FOREIGN KEY ("university_id") REFERENCES "universities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Settings for the Standard / Priority model (owner, 2026-12-09). Uno's
-- published Extension pickup rates; Standard on Monday + Thursday (mask 18),
-- closing 6pm the day before. Handling starts at 0 and the target margin at
-- 20% until the owner sets them. The HQ -> Ashesi leg has no setting: it is
-- the actual invoice, recorded per shipment.
-- DO NOTHING so a value the owner has already changed is never overwritten.
INSERT INTO "platform_config" ("key", "value", "updated_at") VALUES
  ('uno_pickup_ripple', '50.00', now()),
  ('uno_pickup_wave',   '60.00', now()),
  ('uno_pickup_swell',  '75.00', now()),
  ('uno_pickup_tide',   '150.00', now()),
  ('handling_cost_per_order', '0', now()),
  ('target_margin_pct', '20', now()),
  ('standard_days_mask', '18', now()),
  ('standard_cutoff_hour', '18', now())
ON CONFLICT ("key") DO NOTHING;
