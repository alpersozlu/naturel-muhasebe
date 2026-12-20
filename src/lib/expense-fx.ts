import type { FxRateRow } from "@/lib/fx-cash";

export type ExpenseFx = { rate: number; source: string };

/**
 * Dövizli fatura için kur seçimi (saf kısım). TL/boş → kur 1. Günün şirket
 * kurları arasında o döviz varsa o kur. Yoksa `undefined` — çağıran KKTCMB'ye
 * bakar.
 */
export function pickExpenseRate(currency: string | null | undefined, companyRates: FxRateRow[]): ExpenseFx | undefined {
  const c = (currency ?? "").trim().toUpperCase();
  if (c === "" || c === "TRY" || c === "TL") return { rate: 1, source: "TL" };
  const row = companyRates.find((r) => r.currency === c);
  return row ? { rate: row.rate, source: "şirket kuru" } : undefined;
}
