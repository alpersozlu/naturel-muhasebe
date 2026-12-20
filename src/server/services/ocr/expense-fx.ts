import "server-only";
import { prisma } from "@/lib/prisma";
import { fxRatesForDay } from "@/server/services/fx-rates";
import { getKktcmbSellingRate } from "@/server/services/fx/kktcmb";
import { pickExpenseRate, type ExpenseFx } from "@/lib/expense-fx";

/**
 * Dövizli mağaza faturasının TL kuru. TL → 1. Önce o günün şirket alış kuru
 * (Günlük Nakit'teki kur), yoksa KKTCMB satış kuru; ikisi de yoksa null.
 */
export async function expenseFxRate(currency: string | null | undefined, dayIso: string): Promise<ExpenseFx | null> {
  const company = await fxRatesForDay(prisma, dayIso);
  const picked = pickExpenseRate(currency, company);
  if (picked !== undefined) return picked;
  const k = await getKktcmbSellingRate(new Date(`${dayIso}T00:00:00.000Z`), String(currency));
  return k ? { rate: Math.round(k.rate * 10000) / 10000, source: "KKTCMB satış kuru" } : null;
}
