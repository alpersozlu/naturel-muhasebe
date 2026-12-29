import { TRPCError } from "@trpc/server";
import { router, adminProcedure } from "../trpc";
import {
  corporateAccountAssignSchema,
  corporateAccountCreateSchema,
  corporateAccountUpdateSchema,
  corporatePaymentCreateSchema,
  corporatePaymentVoidSchema,
} from "@/lib/zod-schemas/corporate-account";
import { cleanAliases, normalizeName } from "@/lib/corporate/accounts";
import { linkMatchingPurchases } from "@/server/services/corporate-accounts";

/**
 * FİRMA HESAPLARI (cari) — yalnız yönetici (sahibi, 29.12.2026).
 * Kurumsal müşterinin borcu hesapta birikir; ödeme kaydı borçtan düşer.
 * Ödeme YALNIZ kayıttır: hiçbir mağazanın günlük kasasına dokunmaz.
 */
export const corporateAccountRouter = router({
  create: adminProcedure.input(corporateAccountCreateSchema).mutation(async ({ ctx, input }) => {
    const aliases = cleanAliases(input.aliases.length > 0 ? input.aliases : [input.name]);
    const clash = await ctx.prisma.corporateAccount.findMany({ select: { name: true } });
    if (clash.some((a) => normalizeName(a.name) === normalizeName(input.name))) {
      throw new TRPCError({ code: "CONFLICT", message: "Bu adla bir hesap zaten var." });
    }
    return ctx.prisma.$transaction(async (tx) => {
      const acc = await tx.corporateAccount.create({ data: { name: input.name, aliases, note: input.note ?? null } });
      let linked = 0;
      if (input.purchase_ids.length > 0) {
        const r = await tx.corporatePurchase.updateMany({
          where: { id: { in: input.purchase_ids }, type: { not: "staff_premium" } },
          data: { account_id: acc.id },
        });
        linked += r.count;
      }
      linked += await linkMatchingPurchases(tx, acc.id);
      await tx.auditLog.create({
        data: { user_id: ctx.user.id, action: "create", entity_type: "CorporateAccount", entity_id: acc.id, after_json: { name: acc.name, aliases, linked } },
      });
      return { id: acc.id, linked };
    });
  }),

  update: adminProcedure.input(corporateAccountUpdateSchema).mutation(async ({ ctx, input }) => {
    const before = await ctx.prisma.corporateAccount.findUnique({ where: { id: input.id } });
    if (!before) throw new TRPCError({ code: "NOT_FOUND" });
    const others = await ctx.prisma.corporateAccount.findMany({ where: { id: { not: input.id } }, select: { name: true } });
    if (others.some((a) => normalizeName(a.name) === normalizeName(input.name))) {
      throw new TRPCError({ code: "CONFLICT", message: "Bu adla başka bir hesap var." });
    }
    const aliases = cleanAliases(input.aliases);
    return ctx.prisma.$transaction(async (tx) => {
      const acc = await tx.corporateAccount.update({ where: { id: input.id }, data: { name: input.name, aliases, note: input.note ?? null } });
      const linked = await linkMatchingPurchases(tx, acc.id);
      await tx.auditLog.create({
        data: {
          user_id: ctx.user.id, action: "update", entity_type: "CorporateAccount", entity_id: acc.id,
          before_json: { name: before.name, aliases: before.aliases, note: before.note },
          after_json: { name: acc.name, aliases, note: acc.note, linked },
        },
      });
      return { id: acc.id, linked };
    });
  }),

  /** Alışverişi hesaba bağla / başka hesaba taşı / hesaptan çıkar. Kasa hesabını etkilemez. */
  assignPurchases: adminProcedure.input(corporateAccountAssignSchema).mutation(async ({ ctx, input }) => {
    if (input.account_id) {
      const acc = await ctx.prisma.corporateAccount.findUnique({ where: { id: input.account_id } });
      if (!acc) throw new TRPCError({ code: "NOT_FOUND", message: "Hesap bulunamadı." });
    }
    const rows = await ctx.prisma.corporatePurchase.findMany({
      where: { id: { in: input.purchase_ids } },
      select: { id: true, type: true, account_id: true },
    });
    if (rows.some((r) => r.type === "staff_premium")) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Personel primi firma hesabına bağlanamaz." });
    }
    await ctx.prisma.$transaction(async (tx) => {
      await tx.corporatePurchase.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { account_id: input.account_id } });
      await tx.auditLog.createMany({
        data: rows.map((r) => ({
          user_id: ctx.user.id, action: "update", entity_type: "CorporatePurchase", entity_id: r.id,
          before_json: { account_id: r.account_id }, after_json: { account_id: input.account_id },
        })),
      });
    });
    return { count: rows.length };
  }),

  addPayment: adminProcedure.input(corporatePaymentCreateSchema).mutation(async ({ ctx, input }) => {
    const acc = await ctx.prisma.corporateAccount.findUnique({ where: { id: input.account_id } });
    if (!acc) throw new TRPCError({ code: "NOT_FOUND", message: "Hesap bulunamadı." });
    return ctx.prisma.$transaction(async (tx) => {
      const pay = await tx.corporatePayment.create({
        data: {
          account_id: acc.id,
          date: new Date(`${input.date}T00:00:00.000Z`),
          amount: Math.round(input.amount * 100) / 100,
          method: input.method,
          note: input.note ?? null,
          created_by: ctx.user.id,
          created_by_name: ctx.user.full_name ?? ctx.user.email ?? null,
        },
      });
      await tx.auditLog.create({
        data: {
          user_id: ctx.user.id, action: "create", entity_type: "CorporatePayment", entity_id: pay.id,
          after_json: { account: acc.name, date: input.date, amount: Number(pay.amount), method: pay.method, note: pay.note },
        },
      });
      return { id: pay.id };
    });
  }),

  /** Yanlış girilen ödemeyi iptal et (silinmez; dökümde üstü çizili kalır). */
  voidPayment: adminProcedure.input(corporatePaymentVoidSchema).mutation(async ({ ctx, input }) => {
    const pay = await ctx.prisma.corporatePayment.findUnique({ where: { id: input.id } });
    if (!pay) throw new TRPCError({ code: "NOT_FOUND" });
    if (pay.voided_at) return { id: pay.id };
    await ctx.prisma.$transaction(async (tx) => {
      await tx.corporatePayment.update({ where: { id: pay.id }, data: { voided_at: new Date(), void_note: input.void_note ?? null } });
      await tx.auditLog.create({
        data: {
          user_id: ctx.user.id, action: "delete", entity_type: "CorporatePayment", entity_id: pay.id,
          before_json: { amount: Number(pay.amount), date: pay.date.toISOString().slice(0, 10), method: pay.method },
          after_json: { voided: true, void_note: input.void_note ?? null },
        },
      });
    });
    return { id: pay.id };
  }),
});
