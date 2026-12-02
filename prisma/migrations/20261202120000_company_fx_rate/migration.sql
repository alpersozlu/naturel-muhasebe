-- Dövizli günlük nakit sayımı + şirket alış kurları (sahibi, 02.12.2026)
ALTER TABLE "DailyRecord" ADD COLUMN "reported_cash_tl" DECIMAL(14,2);
ALTER TABLE "DailyRecord" ADD COLUMN "reported_cash_fx" JSONB;

-- CreateTable
CREATE TABLE "CompanyFxRate" (
    "id" TEXT NOT NULL,
    "currency" "Currency" NOT NULL,
    "rate" DECIMAL(10,4) NOT NULL,
    "valid_from" DATE NOT NULL,
    "note" TEXT,
    "created_by" TEXT,
    "created_by_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CompanyFxRate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CompanyFxRate_currency_valid_from_key" ON "CompanyFxRate"("currency", "valid_from");

-- PostgREST'ten kapalı (20260916150000_lock_down_postgrest ile aynı kural)
ALTER TABLE "CompanyFxRate" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "CompanyFxRate" FROM anon, authenticated;

-- Sahibinin bildirdiği kurlar: 19.10.2026'dan beri Euro 55,00 · Sterlin 65,00
INSERT INTO "CompanyFxRate" ("id", "currency", "rate", "valid_from", "note")
VALUES
  (gen_random_uuid()::text, 'EUR', 55.0000, DATE '2026-10-19', 'Şirket alış kuru (sahibi, 02.12.2026)'),
  (gen_random_uuid()::text, 'GBP', 65.0000, DATE '2026-10-19', 'Şirket alış kuru (sahibi, 02.12.2026)');
