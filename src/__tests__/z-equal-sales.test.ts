import { describe, expect, it } from "vitest";
import { zEqualMessage, zMustEqualSales, zSalesMismatch } from "@/server/services/verification/z-floor";

const rows = (z: number, invoice: number, sales: number) => [
  { label: "POS" },
  { z_compliance: { z_report_total: z, manual_invoice_total: invoice, visa_total: 0, sales_ceiling: sales } },
];

describe("25–31 Aralık: Toplam Z = günün satışı", () => {
  it("dönem yalnız 25–31 Aralık 2026'dır", () => {
    expect(zMustEqualSales("2026-12-24")).toBe(false);
    expect(zMustEqualSales("2026-12-25")).toBe(true);
    expect(zMustEqualSales("2026-12-31")).toBe(true);
    expect(zMustEqualSales("2027-01-01")).toBe(false);
    expect(zMustEqualSales("2025-12-28")).toBe(false);
  });

  it("birleşik günler aralık döneme değiyorsa kurala girer", () => {
    expect(zMustEqualSales("2026-12-23", "2026-12-25")).toBe(true);
    expect(zMustEqualSales("2026-12-31", "2027-01-02")).toBe(true);
    expect(zMustEqualSales("2026-12-22", "2026-12-24")).toBe(false);
  });

  it("dönem dışında fark ne olursa olsun karışmaz", () => {
    expect(zSalesMismatch(rows(100_000, 0, 150_000), "2026-12-24")).toBeNull();
  });

  it("eşitse ve beş liraya kadar yuvarlama farkında geçer (Z tam liraya kesilir)", () => {
    expect(zSalesMismatch(rows(626_216, 0, 626_216.44), "2026-12-25")).toBeNull();
    expect(zSalesMismatch(rows(62_715, 0, 62_714.71), "2026-12-25")).toBeNull();
    expect(zSalesMismatch(rows(100_001, 0, 100_000), "2026-12-26")).toBeNull();
    // Sahibi 30.12.2026: Derimod Mağusa 29.12 — kart fiş fiş tam lira çekilir, 1,14 TL birikti
    expect(zSalesMismatch(rows(280_610, 0, 280_608.86), "2026-12-29")).toBeNull();
    expect(zSalesMismatch(rows(100_005, 0, 100_000), "2026-12-30")).toBeNull();
    expect(zSalesMismatch(rows(99_995, 0, 100_000), "2026-12-30")).toBeNull();
  });

  it("Z eksikse yakalar (Mavi Lefkoşa 25.12)", () => {
    const m = zSalesMismatch(rows(735_105, 0, 877_860.42), "2026-12-25");
    expect(m?.diff).toBe(-142_755.42);
    expect(zEqualMessage(m!)).toContain("142.755,42 ₺ eksik");
  });

  it("Z + El Faturası satışı aşıyorsa yakalar (Mavi Güzelyurt 25.12)", () => {
    const m = zSalesMismatch(rows(323_327, 27_700, 323_327.73), "2026-12-25");
    expect(m?.combined).toBe(351_027);
    expect(m?.diff).toBe(27_699.27);
    expect(zEqualMessage(m!)).toContain("27.699,27 ₺ fazla");
  });

  it("El Faturası Z'yi satışa tamamlıyorsa geçer", () => {
    expect(zSalesMismatch(rows(80_000, 20_000, 100_000.4), "2026-12-27")).toBeNull();
  });

  it("satış varken hiç Z yoksa eksik sayar", () => {
    expect(zSalesMismatch(rows(0, 0, 50_000), "2026-12-28")?.diff).toBe(-50_000);
  });

  it("özet yoksa ya da satışsız günde karışmaz", () => {
    expect(zSalesMismatch(rows(10_000, 0, 0), "2026-12-28")).toBeNull();
    expect(zSalesMismatch(rows(0, 0, 0), "2026-12-27")).toBeNull();
    expect(zSalesMismatch([{ label: "POS" }] as never, "2026-12-27")).toBeNull();
  });

  it("beş liranın hemen üstündeki fark geçmez", () => {
    expect(zSalesMismatch(rows(99_994.9, 0, 100_000), "2026-12-29")?.diff).toBe(-5.1);
    expect(zSalesMismatch(rows(100_005.1, 0, 100_000), "2026-12-29")?.diff).toBe(5.1);
  });
});
