import { describe, expect, it } from "vitest";
import { manualStoreSummarySchema } from "@/lib/zod-schemas/upload";

const base = {
  store_id: "fafca319-e403-4344-b80c-8d227794620b",
  date: "2026-11-25",
  note: "Sahibinin günlük Excel'i — gün yüklenemedi",
};

describe("elle mağaza özeti (fotoğrafsız gün)", () => {
  it("kalemler satış toplamını veriyorsa kabul eder (Mavi Güzelyurt 25.11.2026)", () => {
    const r = manualStoreSummarySchema.safeParse({
      ...base,
      sales_total: 145039,
      cash_sales: 17694,
      credit_card_total: 116220,
      loyalty_points_total: 1125,
      wire_transfer_total: 10000,
    });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.shopping_voucher_total).toBe(0);
  });

  it("kalemler toplamı tutmuyorsa reddeder", () => {
    const r = manualStoreSummarySchema.safeParse({
      ...base,
      sales_total: 145039,
      cash_sales: 17694,
      credit_card_total: 116220,
      loyalty_points_total: 1125,
    });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0]?.message).toContain("tutmuyor");
  });

  it("kuruş payını kabul eder, kaynağı yazılmamış girişi reddeder", () => {
    const ok = manualStoreSummarySchema.safeParse({ ...base, sales_total: 100.03, cash_sales: 40, credit_card_total: 60 });
    expect(ok.success).toBe(true);
    const noNote = manualStoreSummarySchema.safeParse({ ...base, note: "x", sales_total: 100, cash_sales: 40, credit_card_total: 60 });
    expect(noNote.success).toBe(false);
  });
});
