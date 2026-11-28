-- CreateTable
CREATE TABLE "PosFaultReport" (
    "id" TEXT NOT NULL,
    "store_id" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "bank_name" TEXT NOT NULL,
    "terminal_no" TEXT,
    "issue_type" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "reported_by" TEXT NOT NULL,
    "reported_by_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMP(3),
    "resolved_by" TEXT,
    "resolved_by_name" TEXT,
    "resolved_note" TEXT,

    CONSTRAINT "PosFaultReport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PosFaultReport_store_id_date_idx" ON "PosFaultReport"("store_id", "date");
CREATE INDEX "PosFaultReport_resolved_at_idx" ON "PosFaultReport"("resolved_at");

-- AddForeignKey
ALTER TABLE "PosFaultReport" ADD CONSTRAINT "PosFaultReport_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- PostgREST'ten kapalı (20260916150000_lock_down_postgrest ile aynı kural)
ALTER TABLE "PosFaultReport" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "PosFaultReport" FROM anon, authenticated;
