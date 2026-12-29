import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { digitDistance, pickReceipt } from "@/lib/corporate/receipt-match";
import { extractSapReceiptDetail } from "@/server/services/dealer-report/mavi-sap-parser";

/**
 * 29.12.2026 — sahibi: "detaylı istediğimde tek tek alışverişlerini de
 * görebileyim, ne aldılar ne zaman aldılar". Ürünler mağazanın SAP satış
 * dosyasındaki fişten okunur; fiş, fotoğraftan yanlış okunan numaraya rağmen
 * tarih + tutarla bulunur.
 */
describe("kurumsal alışveriş ↔ satış dosyasındaki fiş", () => {
  const c = (ref: string, date: string, net: number) => ({ ref, date, net, line_count: 10 });

  it("numara birebir tutuyorsa o fiş", () => {
    const list = [c("9400000008915898", "2026-11-27", 93860), c("9400000008915899", "2026-11-27", 93860)];
    expect(pickReceipt(list, { ocr_no: "9400000008915898", date: "2026-11-27", amount: 93860 })?.ref).toBe("9400000008915898");
  });

  it("numara yanlış okunmuşsa (8400… / …818481) tarih + tutarla bulunur", () => {
    const list = [c("9400000013086003", "2026-09-21", 51000), c("9400000013086777", "2026-09-21", 1400)];
    expect(pickReceipt(list, { ocr_no: "8400000013268003", date: "2026-09-21", amount: 51000 })?.ref).toBe("9400000013086003");
  });

  it("aynı tutarda iki fiş varsa okunan numaraya rakam rakam en yakını", () => {
    const list = [c("9400000009518481", "2026-10-14", 172040), c("9400000007123456", "2026-10-14", 172040)];
    expect(pickReceipt(list, { ocr_no: "9400000009818481", date: "2026-10-14", amount: 172040 })?.ref).toBe("9400000009518481");
    expect(digitDistance("9400000009518481", "9400000009818481")).toBe(1);
    expect(digitDistance("9400000009518474", "840000009518474")).toBe(3); // bir rakam eksik (1) + sondan hizalayınca baştaki iki rakam kayık (2)
  });

  it("tutarı tutan fiş yoksa eşleşme yok", () => {
    expect(pickReceipt([c("9400000013086003", "2026-09-21", 51000)], { ocr_no: null, date: "2026-09-21", amount: 9000 })).toBeNull();
  });
});

describe("satış dosyasından fişin ürünleri", () => {
  const HEAD = ["Mağaza", "Belge Tarihi", "İşlem Tipi", "Referans No", "Evrak No", "Miktar", "Malzeme", "Adı", "EAN/UPC Kodu", "Beden", "Miktar", "Fiyat", "Satış İskontosu", "Net Tutar", "Müşteri Adı", "Satış Temsilcisi Adı", "Sıra No"];
  const row = (ref: string, total: number | null, code: string, name: string, size: string, qty: number, price: number, disc: number, net: number, customer: string | null, seq: number) => [
    "9400", 46286, "Normal Satış", ref, null, total, code, name, "868", size, qty, price, disc, net, customer, "Sonuc Baloglu", seq,
  ];
  const buffer = (() => {
    const ws = XLSX.utils.aoa_to_sheet([
      HEAD,
      // Müşteri adı yalnız fişin İLK satırında; satırlar sıra numarasına göre karışık gelir.
      row("9400000013086003", 5, "M0042290387043", "JAKE Classic Denim Koyu Mavi, 32, 28", "32/28", 3, 1999.99, 899.97, 5100, "KANERLER KANERLER", 20),
      row("9400000013086003", 0, "M0042290387044", "JAKE Classic Denim Koyu Mavi, 32, 30", "32/30", 2, 1999.99, 599.98, 3400, null, 10),
      row("9400000099999999", 1, "M1010101", "Basic Tişört Beyaz, M", "M", 1, 499.99, 0, 499.99, "BAŞKA MÜŞTERİ", 10),
    ]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "SAPUI5 dışa aktarımı");
    return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
  })();

  it("yalnız o fişin satırları gelir: ürün, beden, adet, fiyat, indirim, tutar", () => {
    const d = extractSapReceiptDetail(buffer, "9400000013086003")!;
    expect(d.customer_name).toBe("KANERLER KANERLER");
    expect(d.salesperson).toBe("Sonuc Baloglu");
    expect(d.lines).toEqual([
      { seq: 10, code: "M0042290387044", name: "JAKE Classic Denim Koyu Mavi", size: "32/30", qty: 2, unit_price: 1999.99, discount: 599.98, net: 3400 },
      { seq: 20, code: "M0042290387043", name: "JAKE Classic Denim Koyu Mavi", size: "32/28", qty: 3, unit_price: 1999.99, discount: 899.97, net: 5100 },
    ]);
  });

  it("adet sondaki Miktar kolonudur (baştaki fiş toplamıdır); addaki beden tekrarı düşer", () => {
    const d = extractSapReceiptDetail(buffer, "9400000099999999")!;
    expect(d.lines[0]).toMatchObject({ name: "Basic Tişört Beyaz", size: "M", qty: 1 });
  });

  it("dosyada o fiş yoksa null", () => {
    expect(extractSapReceiptDetail(buffer, "9400000000000000")).toBeNull();
  });
});
