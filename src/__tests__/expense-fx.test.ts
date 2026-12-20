import { describe, expect, it } from "vitest";
import { pickExpenseRate } from "@/lib/expense-fx";
import { fxToTry, type FxRateRow } from "@/lib/fx-cash";

const rates: FxRateRow[] = [
  { currency: "EUR", rate: 55, valid_from: "2026-10-19" },
  { currency: "GBP", rate: 65.5, valid_from: "2026-12-04" },
  { currency: "USD", rate: 50, valid_from: "2026-10-19" },
];

describe("dövizli fatura kuru", () => {
  it("TL faturası çevrilmez", () => {
    expect(pickExpenseRate("TRY", rates)).toEqual({ rate: 1, source: "TL" });
    expect(pickExpenseRate(null, rates)?.rate).toBe(1);
  });
  it("dolar faturası şirket kuruyla TL olur (Durmazz 50 $ → 2.500,00)", () => {
    const fx = pickExpenseRate("USD", rates)!;
    expect(fx).toEqual({ rate: 50, source: "şirket kuru" });
    expect(fxToTry(50, fx.rate)).toBe(2500);
  });
  it("sterlin güncel kurla", () => {
    expect(fxToTry(12.34, pickExpenseRate("gbp", rates)!.rate)).toBe(808.27);
  });
  it("şirket kuru yoksa undefined (KKTCMB'ye düşer)", () => {
    expect(pickExpenseRate("USD", [])).toBeUndefined();
  });
});
