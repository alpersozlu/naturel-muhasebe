-- Peşin ödeme: Prim/Avans kategorisinde avans ile prim/ödül ayrımı (30.11.2026)
ALTER TABLE "CashAdvance" ADD COLUMN "pay_kind" TEXT;

-- Mavi Girne Kasım haftalık ödülleri: avans diye girilmiş, sahibi prim olduğunu
-- söyledi; bordrodaki karşılıkları 30.11.2026'da elle prim olarak düzeltildi.
UPDATE "CashAdvance" SET "pay_kind" = 'prim' WHERE "id" IN (
  'be3cc48b-bfc1-4a56-970d-ac2c6faa6966',
  'ed91595d-e51a-44fc-a2e6-d643cea6cd8a',
  '2dfb1e81-a91f-4102-ba18-779363d929b3',
  '3f44d518-2a05-4d80-98cf-845ab9333561'
);
