import "server-only";
import type { PrismaClient } from "@prisma/client";
import { isFxCashCurrency, ratesForDay, type FxRateRow } from "@/lib/fx-cash";

/** Şirket alış kurlarının tamamı (geçmişiyle), en yenisi önce. */
export async function loadFxRates(prisma: PrismaClient): Promise<FxRateRow[]> {
  const rows = await prisma.companyFxRate.findMany({
    orderBy: [{ valid_from: "desc" }],
    select: { currency: true, rate: true, valid_from: true },
  });
  const out: FxRateRow[] = [];
  for (const r of rows) {
    if (!isFxCashCurrency(r.currency)) continue;
    out.push({ currency: r.currency, rate: Number(r.rate), valid_from: r.valid_from.toISOString().slice(0, 10) });
  }
  return out;
}

/** Bir günün geçerli kurları (o günde kuru olmayan döviz listede yoktur). */
export async function fxRatesForDay(prisma: PrismaClient, dayIso: string): Promise<FxRateRow[]> {
  return ratesForDay(await loadFxRates(prisma), dayIso);
}
