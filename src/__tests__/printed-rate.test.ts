import { describe, expect, it } from "vitest";
import { printedRateFromText, tryAtRate } from "@/lib/masraf/printed-rate";

describe("printedRateFromText — kira faturasında yazan kur", () => {
  it("gerçek üç fatura açıklaması", () => {
    expect(printedRateFromText("Kasım 2026 ortak katkı bedeli, kur 56.00 EUR/TL", 55.82)).toBe(56);
    expect(printedRateFromText("Eylül 2026 ciro kira faturası, Euro kuru 55,50 TL", 55.21)).toBe(55.5);
    expect(printedRateFromText("Ortak katkı bedeli Nisan 2026, Kur: 51.00", 51.02)).toBe(51);
  });
  it("faturadaki ham yazım", () => {
    expect(printedRateFromText("KASIM 2026 ORTAK KATKI BEDELİ KUR:56.00", 55.82)).toBe(56);
    expect(printedRateFromText("EYLÜL 2026 CİRO KİRA KUR:55,50", 55.21)).toBe(55.5);
  });
  it("kur yazmıyorsa yok", () => {
    expect(printedRateFromText("Kasım 2026 ortak katkı bedeli", 55.82)).toBeNull();
    expect(printedRateFromText(null, 55.82)).toBeNull();
  });
  it("günün kurundan uzak okuma kabul edilmez (yanlış okunmuş sayı)", () => {
    expect(printedRateFromText("kur 5.60", 55.82)).toBeNull();
    expect(printedRateFromText("kur 86.00", 55.82)).toBeNull();
    expect(printedRateFromText("Kur: 2026", 55.82)).toBeNull();
  });
  it("günün kuru bilinmiyorsa yazılı kur kullanılmaz", () => {
    expect(printedRateFromText("kur 56.00", 0)).toBeNull();
  });
});

describe("tryAtRate — kuruşa tam yuvarlama", () => {
  it("üç fatura", () => {
    expect(tryAtRate(1120, 56)).toBe(62720);
    expect(tryAtRate(2772.09, 55.5)).toBe(153851);
    expect(tryAtRate(1120, 51)).toBe(57120);
  });
});
