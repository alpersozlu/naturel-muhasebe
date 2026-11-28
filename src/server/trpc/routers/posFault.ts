import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { router, protectedProcedure, adminProcedure } from "../trpc";
import { withAudit, withAuditProtected } from "../middleware/audit";
import { assertCanAccessStore } from "@/lib/auth/permissions";
import { canonicalBankName } from "@/lib/bank-names";
import { POS_FAULT_ISSUES } from "@/lib/pos-fault";

/**
 * POS ARIZA BİLDİRİMİ (sahibi, 28.11.2026): bir bankanın POS cihazı bozulunca
 * mağaza Yükle ve Analiz'den bildirir — önce banka, sonra arızanın türü, sonra
 * ne olduğunu kendi cümlesiyle anlatır. Açık bildirimler yöneticinin ana
 * panosunda mağaza + tarihle alarm olarak durur; yönetici "Çözüldü" deyince
 * kalkar.
 */

const dateIso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const ISSUE_KEYS = POS_FAULT_ISSUES.map((i) => i.key) as [string, ...string[]];

const DEFAULT_BANKS = ["İş Bankası", "Yapı Kredi", "Koopbank", "Garanti BBVA", "Ziraat Bankası", "Nova Bank", "Albank"];

function dayOf(iso: string): Date {
  return new Date(`${iso}T00:00:00.000Z`);
}

export const posFaultRouter = router({
  /**
   * Mağazanın POS'u olan bankalar: son 120 günün fişlerinde en çok görülen
   * önce. Hiç fiş yoksa genel liste. Listede olmayan banka "Diğer" ile yazılır.
   */
  bankOptions: protectedProcedure
    .input(z.object({ store_id: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      await assertCanAccessStore(ctx.user, input.store_id);
      const since = new Date(Date.now() - 120 * 86_400_000);
      const slips = await ctx.prisma.posSlip.findMany({
        where: { created_at: { gte: since }, daily_record: { store_id: input.store_id } },
        select: { bank_name: true },
      });
      const counts = new Map<string, number>();
      for (const s of slips) {
        const b = canonicalBankName(s.bank_name);
        if (b === "Bilinmeyen") continue;
        counts.set(b, (counts.get(b) ?? 0) + 1);
      }
      const seen = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]).map(([b]) => b);
      return seen.length > 0 ? seen : DEFAULT_BANKS;
    }),

  /** Mağazanın bildirimleri: açık olanların hepsi + son 30 günün çözülenleri. */
  listForStore: protectedProcedure
    .input(z.object({ store_id: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      await assertCanAccessStore(ctx.user, input.store_id);
      const since = new Date(Date.now() - 30 * 86_400_000);
      return ctx.prisma.posFaultReport.findMany({
        where: {
          store_id: input.store_id,
          OR: [{ resolved_at: null }, { created_at: { gte: since } }],
        },
        orderBy: [{ created_at: "desc" }],
        take: 20,
      });
    }),

  create: withAuditProtected("PosFaultReport")
    .input(
      z.object({
        store_id: z.string().uuid(),
        date: dateIso,
        bank_name: z.string().trim().min(2, "Bankayı seçin").max(60),
        terminal_no: z.string().trim().max(40).optional(),
        issue_type: z.enum(ISSUE_KEYS),
        description: z
          .string()
          .trim()
          .min(10, "Neyin bozuk olduğunu birkaç kelimeyle açıklayın")
          .max(1000),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertCanAccessStore(ctx.user, input.store_id);
      const day = dayOf(input.date);
      const today = new Date();
      today.setUTCHours(0, 0, 0, 0);
      if (day.getTime() > today.getTime() + 86_400_000) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "İleri bir tarih için arıza bildirilemez." });
      }
      // Aynı banka için açık bildirim varsa yenisini açma — mevcut olana yönlendir.
      const open = await ctx.prisma.posFaultReport.findFirst({
        where: { store_id: input.store_id, bank_name: input.bank_name, resolved_at: null },
        select: { id: true, date: true },
      });
      if (open) {
        const d = open.date.toISOString().slice(0, 10).split("-").reverse().join(".");
        throw new TRPCError({
          code: "CONFLICT",
          message: `${input.bank_name} POS'u için ${d} tarihli açık bir arıza bildirimi zaten var. Yönetici çözüldü diyene kadar yeni bildirim gerekmez.`,
        });
      }
      return ctx.prisma.posFaultReport.create({
        data: {
          store_id: input.store_id,
          date: day,
          bank_name: input.bank_name,
          terminal_no: input.terminal_no || null,
          issue_type: input.issue_type,
          description: input.description,
          reported_by: ctx.user.id,
          reported_by_name: ctx.user.full_name ?? ctx.user.email,
        },
      });
    }),

  /** Yönetici panosu alarmı: çözülmemiş bildirimler, en yenisi önce. */
  listOpen: adminProcedure.query(async ({ ctx }) => {
    return ctx.prisma.posFaultReport.findMany({
      where: { resolved_at: null, store: { deleted_at: null } },
      orderBy: [{ created_at: "desc" }],
      include: { store: { select: { id: true, name: true, brand: { select: { name: true } } } } },
    });
  }),

  resolve: withAudit("PosFaultReport")
    .input(z.object({ id: z.string().uuid(), note: z.string().trim().max(500).optional() }))
    .mutation(async ({ ctx, input }) => {
      const row = await ctx.prisma.posFaultReport.findUnique({ where: { id: input.id } });
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Bildirim bulunamadı." });
      if (row.resolved_at) return row;
      return ctx.prisma.posFaultReport.update({
        where: { id: input.id },
        data: {
          resolved_at: new Date(),
          resolved_by: ctx.user.id,
          resolved_by_name: ctx.user.full_name ?? ctx.user.email,
          resolved_note: input.note || null,
        },
      });
    }),
});
