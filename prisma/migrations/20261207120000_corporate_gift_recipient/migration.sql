-- Kurumsal / yönetim alışverişinde "hediye edilen kişi" (sahibi, 07.12.2026):
-- alışverişi yönetim yapar ama Nebim'de satış hediye edilen kişinin adına girilir
-- (değişimde o kişinin kaydıyla işlem yapılabilsin diye). Nebim fişi bu adla eşleşir.
ALTER TABLE "CorporatePurchase" ADD COLUMN "gift_recipient_name" TEXT;
