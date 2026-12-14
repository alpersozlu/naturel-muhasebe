import { describe, expect, it } from "vitest";
import { wireReadAsVoucher } from "@/server/services/ocr/parsers/store-summary";

// Sahibi 14.12.2026: Mavi Güzelyurt 13.12 kasa raporunda "Havale Toplam 2.499,97"
// alışveriş çeki hanesine yazıldı; dekontlar 2.500,00 ↔ kasa 0,00 göründü.
const GUZELYURT = [
  "Devir Bakiye Toplam", "Devir Bakiye", "Satış Toplam", "Normal Satış", "Referanslı İade",
  "Nakit Toplam", "Nakit Satışlar", "Nakit İadeler", "Kredi Kartı Toplam",
  "T.C.ZİRAAT BANKASI A.Ş.(Tek Çekim)", "Kartuş Puan Toplam", "Havale Toplam", "Kapanış Toplam", "Kapanış",
];

describe("kasa raporu: havale alışveriş çeki hanesine yazılmışsa", () => {
  it("Alışveriş Çeki satırı yok, Havale satırı var → tutar havaledir", () => {
    expect(wireReadAsVoucher(GUZELYURT, { shopping_voucher_total: 2499.97, wire_transfer_total: null })).toBe(2499.97);
    expect(wireReadAsVoucher(GUZELYURT, { shopping_voucher_total: 2499.97, wire_transfer_total: 0 })).toBe(2499.97);
  });
  it("raporda Alışveriş Çeki satırı varsa dokunulmaz", () => {
    const labels = [...GUZELYURT.slice(0, 10), "Alışveriş Çeki Toplam", "Alışveriş Çeki", ...GUZELYURT.slice(10)];
    expect(wireReadAsVoucher(labels, { shopping_voucher_total: 2499.97, wire_transfer_total: null })).toBeNull();
  });
  it("Havale satırı yoksa ya da havale zaten okunmuşsa dokunulmaz", () => {
    const noWire = GUZELYURT.filter((l) => l !== "Havale Toplam");
    expect(wireReadAsVoucher(noWire, { shopping_voucher_total: 500, wire_transfer_total: null })).toBeNull();
    expect(wireReadAsVoucher(GUZELYURT, { shopping_voucher_total: 500, wire_transfer_total: 2499.97 })).toBeNull();
    expect(wireReadAsVoucher(GUZELYURT, { shopping_voucher_total: null, wire_transfer_total: null })).toBeNull();
    expect(wireReadAsVoucher([], { shopping_voucher_total: 500, wire_transfer_total: null })).toBeNull();
  });
});
