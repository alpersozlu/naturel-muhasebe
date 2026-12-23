-- Personel primi (sahibi, 23.12.2026): ilk ayında çalışana prim nakit değil
-- kıyafet olarak verilir. Bu alışveriş kurumsal / yönetim alışverişi değildir;
-- borç da değildir. Kasa hesabında aynı davranır (para girmez, satış sayılır).
ALTER TYPE "CorporatePurchaseType" ADD VALUE 'staff_premium';
