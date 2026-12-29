-- Firma hesabı + ödeme kaydı (sahibi, 29.12.2026).
-- Kurumsal müşteri alışveriş yapar ve ödemez; borç firma hesabında birikir,
-- yönetici ödeme kaydedince (kısmi olabilir) düşer. Ödeme YALNIZ kayıttır,
-- günlük kasaya dokunmaz. Tamamı eklemedir: mevcut kayıtlar değişmez.

-- CreateEnum
CREATE TYPE "CorporatePaymentMethod" AS ENUM ('cash', 'transfer', 'card', 'cheque', 'offset', 'other');
-- AlterTable
ALTER TABLE "CorporatePurchase" ADD COLUMN     "account_id" TEXT;
-- CreateTable
CREATE TABLE "CorporateAccount" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "aliases" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CorporateAccount_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE "CorporatePayment" (
    "id" TEXT NOT NULL,
    "account_id" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "method" "CorporatePaymentMethod" NOT NULL,
    "note" TEXT,
    "created_by" TEXT,
    "created_by_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voided_at" TIMESTAMP(3),
    "void_note" TEXT,
    CONSTRAINT "CorporatePayment_pkey" PRIMARY KEY ("id")
);
-- CreateIndex
CREATE UNIQUE INDEX "CorporateAccount_name_key" ON "CorporateAccount"("name");
-- CreateIndex
CREATE INDEX "CorporatePayment_account_id_idx" ON "CorporatePayment"("account_id");
-- CreateIndex
CREATE INDEX "CorporatePayment_date_idx" ON "CorporatePayment"("date");
-- CreateIndex
CREATE INDEX "CorporatePurchase_account_id_idx" ON "CorporatePurchase"("account_id");
-- AddForeignKey
ALTER TABLE "CorporatePurchase" ADD CONSTRAINT "CorporatePurchase_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "CorporateAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "CorporatePayment" ADD CONSTRAINT "CorporatePayment_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "CorporateAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- PostgREST'ten kapalı (20260916150000_lock_down_postgrest ile aynı kural)
ALTER TABLE "CorporateAccount" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "CorporateAccount" FROM anon, authenticated;
ALTER TABLE "CorporatePayment" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "CorporatePayment" FROM anon, authenticated;
