import { describe, expect, it } from "vitest";
import { canonicalBankName, cardplusVia } from "@/lib/bank-names";

// Sahibi 30.10.2026: Gelir Analizi'nde üç ayrı CardPlus satırı vardı — tek satır olmalı.
describe("banka adları", () => {
  it("CardPlus yazılışları tek satır", () => {
    for (const raw of ["CardPlus", "Cardplus", "CARDPLUS", "Card Plus", "CardPlus / Nova Bank", "Cardplus Nova Bank", "CardPlus / Albank"]) {
      expect(canonicalBankName(raw)).toBe("CardPlus");
    }
  });
  it("CardPlus'ın geçtiği banka ayrıca okunur", () => {
    expect(cardplusVia("CardPlus / Nova Bank")).toBe("Nova Bank");
    expect(cardplusVia("Cardplus Nova Bank")).toBe("Nova Bank");
    expect(cardplusVia("CardPlus / Albank")).toBe("Albank");
    expect(cardplusVia("CardPlus")).toBeNull();
    expect(cardplusVia("Nova Bank")).toBeNull();
  });
  it("diğer bankalar eskisi gibi", () => {
    expect(canonicalBankName("T. İş Bankası A.Ş.")).toBe("İş Bankası");
    expect(canonicalBankName("Yapı ve Kredi Bankası")).toBe("Yapı Kredi");
    expect(canonicalBankName("ALBANK")).toBe("Albank");
    expect(canonicalBankName("ZIRAAT BANKASI")).toBe("Ziraat Bankası");
    expect(canonicalBankName("YAPI KREDI")).toBe("Yapı Kredi");
    expect(canonicalBankName("TÜRKIYE İŞ BANKASI")).toBe("İş Bankası");
    expect(canonicalBankName("Nova Bank")).toBe("Nova Bank");
    expect(canonicalBankName(null)).toBe("Bilinmeyen");
  });
});

// Sahibi 14.12.2026: Mavi Güzelyurt 13.12 CardPlus gün sonu bankasız okundu ("altta okunur").
describe("bankası okunmamış CardPlus fişi", () => {
  it("satır etiketinde CardPlus geçiyorsa banka CardPlus olur", async () => {
    const { fillCardplusBank } = await import("@/server/services/ocr/parsers/pos-slip");
    const one = [{ bank_name: "", breakdown: [{ label: "CardPlus SATIŞ (C)" }] }];
    fillCardplusBank(one, ["GÜNSONU RAPORU | GÜNSONU TAMAMLANDI", null]);
    expect(one[0]!.bank_name).toBe("CardPlus");
    const paren = [{ bank_name: " ", breakdown: [{ label: "KREDİ KARTI SATIŞ (C) (CardPlus)" }] }];
    fillCardplusBank(paren, []);
    expect(paren[0]!.bank_name).toBe("CardPlus");
  });
  it("tek bankalı fişte başlık da sayılır; ortak şeritte yalnız kendi satırları", async () => {
    const { fillCardplusBank } = await import("@/server/services/ocr/parsers/pos-slip");
    const single = [{ bank_name: "", breakdown: [{ label: "SATIŞ (C)" }] }];
    fillCardplusBank(single, ["CARDPLUS GÜNSONU RAPORU"]);
    expect(single[0]!.bank_name).toBe("CardPlus");
    const shared = [
      { bank_name: "", breakdown: [{ label: "SATIŞ" }] },
      { bank_name: "Yapı Kredi", breakdown: [{ label: "BKM KK" }] },
    ];
    fillCardplusBank(shared, ["CARDPLUS GÜNSONU RAPORU"]);
    expect(shared[0]!.bank_name).toBe("");
  });
  it("okunmuş banka değiştirilmez, CardPlus geçmeyen boş kalır", async () => {
    const { fillCardplusBank } = await import("@/server/services/ocr/parsers/pos-slip");
    const read = [{ bank_name: "Koopbank", breakdown: [{ label: "CardPlus SATIŞ" }] }];
    fillCardplusBank(read, []);
    expect(read[0]!.bank_name).toBe("Koopbank");
    const none = [{ bank_name: "", breakdown: [{ label: "HEPİ-CÜZDAN SATIŞ" }] }];
    fillCardplusBank(none, ["GÜNSONU"]);
    expect(none[0]!.bank_name).toBe("");
  });
});
