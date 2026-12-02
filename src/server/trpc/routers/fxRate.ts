import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { Prisma, type PrismaClient } from "@prisma/client";
import { router, protectedProcedure, adminProcedure } from "../trpc";
import { withAudit } from "../middleware/audit";
import {
  FX_CASH_CURRENCIES,
  FX_META,
  cashTotalTry,
  fxToTry,
  parseFxLines,
  ratesForDay,
  type FxCashCurrency,
} from "@/lib/fx-cash";
import { loadFxRates } from "@/server/services/fx-rates";

/**
 * ŞİRKET ALIŞ KURLARI (sahibi, 02.12.2026) — mağaza kasasındaki Euro / Sterlin
 * bu kurla TL'ye çevrilir. Kur düzenli değişir; her değişiklik geçerlilik
 * tarihiyle yeni bir satırdır, eskisi geçmiş olarak kalır.
 *
 * Kur değişince AÇIK (kilitlenmemiş) günlerin döviz sayımı yeni kurla yeniden
 * hesaplanır — sahibi yeni kuru bir iki gün geç girse de o günler doğru kalır.
 * KİLİTLİ güne dokunulmaz (kapanmış günün kanıtı değişmez); kaç kilitli günün
 * eski kurla kaldığı cevapta bildirilir.
 */

const dateIso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const dayOf = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

/** Bir para biriminin kurları değişti: valid_from'dan itibaren dövizli günleri gözden geçir. */
async function restampOpenDays(
  prisma: PrismaClient,
  currency: FxCashCurrency,
  fromIso: string
): Promise<{ restamped: number; locked_kept: number }> {
  const all = await loadFxRates(prisma);
  const days = await prisma.dailyRecord.findMany({
    where: { date: { gte: dayOf(fromIso) }, reported_cash_fx: { not: Prisma.DbNull } },
    select: { id: true, date: true, status: true, reported_cash_tl: true, reported_cash_fx: true },
  });
  let restamped = 0;
  let lockedKept = 0;
  for (const d of days) {
    const lines = parseFxLines(d.reported_cash_fx);
    const line = lines.find((l) => l.currency === currency);
    if (!line) continue;
    const rate = ratesForDay(all, d.date.toISOString().slice(0, 10)).find((r) => r.currency === currency)?.rate;
    // Kur silindiyse gün damgalı kuruyla kalır — sistem kur uydurmaz, sayımı da silmez.
    if (rate == null || Math.abs(rate - line.rate) < 0.00005) continue;
    if (d.status === "locked") {
      lockedKept++;
      continue;
    }
    const next = lines.map((l) => (l.currency === currency ? { ...l, rate, try: fxToTry(l.amount, rate) } : l));
    await prisma.dailyRecord.update({
      where: { id: d.id },
      data: {
        reported_cash_fx: next as unknown as Prisma.InputJsonValue,
        reported_cash_try: cashTotalTry(Number(d.reported_cash_tl ?? 0), next),
      },
    });
    restamped++;
  }
  return { restamped, locked_kept: lockedKept };
}

export const fxRateRouter = router({
  /** Bir günün geçerli kurları — Günlük Nakit kartı hangi döviz alanlarını göstereceğini buradan bilir. */
  forDay: protectedProcedure.input(z.object({ date: dateIso })).query(async ({ ctx, input }) => {
    return ratesForDay(await loadFxRates(ctx.prisma), input.date);
  }),

  /** Yönetici: bugünün kurları + tüm geçmiş. */
  list: adminProcedure.query(async ({ ctx }) => {
    const rows = await ctx.prisma.companyFxRate.findMany({
      orderBy: [{ valid_from: "desc" }, { currency: "asc" }],
    });
    const history = rows.map((r) => ({
      id: r.id,
      currency: r.currency as FxCashCurrency,
      rate: Number(r.rate),
      valid_from: r.valid_from.toISOString().slice(0, 10),
      note: r.note,
      created_by_name: r.created_by_name,
      created_at: r.created_at,
    }));
    const today = new Date().toISOString().slice(0, 10);
    return { today, current: ratesForDay(history, today), history };
  }),

  /** Yeni kur (ya da aynı tarihli kurun düzeltmesi). */
  set: withAudit("CompanyFxRate")
    .input(
      z.object({
        currency: z.enum(FX_CASH_CURRENCIES),
        rate: z.number().gt(0, "Kur 0'dan büyük olmalı").max(10_000),
        valid_from: dateIso,
        note: z.string().trim().max(200).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const limit = new Date();
      limit.setUTCDate(limit.getUTCDate() + 31);
      if (dayOf(input.valid_from).getTime() > limit.getTime()) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Geçerlilik tarihi en çok bir ay ileri olabilir." });
      }
      const row = await ctx.prisma.companyFxRate.upsert({
        where: { currency_valid_from: { currency: input.currency, valid_from: dayOf(input.valid_from) } },
        create: {
          currency: input.currency,
          rate: input.rate,
          valid_from: dayOf(input.valid_from),
          note: input.note || null,
          created_by: ctx.user.id,
          created_by_name: ctx.user.full_name ?? ctx.user.email,
        },
        update: {
          rate: input.rate,
          note: input.note || null,
          created_by: ctx.user.id,
          created_by_name: ctx.user.full_name ?? ctx.user.email,
          created_at: new Date(),
        },
      });
      const effect = await restampOpenDays(ctx.prisma, input.currency, input.valid_from);
      return { id: row.id, currency: input.currency, label: FX_META[input.currency].label, ...effect };
    }),

  /** Yanlış girilen kur satırını kaldır (o tarihten itibaren bir önceki kur geçerli olur). */
  remove: withAudit("CompanyFxRate")
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const row = await ctx.prisma.companyFxRate.findUnique({ where: { id: input.id } });
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Kur kaydı bulunamadı." });
      await ctx.prisma.companyFxRate.delete({ where: { id: row.id } });
      const effect = await restampOpenDays(
        ctx.prisma,
        row.currency as FxCashCurrency,
        row.valid_from.toISOString().slice(0, 10)
      );
      return { id: row.id, ...effect };
    }),
});
