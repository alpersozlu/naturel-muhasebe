import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { TRPCError } from "@trpc/server";
import { router, adminProcedure, protectedProcedure } from "../trpc";
import { withAudit, withAuditProtected } from "../middleware/audit";
import { downloadFromStorage, uploadBufferToStorage } from "@/server/services/storage";
import { buildMeritCheck } from "@/server/services/merit/check";
import { buildHotelRevenue, emptyHotelRevenue } from "@/server/services/merit/revenue";
import { analyticsFilterSchema } from "@/lib/zod-schemas/analytics";
import { normalizeName, ocrMeritCard, photoDateFromName } from "@/server/services/merit/cards";
import { assertCanAccessStore, getAccessibleStoreIds, isAdmin } from "@/lib/auth/permissions";
import { matchCardToSales } from "@/server/services/merit/store-match";
import { parseStaffXlsx, replaceStaffList, STAFF_LIST_HOTELS } from "@/server/services/merit/staff";
import { createSignedReadUrl } from "@/server/services/storage";

/**
 * Merit %10 Kontrolü — anlaşmalı otel personeli indirimi doğru kişiye mi yapıldı?
 * Kart fotoğrafları (MeritCard) + NEBİM fişleri (services/merit/check.ts).
 *
 * Yükleme ve OCR AYRI prosedürlerdir: 20+ fotoğrafın OCR'ı tek istekte Vercel
 * süre sınırını (60 s) aşar; istemci kartları tek tek `readCard` ile okutur.
 */
const cardAudited = withAudit("MeritCard");
const reviewAudited = withAudit("MeritInvoiceReview");
const storeCardAudited = withAuditProtected("MeritCard");
const staffAudited = withAudit("HotelStaff");

const MIME = z.enum(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]);
const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic", "image/heif": "heif" };
const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const fileSchema = z.object({ name: z.string().max(200), mime_type: MIME, base64: z.string().min(16).max(16_000_000) });

/** Dosyaları storage'a + MeritCard satırına yazar (ocr_status=pending). SHA-256 mükerrer korunur. */
async function storeFiles(prisma: Parameters<typeof buildMeritCheck>[0], files: z.infer<typeof fileSchema>[], by: string, storeId: string | null) {
  const created: string[] = [];
  const skipped: Array<{ name: string; reason: string }> = [];
  for (const f of files) {
    const buffer = Buffer.from(f.base64, "base64");
    if (buffer.length < 1000) {
      skipped.push({ name: f.name, reason: "boş / bozuk dosya" });
      continue;
    }
    const hash = createHash("sha256").update(buffer).digest("hex");
    const dup = await prisma.meritCard.findUnique({ where: { file_hash: hash } });
    if (dup) {
      if (dup.deleted_at) {
        await prisma.meritCard.update({ where: { id: dup.id }, data: { deleted_at: null, store_id: storeId ?? dup.store_id } });
        created.push(dup.id);
      } else skipped.push({ name: f.name, reason: `zaten yüklü${dup.full_name ? ` (${dup.full_name})` : ""}` });
      continue;
    }
    const path = `merit-cards/${randomUUID()}.${EXT[f.mime_type] ?? "bin"}`;
    await uploadBufferToStorage({ path, buffer, mimeType: f.mime_type });
    const pd = photoDateFromName(f.name);
    const row = await prisma.meritCard.create({
      data: { storage_path: path, mime_type: f.mime_type, file_hash: hash, source_name: f.name, photo_date: pd ? new Date(`${pd}T00:00:00.000Z`) : null, uploaded_by: by, store_id: storeId },
    });
    created.push(row.id);
  }
  return { created, skipped };
}

const filterSchema = z.object({
  store_id: z.string().uuid().optional(),
  date_from: dateOnly.optional(),
  date_to: dateOnly.optional(),
});

async function applyOcr(prisma: Parameters<typeof buildMeritCheck>[0], id: string) {
  const card = await prisma.meritCard.findUniqueOrThrow({ where: { id } });
  try {
    const buf = await downloadFromStorage(card.storage_path);
    const o = await ocrMeritCard(buf, card.mime_type);
    const fullName = o.full_name?.trim() || null;
    return prisma.meritCard.update({
      where: { id },
      data: {
        ocr_status: "done",
        ocr_json: o as object,
        ocr_error: o.is_card ? null : (o.rejection_reason ?? "Kart tanınmadı"),
        is_card: o.is_card,
        hotel: o.hotel ?? card.hotel,
        full_name: fullName,
        name_key: fullName ? normalizeName(fullName) : null,
        id_no: o.id_no?.trim() || null,
        company: o.company?.trim() || null,
        department: o.department?.trim() || null,
        join_date: o.join_date?.trim() || null,
      },
    });
  } catch (e) {
    return prisma.meritCard.update({
      where: { id },
      data: { ocr_status: "failed", ocr_error: e instanceof Error ? e.message : String(e) },
    });
  }
}

export const meritRouter = router({
  // ── Personel listeleri (kart yerine liste; sahibi 20.10.2026) ────────────────
  /** Kurumun personel listesini yükle (.xlsx: tek sütun "ADI SOYADI" ya da "Adı | Soyadı"). Eski liste değişir. */
  staffUpload: staffAudited
    .input(z.object({ hotel: z.enum(STAFF_LIST_HOTELS), file_name: z.string().max(200), base64: z.string().min(16).max(12_000_000) }))
    .mutation(async ({ ctx, input }) => {
      let names: string[];
      try {
        names = await parseStaffXlsx(Buffer.from(input.base64, "base64"));
      } catch (e) {
        throw new TRPCError({ code: "BAD_REQUEST", message: `Excel okunamadı (.xlsx olmalı; eski .xls ise Excel'de 'Farklı kaydet' → .xlsx): ${e instanceof Error ? e.message : ""}` });
      }
      if (names.length < 3) throw new TRPCError({ code: "BAD_REQUEST", message: "Listede isim bulunamadı. İlk sayfa, A sütunu 'ADI SOYADI' ya da A/B 'Adı | Soyadı' olmalı." });
      const count = await replaceStaffList(ctx.prisma, input.hotel, names, ctx.user.id, input.file_name);
      return { id: input.hotel, hotel: input.hotel, count };
    }),
  /** Kurumun listesini kaldır. */
  staffDelete: staffAudited.input(z.object({ hotel: z.enum(STAFF_LIST_HOTELS) })).mutation(async ({ ctx, input }) => {
    const r = await ctx.prisma.hotelStaff.updateMany({ where: { hotel: input.hotel, deleted_at: null }, data: { deleted_at: new Date() } });
    return { id: input.hotel, removed: r.count };
  }),
  /** Listedeki adlar (arama). */
  staffNames: adminProcedure.input(z.object({ hotel: z.enum(STAFF_LIST_HOTELS), q: z.string().max(80).optional() })).query(async ({ ctx, input }) => {
    const rows = await ctx.prisma.hotelStaff.findMany({ where: { hotel: input.hotel, deleted_at: null, ...(input.q ? { full_name: { contains: input.q, mode: "insensitive" } } : {}) }, select: { full_name: true }, orderBy: { full_name: "asc" }, take: 50 });
    return rows.map((r) => r.full_name);
  }),

  /** Fişler + kartlar + durumlar. Mağaza yetkisi: admin hepsi, diğerleri erişebildiği mağazalar. */
  check: adminProcedure.input(filterSchema).query(async ({ ctx, input }) => {
    let storeIds: string[] | null = null;
    if (!isAdmin(ctx.user)) storeIds = await getAccessibleStoreIds(ctx.user);
    if (input.store_id) storeIds = storeIds ? storeIds.filter((s) => s === input.store_id) : [input.store_id];
    return buildMeritCheck(ctx.prisma, { store_ids: storeIds, date_from: input.date_from, date_to: input.date_to });
  }),

  /**
   * Otel anlaşmalı satışların geliri (Gelir Analizi): müşterinin ödediği, iadeler düşülmüş;
   * seçili ay + yıl, kurum / mağaza / ay kırılımı.
   */
  revenue: adminProcedure.input(analyticsFilterSchema).query(async ({ ctx, input }) => {
    const filter = { ...input };
    if (!isAdmin(ctx.user) && !filter.store_id) {
      const ids = await getAccessibleStoreIds(ctx.user);
      if (ids.length === 0) return emptyHotelRevenue(input.year, input.month);
      filter.store_id = ids[0];
    }
    return buildHotelRevenue(ctx.prisma, filter);
  }),

  /**
   * Kart fotoğraflarını kaydeder (storage + satır, ocr_status=pending). Aynı
   * dosya (SHA-256) ikinci kez kabul edilmez. OCR sonra `readCard` ile.
   */
  uploadCards: cardAudited
    .input(z.object({ files: z.array(fileSchema).min(1).max(30) }))
    .mutation(({ ctx, input }) => storeFiles(ctx.prisma, input.files, ctx.user.id, null)),

  /** Tek kartın OCR'ı (istemci sırayla çağırır). */
  readCard: cardAudited.input(z.object({ id: z.string().uuid() })).mutation(async ({ ctx, input }) => {
    const r = await applyOcr(ctx.prisma, input.id);
    return { id: r.id, ocr_status: r.ocr_status, full_name: r.full_name, is_card: r.is_card, error: r.ocr_error };
  }),

  /** Elle düzeltme: ad / sicil / kurum / not. */
  updateCard: cardAudited
    .input(
      z.object({
        id: z.string().uuid(),
        full_name: z.string().trim().min(2).max(120).optional(),
        id_no: z.string().trim().max(40).nullable().optional(),
        company: z.string().trim().max(120).nullable().optional(),
        note: z.string().trim().max(500).nullable().optional(),
        is_card: z.boolean().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ...rest } = input;
      return ctx.prisma.meritCard.update({
        where: { id },
        data: { ...rest, ...(rest.full_name ? { name_key: normalizeName(rest.full_name), ocr_status: "done" } : {}) },
      });
    }),

  /** Kartı kaldır (yumuşak silme); ona bağlı elle kararlar da düşer. */
  deleteCard: cardAudited.input(z.object({ id: z.string().uuid() })).mutation(async ({ ctx, input }) => {
    await ctx.prisma.meritInvoiceReview.deleteMany({ where: { card_id: input.id } });
    return ctx.prisma.meritCard.update({ where: { id: input.id }, data: { deleted_at: new Date() } });
  }),

  /** Fişi bir karta elle bağla. */
  link: reviewAudited
    .input(z.object({ invoice_ref: z.string().min(3).max(40), card_id: z.string().uuid(), note: z.string().trim().max(500).optional() }))
    .mutation(async ({ ctx, input }) => {
      const card = await ctx.prisma.meritCard.findFirst({ where: { id: input.card_id, deleted_at: null } });
      if (!card) throw new TRPCError({ code: "NOT_FOUND", message: "Kart bulunamadı" });
      return ctx.prisma.meritInvoiceReview.upsert({
        where: { invoice_ref: input.invoice_ref },
        create: { invoice_ref: input.invoice_ref, card_id: card.id, decision: "card", note: input.note ?? null, decided_by: ctx.user.id },
        update: { card_id: card.id, decision: "card", note: input.note ?? null, decided_by: ctx.user.id, decided_at: new Date() },
      });
    }),

  /** Kartsız kabul (ör. kart sonradan görüldü) ya da red (indirim hak edilmemiş). */
  decide: reviewAudited
    .input(z.object({ invoice_ref: z.string().min(3).max(40), decision: z.enum(["no_card_ok", "rejected"]), note: z.string().trim().min(3, "Not zorunlu").max(500) }))
    .mutation(({ ctx, input }) =>
      ctx.prisma.meritInvoiceReview.upsert({
        where: { invoice_ref: input.invoice_ref },
        create: { invoice_ref: input.invoice_ref, card_id: null, decision: input.decision, note: input.note, decided_by: ctx.user.id },
        update: { card_id: null, decision: input.decision, note: input.note, decided_by: ctx.user.id, decided_at: new Date() },
      })
    ),

  /** Kararı geri al — fiş yeniden otomatik eşleşmeye döner. */
  clear: reviewAudited.input(z.object({ invoice_ref: z.string().min(3).max(40) })).mutation(async ({ ctx, input }) => {
    await ctx.prisma.meritInvoiceReview.deleteMany({ where: { invoice_ref: input.invoice_ref } });
    return { ok: true };
  }),

  // ── MAĞAZA TARAFI (Yükle ve Analiz Et › Otel Anlaşması) ─────────────────
  /** Mağaza kart fotoğrafı yükler (kendi mağazası). OCR sonra `storeRead`. */
  storeUpload: storeCardAudited
    .input(z.object({ store_id: z.string().uuid(), files: z.array(fileSchema).min(1).max(10) }))
    .mutation(async ({ ctx, input }) => {
      await assertCanAccessStore(ctx.user, input.store_id);
      return storeFiles(ctx.prisma, input.files, ctx.user.id, input.store_id);
    }),

  /** Kartı okur ve NEBİM'de o adla fiş var mı, %10 otel notu yazılmış mı bakar. */
  storeRead: storeCardAudited.input(z.object({ id: z.string().uuid() })).mutation(async ({ ctx, input }) => {
    const card = await ctx.prisma.meritCard.findUniqueOrThrow({ where: { id: input.id } });
    if (!card.store_id) throw new TRPCError({ code: "FORBIDDEN", message: "Bu kart mağaza kartı değil" });
    await assertCanAccessStore(ctx.user, card.store_id);
    const r = await applyOcr(ctx.prisma, input.id);
    const match = await matchCardToSales(ctx.prisma, r);
    return { id: r.id, full_name: r.full_name, is_card: r.is_card, ocr_status: r.ocr_status, error: r.ocr_error, match };
  }),

  /** Mağazanın son kartları + canlı fiş doğrulaması. */
  storeCards: protectedProcedure
    .input(z.object({ store_id: z.string().uuid(), date: dateOnly.optional(), days: z.number().int().min(1).max(120).default(45) }))
    .query(async ({ ctx, input }) => {
      await assertCanAccessStore(ctx.user, input.store_id);
      // Gün seçiliyse yalnız o günün kartları: çekim günü (dosya adından) o gün
      // ya da çekim günü bilinmiyorsa Türkiye saatiyle o gün yüklenmiş olanlar.
      // Seçili gün yoksa son N gün (eski davranış).
      let where: Prisma.MeritCardWhereInput;
      if (input.date) {
        const dayStart = new Date(`${input.date}T00:00:00+03:00`);
        const dayEnd = new Date(`${input.date}T23:59:59.999+03:00`);
        const day = new Date(`${input.date}T00:00:00.000Z`);
        where = { store_id: input.store_id, deleted_at: null, OR: [{ photo_date: day }, { photo_date: null, uploaded_at: { gte: dayStart, lte: dayEnd } }] };
      } else {
        where = { store_id: input.store_id, deleted_at: null, uploaded_at: { gte: new Date(Date.now() - input.days * 86_400_000) } };
      }
      const [cards, fresh] = await Promise.all([
        ctx.prisma.meritCard.findMany({ where, orderBy: { uploaded_at: "desc" }, take: 60 }),
        ctx.prisma.nebimSaleLine.aggregate({ _max: { updated_at: true } }),
      ]);
      const rows = await Promise.all(
        cards.map(async (c) => {
          const [url, match] = await Promise.all([createSignedReadUrl(c.storage_path, 3600).catch(() => null), matchCardToSales(ctx.prisma, c)]);
          return {
            id: c.id,
            full_name: c.full_name,
            id_no: c.id_no,
            company: c.company,
            hotel: c.hotel,
            photo_date: c.photo_date ? c.photo_date.toISOString().slice(0, 10) : null,
            uploaded_at: c.uploaded_at.toISOString(),
            ocr_status: c.ocr_status,
            is_card: c.is_card,
            ocr_error: c.ocr_error,
            url,
            match,
          };
        })
      );
      return { cards: rows, nebim_last_ingest_at: fresh._max.updated_at?.toISOString() ?? null };
    }),

  /** Mağaza kendi yüklediği yanlış fotoğrafı kaldırır. */
  storeDelete: storeCardAudited.input(z.object({ id: z.string().uuid() })).mutation(async ({ ctx, input }) => {
    const card = await ctx.prisma.meritCard.findUniqueOrThrow({ where: { id: input.id } });
    if (!card.store_id) throw new TRPCError({ code: "FORBIDDEN", message: "Bu kart mağaza kartı değil" });
    await assertCanAccessStore(ctx.user, card.store_id);
    await ctx.prisma.meritInvoiceReview.deleteMany({ where: { card_id: input.id } });
    return ctx.prisma.meritCard.update({ where: { id: input.id }, data: { deleted_at: new Date() } });
  }),
});
