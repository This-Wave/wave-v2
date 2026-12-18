-- CreateEnum
CREATE TYPE "UnoPaymentMethod" AS ENUM ('momo', 'bank', 'cash');

-- CreateTable
CREATE TABLE "uno_payments" (
    "id" TEXT NOT NULL,
    "university_id" TEXT NOT NULL,
    "receipt_no" SERIAL NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "paid_on" DATE NOT NULL,
    "method" "UnoPaymentMethod" NOT NULL,
    "reference" TEXT,
    "note" TEXT,
    "recorded_by_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voided_at" TIMESTAMP(3),
    "voided_by_id" TEXT,
    "void_reason" TEXT,

    CONSTRAINT "uno_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "uno_payment_allocations" (
    "id" TEXT NOT NULL,
    "payment_id" TEXT NOT NULL,
    "shipment_id" TEXT NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,

    CONSTRAINT "uno_payment_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "uno_payments_receipt_no_key" ON "uno_payments"("receipt_no");

-- CreateIndex
CREATE INDEX "uno_payments_university_id_paid_on_idx" ON "uno_payments"("university_id", "paid_on");

-- CreateIndex
CREATE INDEX "uno_payment_allocations_shipment_id_idx" ON "uno_payment_allocations"("shipment_id");

-- CreateIndex
CREATE UNIQUE INDEX "uno_payment_allocations_payment_id_shipment_id_key" ON "uno_payment_allocations"("payment_id", "shipment_id");

-- AddForeignKey
ALTER TABLE "uno_payments" ADD CONSTRAINT "uno_payments_university_id_fkey" FOREIGN KEY ("university_id") REFERENCES "universities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "uno_payment_allocations" ADD CONSTRAINT "uno_payment_allocations_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "uno_payments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "uno_payment_allocations" ADD CONSTRAINT "uno_payment_allocations_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- A payment and each share of it must be a positive amount. Prisma cannot
-- express a CHECK, so it is added here.
ALTER TABLE "uno_payments" ADD CONSTRAINT "uno_payments_amount_positive" CHECK ("amount" > 0);
ALTER TABLE "uno_payment_allocations" ADD CONSTRAINT "uno_payment_allocations_amount_positive" CHECK ("amount" > 0);
