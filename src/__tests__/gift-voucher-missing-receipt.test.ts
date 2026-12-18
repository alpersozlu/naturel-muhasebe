import { describe, expect, it } from "vitest";
import { checkVoucher, missingReceiptJudgeable } from "@/lib/gift-voucher-rules";

/**
 * 17.12.2026 — Derimod Lefkoşa: üç çek Mavi'deki alışverişle aynı gün
 * kullanıldı (fişler 9.399,94 / 6.199,97 / 5.399,97). Mavi Lefkoşa'nın 17.12
 * dosyası 18.12 sabahı geldi; çekler okutulduğu an "kayıtlarda yok" diye
 * kırmızıya düşmüş ve öyle kalmıştı.
 */
describe("bulunamayan fiş: dosya mı bekleniyor, fiş mi yok", () => {
  it("mağazanın en yeni fişi çekin kullanıldığı günden eskiyse dosya bekleniyor", () => {
    expect(missingReceiptJudgeable({ store_code: "9400", used_date: "2026-12-17", store_latest_receipt_date: "2026-12-16" })).toBe(false);
  });

  it("o günün dosyası geldiyse 'kayıtlarda yok' denebilir", () => {
    expect(missingReceiptJudgeable({ store_code: "9400", used_date: "2026-12-17", store_latest_receipt_date: "2026-12-17" })).toBe(true);
  });

  it("satışsız gün (pazar kapalı mağaza): sonraki günün dosyası da yeter", () => {
    expect(missingReceiptJudgeable({ store_code: "9402", used_date: "2026-12-13", store_latest_receipt_date: "2026-12-14" })).toBe(true);
  });

  it("o mağazadan hiç fiş yoksa beklenir", () => {
    expect(missingReceiptJudgeable({ store_code: "9403", used_date: "2026-12-17", store_latest_receipt_date: null })).toBe(false);
  });

  it("numara Fatura No biçiminde değilse beklenecek dosya yoktur", () => {
    expect(missingReceiptJudgeable({ store_code: null, used_date: "2026-12-17", store_latest_receipt_date: null })).toBe(true);
  });

  it("bekleyen çek kırmızı değil 'bekliyor' görünür", () => {
    const r = checkVoucher({
      receipt_amount: null,
      receipt_date: null,
      other_vouchers_total: 0,
      voucher_amount: 500,
      used_date: "2026-12-17",
      source_loaded: missingReceiptJudgeable({ store_code: "9400", used_date: "2026-12-17", store_latest_receipt_date: "2026-12-16" }),
    });
    expect(r.status).toBe("pending");
  });
});
