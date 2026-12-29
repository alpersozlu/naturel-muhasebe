import { TRPCError } from "@trpc/server";
import { ingestCorporateReceipt } from "@/server/services/ocr/corporate-receipt-ingest";
import { splitPaymentNote } from "@/lib/corporate-receipt-match";
import { router, protectedProcedure, adminProcedure } from "../trpc";
import {
  corporatePurchaseCreateSchema,
  corporatePurchaseIdSchema,
  corporatePurchaseSetPaidSchema,
  corporatePurchaseSetGiftRecipientSchema,
  corporatePurchaseSetTypeSchema,
  corporatePurchasesForStoreDateSchema,
  STAFF_PREMIUM_TYPE,
} from "@/lib/zod-schemas/corporate-purchase";
import { assertCanAccessStore } from "@/lib/auth/permissions";
import {
  getOrCreateDailyRecord,
  assertPriorDaysLocked,
} from "@/server/services/daily-record";
import { z } from "zod";
import { findAccountFor } from "@/server/services/corporate-accounts";
import { loadPurchaseDetail } from "@/server/services/corporate-purchase-detail";

export const corporatePurchaseRouter = router({
  /** Bir mağaza+gün için kurumsal/yönetim alışverişleri. */
  listForStoreDate: protectedProcedure
    .input(corporatePurchasesForStoreDateSchema)
    .query(async ({ ctx, input }) => {
      await assertCanAccessStore(ctx.user, input.store_id);
      const day = new Date(`${input.date}T00:00:00.000Z`);
      const dr = await ctx.prisma.dailyRecord.findUnique({
        where: { store_id_date: { store_id: input.store_id, date: day } },
      });
      if (!dr) return [];
      return ctx.prisma.corporatePurchase.findMany({
        where: { daily_record_id: dr.id },
        orderBy: { created_at: "desc" },
      });
    }),

  create: protectedProcedure
    .input(corporatePurchaseCreateSchema)
    .mutation(async ({ ctx, input }) => {
      await assertCanAccessStore(ctx.user, input.store_id);
      // Personel primi (kıyafetle ödenen prim) kararı yönetimindir.
      const isStaffPremium = input.type === STAFF_PREMIUM_TYPE;
      if (isStaffPremium && ctx.user.role !== "admin") {
        throw new TRPCError({ code: "FORBIDDEN", message: "Personel primi alışverişini yalnız yönetici girebilir." });
      }
      // Önceki günler kilitlenmeden yeni güne kayıt girilemez.
      await assertPriorDaysLocked(
        ctx.prisma,
        ctx.user,
        input.store_id,
        input.date
      );
      const dr = await getOrCreateDailyRecord(
        ctx.prisma,
        input.store_id,
        input.date
      );
      if (dr.status === "locked") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Bu gün kilitli, alışveriş eklenemez",
        });
      }
      // ── Bilgi fişi zorunluluğu (yalnız Mavi mağazaları) ───────────────
      // Yönetim/kurumsal alışverişte kasadan para çıkmadığı için tek kanıt
      // fişin kendisidir: girilen tutar fişteki "Ödenecek Tutar" ile
      // örtüşmek zorunda.
      const store = await ctx.prisma.store.findUnique({
        where: { id: input.store_id },
        select: { brand: { select: { name: true } } },
      });
      const isMavi = (store?.brand.name ?? "")
        .toLocaleLowerCase("tr")
        .includes("mavi");

      let receiptUploadId: string | null = null;
      let splitNote: string | null = null;
      if (isMavi) {
        if (!input.receipt_base64 || !input.receipt_mime_type) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "Mavi mağazalarında alışveriş fişi (bilgi fişi) yüklemek zorunludur.",
          });
        }
        const receipt = await ingestCorporateReceipt({
          prisma: ctx.prisma,
          userId: ctx.user.id,
          storeId: input.store_id,
          dailyRecordId: dr.id,
          amount: input.amount,
          base64: input.receipt_base64,
          mimeType: input.receipt_mime_type,
        });
        receiptUploadId = receipt.uploadId;
        // Bölünmüş ödeme: kaydın yanında fişin tamamı ve kişinin ödediği kısım yazsın.
        if (receipt.match.kind === "cash_part") {
          splitNote = splitPaymentNote(receipt.match, receipt.payable_total);
        }
      }

      // TODO: çoklu para birimi desteklenirse FX dönüşümü; şimdilik TRY varsayımı.
      const amount_try = input.amount;
      // Firma hesabı (sahibi, 29.12.2026): mağaza adı nasıl yazarsa yazsın
      // ("kanerler serkan bey") ve türü yanlış seçse de, eşleşme sözcüğü tutan
      // alışveriş firmanın hesabına düşer ve borcu orada birikir.
      const company = input.type === "corporate" ? input.company_name ?? null : null;
      const account_id = isStaffPremium ? null : await findAccountFor(ctx.prisma, company, input.person_name);
      return ctx.prisma.corporatePurchase.create({
        data: {
          upload_id: receiptUploadId,
          account_id,
          daily_record_id: dr.id,
          type: input.type,
          // Şirket adı yalnızca kurumsal için anlamlı
          company_name:
            input.type === "corporate" ? input.company_name ?? null : null,
          person_name: input.person_name,
          gift_recipient_name: input.gift_recipient_name ?? null,
          amount: input.amount,
          currency: input.currency,
          amount_try,
          // Prim borç değildir: kişi hak ettiği primi kıyafet olarak almıştır.
          is_paid: isStaffPremium ? true : input.is_paid,
          note: [input.note, splitNote].filter(Boolean).join(" · ") || null,
        },
      });
    }),

  /** Borç durumunu güncelle (ödendi / borç). */
  setPaid: protectedProcedure
    .input(corporatePurchaseSetPaidSchema)
    .mutation(async ({ ctx, input }) => {
      const row = await ctx.prisma.corporatePurchase.findUnique({
        where: { id: input.id },
        include: { daily_record: true },
      });
      if (!row) throw new TRPCError({ code: "NOT_FOUND" });
      await assertCanAccessStore(ctx.user, row.daily_record.store_id);
      if (row.daily_record.status === "locked" && ctx.user.role !== "admin") {
        throw new TRPCError({ code: "FORBIDDEN", message: "Gün kilitli, yalnızca admin değiştirebilir" });
      }
      if (row.type === STAFF_PREMIUM_TYPE && !input.is_paid) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Personel primi borç yapılamaz — prim karşılığı verilmiştir." });
      }
      return ctx.prisma.corporatePurchase.update({
        where: { id: input.id },
        data: { is_paid: input.is_paid },
      });
    }),

  /**
   * Alışverişin ürün dökümü (yalnız yönetici, salt okunur): Mavi'de satış
   * dosyasındaki fişten, Derimod'da Nebim satırlarından.
   */
  detail: adminProcedure.input(z.object({ id: z.string().uuid() })).query(async ({ ctx, input }) => {
    const d = await loadPurchaseDetail(ctx.prisma, input.id);
    if (!d) throw new TRPCError({ code: "NOT_FOUND" });
    return d;
  }),

  /**
   * Kaydın türünü değiştir (yalnız yönetici; kilitli günde de). Kasa hesabı
   * türe bakmaz — yalnız Kurumsal & Yönetim sayfasındaki yeri değişir.
   * Personel primine çevrilen kayıt borç olmaktan çıkar.
   */
  setType: adminProcedure.input(corporatePurchaseSetTypeSchema).mutation(async ({ ctx, input }) => {
    const row = await ctx.prisma.corporatePurchase.findUnique({ where: { id: input.id } });
    if (!row) throw new TRPCError({ code: "NOT_FOUND" });
    const updated = await ctx.prisma.corporatePurchase.update({
      where: { id: input.id },
      data: {
        type: input.type,
        company_name: input.type === "corporate" ? row.company_name : null,
        // Prim borç değildir ve firma hesabına bağlanmaz.
        ...(input.type === STAFF_PREMIUM_TYPE ? { is_paid: true, account_id: null } : {}),
      },
    });
    await ctx.prisma.auditLog.create({
      data: {
        user_id: ctx.user.id,
        action: "update",
        entity_type: "CorporatePurchase",
        entity_id: row.id,
        before_json: { type: row.type, is_paid: row.is_paid, company_name: row.company_name },
        after_json: { type: updated.type, is_paid: updated.is_paid, company_name: updated.company_name },
      },
    });
    return updated;
  }),

  /** Hediye edilen kişiyi sonradan yaz / kaldır (Nebim fişi bu adla eşleşir). */
  setGiftRecipient: protectedProcedure
    .input(corporatePurchaseSetGiftRecipientSchema)
    .mutation(async ({ ctx, input }) => {
      const row = await ctx.prisma.corporatePurchase.findUnique({
        where: { id: input.id },
        include: { daily_record: true },
      });
      if (!row) throw new TRPCError({ code: "NOT_FOUND" });
      await assertCanAccessStore(ctx.user, row.daily_record.store_id);
      if (row.daily_record.status === "locked" && ctx.user.role !== "admin") {
        throw new TRPCError({ code: "FORBIDDEN", message: "Gün kilitli, yalnızca admin değiştirebilir" });
      }
      return ctx.prisma.corporatePurchase.update({
        where: { id: input.id },
        data: { gift_recipient_name: input.gift_recipient_name?.trim() || null },
      });
    }),

  delete: protectedProcedure
    .input(corporatePurchaseIdSchema)
    .mutation(async ({ ctx, input }) => {
      const row = await ctx.prisma.corporatePurchase.findUnique({
        where: { id: input.id },
        include: { daily_record: true },
      });
      if (!row) throw new TRPCError({ code: "NOT_FOUND" });
      await assertCanAccessStore(ctx.user, row.daily_record.store_id);
      if (row.daily_record.status === "locked" && ctx.user.role !== "admin") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Gün kilitli, yalnızca admin silebilir",
        });
      }
      await ctx.prisma.corporatePurchase.delete({ where: { id: input.id } });
      return { ok: true };
    }),
});
