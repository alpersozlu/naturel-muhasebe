import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { router, protectedProcedure, adminProcedure } from "../trpc";
import {
  manualPosSlipSchema,
  manualBankReceiptSchema,
  manualChequeSchema,
  manualZReportSchema,
  manualStoreSummarySchema,
  uploadCreateSchema,
  uploadIdSchema,
  uploadFixChequeSchema,
  uploadFixExpenseAmountSchema,
  uploadFixReceiptAmountSchema,
  uploadSetReceiptTrySchema,
  uploadsForStoreDateSchema,
} from "@/lib/zod-schemas/upload";
import { withAudit, withAuditProtected } from "../middleware/audit";
import { computeDay, persistVerification } from "@/server/services/verification/compute";
import { assertCanAccessStore } from "@/lib/auth/permissions";
import {
  getOrCreateDailyRecord,
  assertPriorDaysLocked,
} from "@/server/services/daily-record";
import {
  buildUploadPath,
  uploadBufferToStorage,
  createSignedReadUrl,
  deleteFromStorage,
} from "@/server/services/storage";
import { processUpload } from "@/server/services/ocr/process-upload";
import { claimNextPendingForward, forwardDealerReport, isIskontoConfigured, verifySentForwards } from "@/server/services/mavi-iskonto/forward";
import { checkZApproval } from "@/server/services/verification/z-rule";
import { waitUntil } from "@vercel/functions";

/**
 * A background OCR killed by the 60 s function limit never reaches its
 * catch; the row stays "processing" and counts as content for the
 * prior-day lock gate. 90 s is safely above the limit and short enough
 * that a manager who closed the tab is not blocked the next morning.
 */
const STALE_PROCESSING_MS = 90_000;

async function sweepStale(prisma: typeof import("@/lib/prisma").prisma, where: { daily_record_id?: string; daily_record?: { store_id: string } }) {
  await prisma.upload.updateMany({
    where: {
      ...where,
      status: { in: ["processing", "pending"] },
      uploaded_at: { lt: new Date(Date.now() - STALE_PROCESSING_MS) },
    },
    data: {
      status: "failed",
      error_message:
        "İşlem zaman aşımına uğradı — belge okunurken süre sınırı doldu. " +
        "\"Yeniden analiz et\" ile tekrar deneyin; olmazsa görseli biraz daha küçük çekin.",
    },
  });
}

export const uploadRouter = router({
  /**
   * Create an upload:
   * 1. assert user can access store
   * 2. upsert DailyRecord for (store, date)
   * 3. push file to Supabase Storage at <store>/<dr>/<type>/<uuid>.<ext>
   * 4. insert Upload row (status='pending') — OCR will pick it up in Phase 4b
   */
  create: protectedProcedure
    .input(uploadCreateSchema)
    .mutation(async ({ ctx, input }) => {
      await assertCanAccessStore(ctx.user, input.store_id);

      // Önceki günler kilitlenmeden yeni güne kayıt girilemez.
      await assertPriorDaysLocked(
        ctx.prisma,
        ctx.user,
        input.store_id,
        input.date
      );
      const dr = await getOrCreateDailyRecord(ctx.prisma, input.store_id, input.date);

      if (dr.status === "locked") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Bu gün kilitli, yükleme yapılamaz",
        });
      }

      // Dead "processing" rows of earlier days would trip the prior-day gate.
      await sweepStale(ctx.prisma, { daily_record: { store_id: input.store_id } });

      const buffer = Buffer.from(input.file_base64, "base64");
      const file_hash = createHash("sha256").update(buffer).digest("hex");

      // 🛡️ Fraud guard #1: exact-file replay — the same file anywhere
      // (any day, any store, any document type). Failed uploads are
      // excluded so the user can retry after a corrupted scan or OCR error.
      const existing = await ctx.prisma.upload.findFirst({
        where: { file_hash, status: { not: "failed" } },
        select: {
          id: true,
          type: true,
          uploaded_at: true,
          daily_record: { select: { date: true, store: { select: { name: true } } } },
        },
      });
      if (existing) {
        const day = existing.daily_record.date.toISOString().slice(0, 10).split("-").reverse().join(".");
        throw new TRPCError({
          code: "CONFLICT",
          message:
            `Bu dosya zaten yüklü — ${existing.daily_record.store.name} ${day} gününe ` +
            `(${existing.uploaded_at.toLocaleString("tr-TR", { timeZone: "Europe/Nicosia" })}). ` +
            "Aynı belge ikinci kez yüklenemez.",
        });
      }

      // KREDİ KORUMASI (sahibi 27.10.2026): aynı dosya AYNI güne daha önce yüklenip
      // reddedildiyse ikinci kez kabul edilmez — "Yeniden analiz et" var. Başka güne
      // (yanlış gün düzeltmesi) yüklenebilir; o zaman model çağrılmaz, önceki okuma kullanılır.
      const failedSameDay = await ctx.prisma.upload.findFirst({
        where: { file_hash, status: "failed", daily_record_id: dr.id },
        select: { error_message: true, uploaded_at: true },
        orderBy: { uploaded_at: "desc" },
      });
      if (failedSameDay) {
        throw new TRPCError({
          code: "CONFLICT",
          message:
            `Bu dosya bu güne zaten yüklendi ve reddedildi (${failedSameDay.uploaded_at.toLocaleString("tr-TR", { timeZone: "Europe/Nicosia" })}): ` +
            `${(failedSameDay.error_message ?? "neden kayıtlı değil").slice(0, 160)} — Aynı dosyayı tekrar yüklemeyin; ` +
            `listedeki "Yeniden analiz et" düğmesini kullanın ya da belge başka güne aitse o güne yükleyin.`,
        });
      }

      const path = buildUploadPath({
        storeId: input.store_id,
        dailyRecordId: dr.id,
        type: input.type,
        mimeType: input.mime_type,
      });
      await uploadBufferToStorage({
        path,
        buffer,
        mimeType: input.mime_type,
      });

      const upload = await ctx.prisma.upload.create({
        data: {
          daily_record_id: dr.id,
          type: input.type,
          file_url: path,
          file_hash,
          mime_type: input.mime_type,
          file_size_bytes: buffer.length,
          uploaded_by: ctx.user.id,
          status: "pending",
          user_meta_json: input.user_meta ?? undefined,
        },
      });

      // Fire-and-forget OCR. waitUntil() pushes the work onto Vercel's
      // background runtime — the mutation returns in ~200ms while OCR
      // continues for up to maxDuration. UI polls listForStoreDate every
      // 3s while any row is pending/processing, so status flips to
      // 'parsed'/'failed' show up live.
      //
      // In local dev (no Vercel runtime), waitUntil falls through and
      // the promise just executes detached; we wrap in catch so any
      // unhandled rejection doesn't crash the dev server.
      waitUntil(
        processUpload(upload.id).catch((e) => {
          console.error("[upload.create] async OCR failed", e);
        })
      );

      return upload;
    }),

  /** List uploads for a given store+date. */
  /**
   * ELLE POS FİŞİ (yalnız yönetici). POS cihazından gün sonu alınamadığında
   * (ör. 09.10.2026 Mavi Lefkoşa, İş Bankası yazar kasa POS'u) tutar bankadan
   * öğrenilir ve buraya girilir. Gerçek bir belge gibi: Upload (tür pos_slip,
   * durum confirmed, dosya = kaynağı yazan küçük bir SVG) + PosSlip satırı;
   * gün doğrulaması yeniden hesaplanır. Kilitli günde de çalışır (yönetici
   * düzeltmesi, denetim kaydıyla). Aynı gün aynı banka+terminal ikinci kez
   * girilemez.
   */
  addManualPosSlip: withAudit("Upload")
    .input(manualPosSlipSchema)
    .mutation(async ({ ctx, input }) => {
      const dr = await getOrCreateDailyRecord(ctx.prisma, input.store_id, input.date);
      const terminal = input.terminal_no?.trim() || "elle giriş";
      const dup = await ctx.prisma.posSlip.findFirst({
        where: { daily_record_id: dr.id, bank_name: input.bank_name, terminal_no: terminal, upload: { user_meta_json: { path: ["manual_pos"], equals: true } } },
      });
      if (dup) throw new TRPCError({ code: "CONFLICT", message: "Bu gün için aynı banka ve terminalde elle giriş zaten var." });

      const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      const tl = input.amount.toLocaleString("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const dmy = input.date.split("-").reverse().join(".");
      const who = ctx.user.full_name ?? ctx.user.email;
      const stamp = new Date().toLocaleString("tr-TR", { timeZone: "Europe/Istanbul" });
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="520" viewBox="0 0 900 520">
<rect width="900" height="520" fill="#fffbeb"/><rect x="24" y="24" width="852" height="472" fill="none" stroke="#d97706" stroke-width="4" stroke-dasharray="14 10"/>
<text x="60" y="100" font-family="Helvetica, Arial, sans-serif" font-size="40" font-weight="700" fill="#92400e">ELLE GİRİLEN POS FİŞİ</text>
<text x="60" y="150" font-family="Helvetica, Arial, sans-serif" font-size="24" fill="#78350f">POS cihazından gün sonu alınamadı — tutar bankadan öğrenildi</text>
<text x="60" y="230" font-family="Helvetica, Arial, sans-serif" font-size="30" fill="#111827">Banka: ${esc(input.bank_name)}</text>
<text x="60" y="280" font-family="Helvetica, Arial, sans-serif" font-size="30" fill="#111827">Terminal: ${esc(terminal)}</text>
<text x="60" y="330" font-family="Helvetica, Arial, sans-serif" font-size="30" fill="#111827">Tarih: ${dmy}</text>
<text x="60" y="390" font-family="Helvetica, Arial, sans-serif" font-size="44" font-weight="700" fill="#065f46">Net: ${tl} ₺</text>
<text x="60" y="440" font-family="Helvetica, Arial, sans-serif" font-size="22" fill="#374151">Kaynak: ${esc(input.note.slice(0, 90))}</text>
<text x="60" y="476" font-family="Helvetica, Arial, sans-serif" font-size="20" fill="#6b7280">Giren: ${esc(who)} · ${stamp}</text>
</svg>`;
      // Bucket yalnız fotoğraf/PDF kabul eder → SVG'yi PNG'ye çevir (sharp, yükleme yolunda zaten var).
      const { default: sharp } = await import("sharp");
      const buffer = await sharp(Buffer.from(svg, "utf-8"), { density: 144 }).png().toBuffer();
      const file_hash = createHash("sha256").update(buffer).digest("hex");
      const path = buildUploadPath({ storeId: input.store_id, dailyRecordId: dr.id, type: "pos_slip", mimeType: "image/png" });
      await uploadBufferToStorage({ path, buffer, mimeType: "image/png" });

      const day = new Date(`${input.date}T00:00:00.000Z`);
      const fingerprint = createHash("sha256").update(`${input.bank_name}|${terminal}|${input.date}|${input.amount.toFixed(2)}|manual`).digest("hex");
      const upload = await ctx.prisma.upload.create({
        data: {
          daily_record_id: dr.id,
          type: "pos_slip",
          file_url: path,
          file_hash,
          mime_type: "image/png",
          file_size_bytes: buffer.length,
          uploaded_by: ctx.user.id,
          status: "confirmed",
          user_meta_json: { manual_pos: true, reason: input.note, entered_by: ctx.user.id, entered_by_name: who },
          parsed_data_json: { bank_name: input.bank_name, terminal_no: terminal, slip_date: input.date, net_amount: input.amount, currency: "TRY", manual: true },
          pos_slips: {
            create: {
              daily_record_id: dr.id,
              bank_name: input.bank_name,
              terminal_no: terminal,
              slip_date: day,
              net_amount: input.amount,
              currency: "TRY",
              net_amount_try: input.amount,
              content_fingerprint: fingerprint,
              user_corrected: true,
            },
          },
        },
      });
      const result = await computeDay(ctx.prisma, dr.id);
      await persistVerification(ctx.prisma, dr.id, result);
      return { id: upload.id, difference: result.difference, status: result.status };
    }),

  /**
   * ELLE Z RAPORU (yalnız yönetici). Z raporunun fotoğrafı alınamadığında
   * (sahibi, 03.12.2026 — Derimod Mağusa 25.11.2026: "123.000 Z raporu
   * işaretlenebilir, fotoğrafa gerek yok, sadece bu gün için") tutar buraya
   * girilir. Elle POS fişiyle aynı kalıp: Upload (tür z_report, durum
   * confirmed, dosya = kaynağı yazan küçük bir görsel) + ZReport satırı; gün
   * doğrulaması yeniden hesaplanır. Bir güne tek elle Z girilir. Mağaza
   * ekranında düğmesi yoktur — istisna, yönetici kararıyla girilir.
   */
  addManualZReport: withAudit("Upload")
    .input(manualZReportSchema)
    .mutation(async ({ ctx, input }) => {
      const dr = await getOrCreateDailyRecord(ctx.prisma, input.store_id, input.date);
      const dup = await ctx.prisma.zReport.findFirst({
        where: { daily_record_id: dr.id, upload: { user_meta_json: { path: ["manual_z"], equals: true } } },
      });
      if (dup) throw new TRPCError({ code: "CONFLICT", message: "Bu gün için elle girilmiş bir Z raporu zaten var." });

      const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      const tl = input.amount.toLocaleString("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const dmy = input.date.split("-").reverse().join(".");
      const who = ctx.user.full_name ?? ctx.user.email;
      const stamp = new Date().toLocaleString("tr-TR", { timeZone: "Europe/Istanbul" });
      const reportNo = input.report_no?.trim() || null;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="520" viewBox="0 0 900 520">
<rect width="900" height="520" fill="#fffbeb"/><rect x="24" y="24" width="852" height="472" fill="none" stroke="#d97706" stroke-width="4" stroke-dasharray="14 10"/>
<text x="60" y="100" font-family="Helvetica, Arial, sans-serif" font-size="40" font-weight="700" fill="#92400e">ELLE GİRİLEN Z RAPORU</text>
<text x="60" y="150" font-family="Helvetica, Arial, sans-serif" font-size="24" fill="#78350f">Z raporunun fotoğrafı yok — tutar yönetici tarafından girildi</text>
<text x="60" y="230" font-family="Helvetica, Arial, sans-serif" font-size="30" fill="#111827">Z no: ${esc(reportNo ?? "—")}</text>
<text x="60" y="280" font-family="Helvetica, Arial, sans-serif" font-size="30" fill="#111827">Tarih: ${dmy}</text>
<text x="60" y="350" font-family="Helvetica, Arial, sans-serif" font-size="44" font-weight="700" fill="#065f46">Z toplamı: ${tl} ₺</text>
<text x="60" y="420" font-family="Helvetica, Arial, sans-serif" font-size="22" fill="#374151">Neden: ${esc(input.note.slice(0, 90))}</text>
<text x="60" y="456" font-family="Helvetica, Arial, sans-serif" font-size="20" fill="#6b7280">Giren: ${esc(who)} · ${stamp}</text>
</svg>`;
      const { default: sharp } = await import("sharp");
      const buffer = await sharp(Buffer.from(svg, "utf-8"), { density: 144 }).png().toBuffer();
      const file_hash = createHash("sha256").update(buffer).digest("hex");
      const path = buildUploadPath({ storeId: input.store_id, dailyRecordId: dr.id, type: "z_report", mimeType: "image/png" });
      await uploadBufferToStorage({ path, buffer, mimeType: "image/png" });

      const day = new Date(`${input.date}T00:00:00.000Z`);
      const fingerprint = createHash("sha256").update(`${reportNo ?? ""}|${input.date}|${input.amount.toFixed(2)}|manual`).digest("hex");
      const upload = await ctx.prisma.upload.create({
        data: {
          daily_record_id: dr.id,
          type: "z_report",
          file_url: path,
          file_hash,
          mime_type: "image/png",
          file_size_bytes: buffer.length,
          uploaded_by: ctx.user.id,
          status: "confirmed",
          user_meta_json: { manual_z: true, reason: input.note, entered_by: ctx.user.id, entered_by_name: who },
          parsed_data_json: {
            is_z_report: true,
            report_no: reportNo,
            report_date: input.date,
            gross_sales: input.amount,
            net_sales: input.amount,
            vat_total: null,
            refund_amount: null,
            currency: "TRY",
            manual: true,
          },
          z_report: {
            create: {
              daily_record_id: dr.id,
              report_no: reportNo,
              report_date: day,
              gross_sales: input.amount,
              net_sales: input.amount,
              currency: "TRY",
              gross_sales_try: input.amount,
              net_sales_try: input.amount,
              content_fingerprint: fingerprint,
              user_corrected: true,
            },
          },
        },
      });
      const result = await computeDay(ctx.prisma, dr.id);
      await persistVerification(ctx.prisma, dr.id, result);
      return { id: upload.id, difference: result.difference, status: result.status };
    }),

  /**
   * ELLE MAĞAZA ÖZETİ (yalnız yönetici). Günün hiçbir belgesi yüklenemediğinde
   * (sahibi, 15.12.2026 — Mavi Güzelyurt 22–26.11.2026: "teknik aksaklıklardan
   * dolayı yüklenemedi, Excel'den not aldım, görselsiz istatistik için rakamlı
   * olacak") özetin rakamları buraya girilir. Elle Z / elle POS ile aynı kalıp:
   * Upload (tür store_summary, durum confirmed, dosya = kaynağı yazan küçük bir
   * görsel) + StoreSummary satırı; gün doğrulaması yeniden hesaplanır. Bir güne
   * tek özet. Mağaza ekranında düğmesi yoktur — istisna, yönetici kararıyla girilir.
   */
  addManualStoreSummary: withAudit("Upload")
    .input(manualStoreSummarySchema)
    .mutation(async ({ ctx, input }) => {
      const dr = await getOrCreateDailyRecord(ctx.prisma, input.store_id, input.date);
      if (dr.merge_group_id || dr.cumulative_prev_id) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Gün bir birleşmenin içinde — elle özet tek güne girilir." });
      }
      const existing = await ctx.prisma.storeSummary.findUnique({ where: { daily_record_id: dr.id }, select: { id: true } });
      if (existing) throw new TRPCError({ code: "CONFLICT", message: "Bu günün mağaza özeti zaten var." });

      const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      const tl = (n: number) => n.toLocaleString("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const dmy = input.date.split("-").reverse().join(".");
      const who = ctx.user.full_name ?? ctx.user.email;
      const stamp = new Date().toLocaleString("tr-TR", { timeZone: "Europe/Istanbul" });
      const rows: [string, number][] = [
        ["Nakit", input.cash_sales],
        ["Kredi kartı", input.credit_card_total],
        ["Kartuş puan", input.loyalty_points_total],
        ["Alışveriş çeki", input.shopping_voucher_total],
        ["Havale", input.wire_transfer_total],
      ];
      const shown = rows.filter(([, v]) => v > 0);
      // Kaynak satırı çerçeveye sığsın: iki satıra bölünür (tek satırda 66 harften sonrası taşıyordu).
      const source = input.note;
      const lines = shown
        .map(([label, v], i) => `<text x="60" y="${250 + i * 40}" font-family="Helvetica, Arial, sans-serif" font-size="28" fill="#111827">${label}: ${tl(v)} ₺</text>`)
        .join("\n");
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="620" viewBox="0 0 900 620">
<rect width="900" height="620" fill="#fffbeb"/><rect x="24" y="24" width="852" height="572" fill="none" stroke="#d97706" stroke-width="4" stroke-dasharray="14 10"/>
<text x="60" y="100" font-family="Helvetica, Arial, sans-serif" font-size="40" font-weight="700" fill="#92400e">ELLE GİRİLEN MAĞAZA ÖZETİ</text>
<text x="60" y="150" font-family="Helvetica, Arial, sans-serif" font-size="24" fill="#78350f">Özetin fotoğrafı yok — rakamlar yönetici tarafından girildi</text>
<text x="60" y="200" font-family="Helvetica, Arial, sans-serif" font-size="30" fill="#111827">Tarih: ${dmy}</text>
${lines}
<text x="60" y="${270 + shown.length * 40}" font-family="Helvetica, Arial, sans-serif" font-size="44" font-weight="700" fill="#065f46">Satış toplamı: ${tl(input.sales_total)} ₺</text>
<text x="60" y="512" font-family="Helvetica, Arial, sans-serif" font-size="22" fill="#374151">Kaynak: ${esc(source.slice(0, 66))}</text>
<text x="60" y="542" font-family="Helvetica, Arial, sans-serif" font-size="22" fill="#374151">${esc(source.slice(66, 140))}</text>
<text x="60" y="576" font-family="Helvetica, Arial, sans-serif" font-size="20" fill="#6b7280">Giren: ${esc(who)} · ${stamp}</text>
</svg>`;
      const { default: sharp } = await import("sharp");
      const buffer = await sharp(Buffer.from(svg, "utf-8"), { density: 144 }).png().toBuffer();
      const file_hash = createHash("sha256").update(buffer).digest("hex");
      const path = buildUploadPath({ storeId: input.store_id, dailyRecordId: dr.id, type: "store_summary", mimeType: "image/png" });
      await uploadBufferToStorage({ path, buffer, mimeType: "image/png" });

      const day = new Date(`${input.date}T00:00:00.000Z`);
      // Özette hiç olmayan kalem OCR'da boş kalır (0 değil) — elle girişte de öyle.
      const orNull = (n: number) => (n > 0 ? n : null);
      const figures = {
        sales_total: input.sales_total,
        cash_sales: input.cash_sales,
        credit_card_total: input.credit_card_total,
        loyalty_points_total: input.loyalty_points_total,
        shopping_voucher_total: orNull(input.shopping_voucher_total),
        wire_transfer_total: orNull(input.wire_transfer_total),
      };
      const upload = await ctx.prisma.upload.create({
        data: {
          daily_record_id: dr.id,
          type: "store_summary",
          file_url: path,
          file_hash,
          mime_type: "image/png",
          file_size_bytes: buffer.length,
          uploaded_by: ctx.user.id,
          status: "confirmed",
          user_meta_json: { manual_summary: true, reason: input.note, entered_by: ctx.user.id, entered_by_name: who },
          parsed_data_json: { ...figures, currency: "TRY", period_start: input.date, period_end: input.date, manual: true },
          store_summary: {
            create: {
              daily_record_id: dr.id,
              ...figures,
              currency: "TRY",
              sales_total_try: input.sales_total,
              cash_sales_try: input.cash_sales,
              credit_card_total_try: input.credit_card_total,
              loyalty_points_total_try: input.loyalty_points_total,
              shopping_voucher_total_try: figures.shopping_voucher_total,
              wire_transfer_total_try: figures.wire_transfer_total,
              period_start: day,
              period_end: day,
              user_corrected: true,
            },
          },
        },
      });
      const result = await computeDay(ctx.prisma, dr.id);
      await persistVerification(ctx.prisma, dr.id, result);
      return { id: upload.id, difference: result.difference, status: result.status };
    }),

  /**
   * Yönetici: IBAN dekontu çekilmemiş ama havale bankada görülmüşse tutarı elle
   * dekont olarak kaydeder (sahibi 25.10.2026: Mavi Lefkoşa 2.800 ₺ dekontu
   * çekilmemişti, bankada yattığı kontrol edildi). Gerçek dekont gibi sayılır,
   * "Elle giriş" etiketiyle görünür, gün doğrulaması yeniden hesaplanır.
   */
  addManualBankReceipt: withAudit("Upload")
    .input(manualBankReceiptSchema)
    .mutation(async ({ ctx, input }) => {
      const dr = await getOrCreateDailyRecord(ctx.prisma, input.store_id, input.date);
      const day = new Date(`${input.date}T00:00:00.000Z`);
      const dup = await ctx.prisma.bankReceipt.findFirst({
        where: { daily_record_id: dr.id, deposit_date: day, amount_try: input.amount, upload: { user_meta_json: { path: ["manual_bank_receipt"], equals: true } } },
      });
      if (dup) throw new TRPCError({ code: "CONFLICT", message: "Bu gün için aynı tutarda elle dekont zaten var." });

      const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      const tl = input.amount.toLocaleString("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const dmy = input.date.split("-").reverse().join(".");
      const who = ctx.user.full_name ?? ctx.user.email;
      const stamp = new Date().toLocaleString("tr-TR", { timeZone: "Europe/Istanbul" });
      const ref = input.reference?.trim() || "elle giriş";
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="520" viewBox="0 0 900 520">
<rect width="900" height="520" fill="#eff6ff"/><rect x="24" y="24" width="852" height="472" fill="none" stroke="#2563eb" stroke-width="4" stroke-dasharray="14 10"/>
<text x="60" y="100" font-family="Helvetica, Arial, sans-serif" font-size="40" font-weight="700" fill="#1e3a8a">ELLE GİRİLEN İBAN DEKONTU</text>
<text x="60" y="150" font-family="Helvetica, Arial, sans-serif" font-size="24" fill="#1e40af">Dekont fotoğrafı çekilmedi — havale bankada görüldü</text>
<text x="60" y="230" font-family="Helvetica, Arial, sans-serif" font-size="30" fill="#111827">Banka: ${esc(input.bank_name)}</text>
<text x="60" y="280" font-family="Helvetica, Arial, sans-serif" font-size="30" fill="#111827">Referans: ${esc(ref)}</text>
<text x="60" y="330" font-family="Helvetica, Arial, sans-serif" font-size="30" fill="#111827">Tarih: ${dmy}</text>
<text x="60" y="390" font-family="Helvetica, Arial, sans-serif" font-size="44" font-weight="700" fill="#065f46">Tutar: ${tl} ₺</text>
<text x="60" y="440" font-family="Helvetica, Arial, sans-serif" font-size="22" fill="#374151">Kaynak: ${esc(input.note.slice(0, 90))}</text>
<text x="60" y="476" font-family="Helvetica, Arial, sans-serif" font-size="20" fill="#6b7280">Giren: ${esc(who)} · ${stamp}</text>
</svg>`;
      const { default: sharp } = await import("sharp");
      const buffer = await sharp(Buffer.from(svg, "utf-8"), { density: 144 }).png().toBuffer();
      const file_hash = createHash("sha256").update(buffer).digest("hex");
      const path = buildUploadPath({ storeId: input.store_id, dailyRecordId: dr.id, type: "bank_receipt", mimeType: "image/png" });
      await uploadBufferToStorage({ path, buffer, mimeType: "image/png" });

      const upload = await ctx.prisma.upload.create({
        data: {
          daily_record_id: dr.id,
          type: "bank_receipt",
          file_url: path,
          file_hash,
          mime_type: "image/png",
          file_size_bytes: buffer.length,
          uploaded_by: ctx.user.id,
          status: "confirmed",
          user_meta_json: { manual_bank_receipt: true, reason: input.note, entered_by: ctx.user.id, entered_by_name: who },
          parsed_data_json: { bank_name: input.bank_name, iban: ref, deposit_date: input.date, amount: input.amount, currency: "TRY", manual: true },
          bank_receipt: {
            create: {
              daily_record_id: dr.id,
              bank_name: input.bank_name,
              iban: ref,
              amount: input.amount,
              currency: "TRY",
              amount_try: input.amount,
              deposit_date: day,
              is_manual: true,
            },
          },
        },
      });
      const result = await computeDay(ctx.prisma, dr.id);
      await persistVerification(ctx.prisma, dr.id, result);
      return { id: upload.id, difference: result.difference, status: result.status };
    }),

  /**
   * ELLE BANKA ÇEKİ (sahibi, 14.11.2026). Çekin fotoğrafı yoksa yönetici
   * çeki elle girer: gerçek çek gibi nakit kaynağı sayılır, "Elle giriş"
   * etiketiyle görünür ve gün doğrulaması yeniden hesaplanır.
   */
  addManualCheque: withAudit("Upload")
    .input(manualChequeSchema)
    .mutation(async ({ ctx, input }) => {
      const dr = await getOrCreateDailyRecord(ctx.prisma, input.store_id, input.date);
      const no = (input.cheque_no ?? "").replace(/\D/g, "");
      const dup = await ctx.prisma.cheque.findFirst({
        where: {
          daily_record: { store_id: input.store_id },
          ...(no ? { cheque_no: input.cheque_no } : { daily_record_id: dr.id, amount_try: input.amount }),
        },
      });
      if (dup) {
        throw new TRPCError({
          code: "CONFLICT",
          message: no ? `Bu çek (No ${input.cheque_no}) zaten kayıtlı.` : "Bu gün için aynı tutarda elle çek zaten var.",
        });
      }

      const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      const tl = input.amount.toLocaleString("tr-TR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const dmy = (input.cheque_date ?? input.date).split("-").reverse().join(".");
      const who = ctx.user.full_name ?? ctx.user.email;
      const stamp = new Date().toLocaleString("tr-TR", { timeZone: "Europe/Istanbul" });
      const bankLine = [input.bank_name, input.branch].filter(Boolean).join(" · ");
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="520" viewBox="0 0 900 520">
<rect width="900" height="520" fill="#f0fdfa"/><rect x="24" y="24" width="852" height="472" fill="none" stroke="#0d9488" stroke-width="4" stroke-dasharray="14 10"/>
<text x="60" y="100" font-family="Helvetica, Arial, sans-serif" font-size="40" font-weight="700" fill="#134e4a">ELLE GİRİLEN BANKA ÇEKİ</text>
<text x="60" y="150" font-family="Helvetica, Arial, sans-serif" font-size="24" fill="#0f766e">Çekin fotoğrafı yüklenmedi — kasada nakit sayılır</text>
<text x="60" y="230" font-family="Helvetica, Arial, sans-serif" font-size="30" fill="#111827">Banka: ${esc(bankLine)}</text>
<text x="60" y="280" font-family="Helvetica, Arial, sans-serif" font-size="30" fill="#111827">Çek No: ${esc(input.cheque_no ?? "—")}${input.drawer_name ? ` · Veren: ${esc(input.drawer_name)}` : ""}</text>
<text x="60" y="330" font-family="Helvetica, Arial, sans-serif" font-size="30" fill="#111827">Çek tarihi: ${dmy}</text>
<text x="60" y="390" font-family="Helvetica, Arial, sans-serif" font-size="44" font-weight="700" fill="#065f46">Tutar: ${tl} ₺</text>
<text x="60" y="440" font-family="Helvetica, Arial, sans-serif" font-size="22" fill="#374151">Kaynak: ${esc(input.note.slice(0, 90))}</text>
<text x="60" y="476" font-family="Helvetica, Arial, sans-serif" font-size="20" fill="#6b7280">Giren: ${esc(who)} · ${stamp}</text>
</svg>`;
      const { default: sharp } = await import("sharp");
      const buffer = await sharp(Buffer.from(svg, "utf-8"), { density: 144 }).png().toBuffer();
      const file_hash = createHash("sha256").update(buffer).digest("hex");
      const path = buildUploadPath({ storeId: input.store_id, dailyRecordId: dr.id, type: "cheque", mimeType: "image/png" });
      await uploadBufferToStorage({ path, buffer, mimeType: "image/png" });

      const upload = await ctx.prisma.upload.create({
        data: {
          daily_record_id: dr.id,
          type: "cheque",
          file_url: path,
          file_hash,
          mime_type: "image/png",
          file_size_bytes: buffer.length,
          uploaded_by: ctx.user.id,
          status: "confirmed",
          user_meta_json: { manual_cheque: true, reason: input.note, entered_by: ctx.user.id, entered_by_name: who },
          parsed_data_json: {
            bank_name: input.bank_name,
            branch: input.branch ?? null,
            cheque_no: input.cheque_no ?? null,
            drawer_name: input.drawer_name ?? null,
            payee_name: input.payee_name ?? null,
            cheque_date: input.cheque_date ?? null,
            amount: input.amount,
            currency: "TRY",
            manual: true,
          },
          cheque: {
            create: {
              daily_record_id: dr.id,
              bank_name: input.bank_name,
              branch: input.branch ?? null,
              cheque_no: input.cheque_no ?? null,
              drawer_name: input.drawer_name ?? null,
              payee_name: input.payee_name ?? null,
              cheque_date: input.cheque_date ? new Date(`${input.cheque_date}T00:00:00.000Z`) : null,
              amount: input.amount,
              currency: "TRY",
              amount_try: input.amount,
              is_manual: true,
              note: input.note,
            },
          },
        },
      });
      const result = await computeDay(ctx.prisma, dr.id);
      await persistVerification(ctx.prisma, dr.id, result);
      return { id: upload.id, difference: result.difference, status: result.status };
    }),

  listForStoreDate: protectedProcedure
    .input(uploadsForStoreDateSchema)
    .query(async ({ ctx, input }) => {
      await assertCanAccessStore(ctx.user, input.store_id);
      const day = new Date(`${input.date}T00:00:00.000Z`);
      const dr = await ctx.prisma.dailyRecord.findUnique({
        where: { store_id_date: { store_id: input.store_id, date: day } },
      });
      if (!dr) return [];

      // Arka plandaki OCR, fonksiyon süre sınırına takılınca sessizce ölür ve
      // catch bloğu hiç çalışmaz; kayıt "processing"de asılı kalır. Bu liste
      // her 3 sn'de bir çekildiği için ölü kayıtları burada süpürüyoruz:
      // maxDuration'ın çok üstünde bir yaş, canlı bir işi yakalamaz.
      await sweepStale(ctx.prisma, { daily_record_id: dr.id });

      // Dealer reports the discount-system hand-over has not reached (any
      // store, any day) go out one at a time in the background.
      // Accepted hand-overs are checked against what that system really holds.
      waitUntil(verifySentForwards().catch(() => null));
      const pendingForward = await claimNextPendingForward().catch(() => null);
      if (pendingForward) {
        waitUntil(
          forwardDealerReport(pendingForward).catch((e) => {
            console.error("[iskonto] background hand-over failed", e);
          })
        );
      }

      const rows = await ctx.prisma.upload.findMany({
        where: { daily_record_id: dr.id },
        orderBy: { uploaded_at: "desc" },
        include: {
          uploaded_by_user: { select: { email: true, full_name: true } },
          pos_slips: true,
          store_summary: true,
          bank_receipt: true,
          cheque: true,
          expense: true,
          z_report: true,
          dealer_daily_report: true,
          corporate_purchase: true,
        },
      });
      // The authenticity report explains HOW a fabricated document was
      // noticed; only admins get it. Everyone else sees that a document is
      // under review, nothing more.
      if (ctx.user.role === "admin") return rows;
      return rows.map((r) => ({ ...r, authenticity_json: null }));
    }),

  /** Admin: hand a dealer day-end file to the discount-control system (again). */
  forwardToIskonto: adminProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      if (!isIskontoConfigured()) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Aktarım kapalı: Vercel'de MAVI_ISKONTO_PAROLA tanımlı değil.",
        });
      }
      const report = await ctx.prisma.dealerDailyReport.findUnique({ where: { upload_id: input.id } });
      if (!report) throw new TRPCError({ code: "NOT_FOUND", message: "Bu yüklemenin okunmuş bir bayi raporu yok." });
      const r = await forwardDealerReport(input.id);
      if (r.status === "failed") throw new TRPCError({ code: "BAD_GATEWAY", message: r.detail });
      return r;
    }),

  /**
   * Admin: read an already-accepted document again with the current reader
   * (sahibi, 09.11.2026: Derimod Lefkoşa 03.11 Yapı Kredi slibi 48.040 iken
   * 67.040 kaydedilmişti — okuyucu düzeltilince aynı fotoğraf yeniden okunur,
   * yeni yükleme gerekmez). Rows read from it are replaced by the new reading.
   */
  reread: adminProcedure
    .input(uploadIdSchema)
    .mutation(async ({ ctx, input }) => {
      const upload = await ctx.prisma.upload.findUnique({ where: { id: input.id }, include: { daily_record: true } });
      if (!upload) throw new TRPCError({ code: "NOT_FOUND" });
      if (upload.status === "pending" || upload.status === "processing") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Bu belge zaten okunuyor." });
      }
      await ctx.prisma.upload.update({
        where: { id: input.id },
        data: { status: "pending", error_message: null, duplicate_of_id: null, uploaded_at: new Date() },
      });
      waitUntil(
        processUpload(upload.id).catch((e) => {
          console.error("[upload.reread] async OCR failed", e);
        })
      );
      return { ok: true };
    }),

  /**
   * Admin: close an authenticity flag after looking at the document.
   * "cleared" accepts it (a refused upload is read again, this time without
   * screening); "confirmed_fake" keeps it out for good.
   */
  reviewAuthenticity: adminProcedure
    .input(z.object({ id: z.string().uuid(), decision: z.enum(["cleared", "confirmed_fake"]) }))
    .mutation(async ({ ctx, input }) => {
      const upload = await ctx.prisma.upload.findUnique({ where: { id: input.id } });
      if (!upload) throw new TRPCError({ code: "NOT_FOUND" });
      if (input.decision === "confirmed_fake") {
        await ctx.prisma.$transaction([
          ctx.prisma.posSlip.deleteMany({ where: { upload_id: upload.id } }),
          ctx.prisma.storeSummary.deleteMany({ where: { upload_id: upload.id } }),
          ctx.prisma.bankReceipt.deleteMany({ where: { upload_id: upload.id } }),
          ctx.prisma.expense.deleteMany({ where: { upload_id: upload.id } }),
          ctx.prisma.zReport.deleteMany({ where: { upload_id: upload.id } }),
          ctx.prisma.upload.update({
            where: { id: upload.id },
            data: {
              status: "failed",
              authenticity_verdict: "synthetic",
              authenticity_cleared_by: ctx.user.id,
              error_message:
                "Bu görsel yönetici incelemesinde geçersiz bulundu. Belgenin aslını telefonla çekip yeniden yükleyin.",
            },
          }),
        ]);
        return { ok: true, reprocessing: false };
      }
      const wasRefused = upload.status === "failed" && upload.authenticity_verdict === "synthetic";
      await ctx.prisma.upload.update({
        where: { id: upload.id },
        data: {
          authenticity_verdict: "cleared",
          authenticity_cleared_by: ctx.user.id,
          ...(wasRefused ? { status: "pending" as const, error_message: null, uploaded_at: new Date() } : {}),
        },
      });
      if (wasRefused) {
        waitUntil(
          processUpload(upload.id).catch((e) => {
            console.error("[upload.reviewAuthenticity] async OCR failed", e);
          })
        );
      }
      return { ok: true, reprocessing: wasRefused };
    }),

  /** Get a short-lived signed URL for downloading/previewing an upload. */
  signedUrl: protectedProcedure
    .input(uploadIdSchema)
    .query(async ({ ctx, input }) => {
      const upload = await ctx.prisma.upload.findUnique({
        where: { id: input.id },
        include: { daily_record: true },
      });
      if (!upload) throw new TRPCError({ code: "NOT_FOUND" });
      await assertCanAccessStore(ctx.user, upload.daily_record.store_id);
      const url = await createSignedReadUrl(upload.file_url);
      return { url };
    }),

  /** Confirm a parsed upload (status: parsed → confirmed). */
  confirm: protectedProcedure
    .input(uploadIdSchema)
    .mutation(async ({ ctx, input }) => {
      const upload = await ctx.prisma.upload.findUnique({
        where: { id: input.id },
        include: { daily_record: true },
      });
      if (!upload) throw new TRPCError({ code: "NOT_FOUND" });
      await assertCanAccessStore(ctx.user, upload.daily_record.store_id);
      if (upload.status !== "parsed") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Sadece okunmuş (parsed) yüklemeler onaylanabilir",
        });
      }
      if (upload.daily_record.status === "locked") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Gün kilitli",
        });
      }
      // Z raporu için iş kuralı şart: Z+ManualInvoice ≤ KK*1.05 && < StoreSummary.sales_total
      if (upload.type === "z_report") {
        const check = await checkZApproval(ctx.prisma, upload.id);
        if (check && !check.passed) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Z raporu onaylanamadı:\n${check.reasons.join("\n")}`,
          });
        }
      }
      return ctx.prisma.upload.update({
        where: { id: input.id },
        data: { status: "confirmed" },
      });
    }),

  /** Z raporu onay kuralı durumu — UI butonları için. */
  zApprovalCheck: protectedProcedure
    .input(uploadIdSchema)
    .query(async ({ ctx, input }) => {
      const upload = await ctx.prisma.upload.findUnique({
        where: { id: input.id },
        include: { daily_record: true },
      });
      if (!upload) throw new TRPCError({ code: "NOT_FOUND" });
      await assertCanAccessStore(ctx.user, upload.daily_record.store_id);
      if (upload.type !== "z_report") return null;
      return checkZApproval(ctx.prisma, upload.id);
    }),

  /** Delete an upload (storage + DB row). Locked days blocked. */
  delete: protectedProcedure
    .input(uploadIdSchema)
    .mutation(async ({ ctx, input }) => {
      const upload = await ctx.prisma.upload.findUnique({
        where: { id: input.id },
        include: { daily_record: true },
      });
      if (!upload) throw new TRPCError({ code: "NOT_FOUND" });
      await assertCanAccessStore(ctx.user, upload.daily_record.store_id);
      if (upload.daily_record.status === "locked" && ctx.user.role !== "admin") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Gün kilitli, yalnızca admin silebilir",
        });
      }
      if (upload.type === "corporate_receipt") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Kurumsal alışveriş fişi tek başına silinemez; Kurumsal & Yönetim kartından alışveriş kaydını silin.",
        });
      }
      await ctx.prisma.upload.delete({ where: { id: input.id } });
      // The day's per-salesperson rows came from this file; without it they
      // are unbacked. (Rows another export contributed for this day stay.)
      if (upload.type === "dealer_daily_report") {
        await ctx.prisma.dealerDailyRep
          .deleteMany({ where: { daily_record_id: upload.daily_record_id, source: "upload" } })
          .catch((e) => console.error("[upload.delete] dealer rep cleanup failed", e));
        // Merged days: the last day's report is the group total and included
        // this day's own file — compose it again without it.
        if (upload.daily_record.merge_group_id) {
          const last = await ctx.prisma.dailyRecord.findFirst({
            where: { merge_group_id: upload.daily_record.merge_group_id },
            orderBy: { date: "desc" },
            select: { id: true },
          });
          const lastUpload =
            last && last.id !== upload.daily_record_id
              ? await ctx.prisma.upload.findFirst({
                  where: { daily_record_id: last.id, type: "dealer_daily_report", status: { in: ["parsed", "confirmed"] } },
                  select: { id: true },
                })
              : null;
          if (lastUpload) {
            waitUntil(
              processUpload(lastUpload.id, { skipForward: true }).catch((e) =>
                console.error("[upload.delete] merged dealer report re-read failed", e)
              )
            );
          }
        }
      }
      // Storage last: a failed object delete costs a stray file, a failed
      // row delete after the object is gone leaves a row that can never
      // be re-read.
      await deleteFromStorage(upload.file_url).catch((e) =>
        console.error("[upload.delete] storage cleanup failed", e)
      );
      return { ok: true };
    }),

  /**
   * Re-run OCR on a failed upload without uploading the photo again — after
   * a fix on our side (a crop, a prompt) the same photo may read fine, and a
   * transient failure (timeout, credit) should not cost the store a retake.
   */
  retry: protectedProcedure
    .input(uploadIdSchema)
    .mutation(async ({ ctx, input }) => {
      const upload = await ctx.prisma.upload.findUnique({
        where: { id: input.id },
        include: { daily_record: true },
      });
      if (!upload) throw new TRPCError({ code: "NOT_FOUND" });
      await assertCanAccessStore(ctx.user, upload.daily_record.store_id);
      if (upload.status !== "failed") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Yalnız başarısız bir yükleme yeniden okunabilir.",
        });
      }
      if (upload.daily_record.status === "locked" && ctx.user.role !== "admin") {
        throw new TRPCError({ code: "FORBIDDEN", message: "Gün kilitli." });
      }
      await ctx.prisma.upload.update({
        where: { id: input.id },
        data: {
          status: "pending",
          error_message: null,
          duplicate_of_id: null,
          date_mismatch: false,
          uploaded_at: new Date(), // stale-sweep clock restarts with the re-run
        },
      });
      waitUntil(
        processUpload(upload.id).catch((e) => {
          console.error("[upload.retry] async OCR failed", e);
        })
      );
      return { ok: true };
    }),

  /**
   * Admin: re-run OCR on a store summary the Nebim cross-check rejected,
   * this time without the cross-check. The check is right to flag the gap
   * (it caught the "Normal row" misread), but the bridge also carries
   * documents Nebim later cancelled while the printed report does not,
   * and a correct photo must not be un-uploadable. The decision is a
   * human's; the flag is kept on the upload for the audit trail.
   */
  /**
   * Admin: a POS slip refused as an interim report is in fact the day-end
   * (checked by eye). Read it again without the interim check.
   */
  acceptAsDayEnd: adminProcedure
    .input(uploadIdSchema)
    .mutation(async ({ ctx, input }) => {
      const upload = await ctx.prisma.upload.findUnique({ where: { id: input.id } });
      if (!upload) throw new TRPCError({ code: "NOT_FOUND" });
      if (upload.type !== "pos_slip" || upload.status !== "failed") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Yalnız reddedilmiş bir POS fişi için kullanılabilir." });
      }
      const meta = (upload.user_meta_json as Record<string, unknown> | null) ?? {};
      await ctx.prisma.upload.update({
        where: { id: input.id },
        data: {
          status: "pending",
          error_message: null,
          uploaded_at: new Date(),
          user_meta_json: { ...meta, skip_interim_check: true, accepted_by: ctx.user.id },
        },
      });
      waitUntil(
        processUpload(upload.id).catch((e) => {
          console.error("[upload.acceptAsDayEnd] async OCR failed", e);
        })
      );
      return { ok: true };
    }),

  /**
   * Admin: a document refused as a replay is in fact a different one (two
   * receipts from the same vendor, same day, same amount…). Re-read without
   * the content replay guard; who accepted is kept in user_meta.
   */
  acceptAsDistinct: adminProcedure
    .input(uploadIdSchema)
    .mutation(async ({ ctx, input }) => {
      const upload = await ctx.prisma.upload.findUnique({ where: { id: input.id } });
      if (!upload) throw new TRPCError({ code: "NOT_FOUND" });
      if (upload.status !== "failed" || !upload.duplicate_of_id) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Yalnız mükerrer diye reddedilmiş bir yükleme için kullanılabilir." });
      }
      const meta = (upload.user_meta_json as Record<string, unknown> | null) ?? {};
      await ctx.prisma.upload.update({
        where: { id: input.id },
        data: {
          status: "pending",
          error_message: null,
          duplicate_of_id: null,
          uploaded_at: new Date(),
          user_meta_json: { ...meta, skip_duplicate_check: true, accepted_distinct_by: ctx.user.id },
        },
      });
      waitUntil(
        processUpload(upload.id).catch((e) => {
          console.error("[upload.acceptAsDistinct] async OCR failed", e);
        })
      );
      return { ok: true };
    }),

  /**
   * Belge tarihi güne uymuyor ama yönetici "bu günün belgesi" diyor (sahibi, 07.11.2026:
   * dekont 05.10 tarihli, para 04.10 gönderildi). Tarih kontrolü istisnayla geçilir, belge
   * günün tarihiyle kaydedilir, yükleme date_mismatch işaretini taşır.
   */
  acceptOnThisDay: adminProcedure
    .input(uploadIdSchema)
    .mutation(async ({ ctx, input }) => {
      const upload = await ctx.prisma.upload.findUnique({ where: { id: input.id } });
      if (!upload) throw new TRPCError({ code: "NOT_FOUND" });
      if (upload.status !== "failed" || !/gününe yüklenmeye çalışıldı/.test(upload.error_message ?? "")) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Yalnız tarih uyuşmazlığıyla reddedilmiş bir yükleme için kullanılabilir." });
      }
      const meta = (upload.user_meta_json as Record<string, unknown> | null) ?? {};
      await ctx.prisma.upload.update({
        where: { id: input.id },
        data: {
          status: "pending",
          error_message: null,
          uploaded_at: new Date(),
          user_meta_json: { ...meta, accept_date_mismatch: true, accepted_date_by: ctx.user.id },
        },
      });
      waitUntil(
        processUpload(upload.id).catch((e) => {
          console.error("[upload.acceptOnThisDay] async OCR failed", e);
        })
      );
      return { ok: true };
    }),

  /**
   * Fatura tutarı okunamadı (el yazısı vb.): yönetici tutarı elle verir, belge aynı
   * fotoğrafla yeniden okunur; tarih okunuşu güne uymazsa da bu günün belgesi sayılır
   * (sahibi, 07.11.2026: Önce Döner 1191, el yazısı 1.140, model "2016" okudu).
   */
  /**
   * Fatura tutarı okumaları çelişti (amount_needs_review): mağaza faturadaki
   * doğru tutarı onaylar (sahibi, 27.11.2026 — "böyle basit hatalar yapmasın":
   * Erdal Fındık 470 ₺ → 620, Kemal Deniz 1.799,90 → 1.889 okunmuştu). Kilitli
   * günde yalnız yönetici. Fatura aynı fotoğrafla yeniden işlenir, tutar
   * verilenle yazılır; eski okuma ham kayıtta kalır.
   *
   * Mağaza kullanıcısına AÇIK (yetki: assertCanAccessStore) — 30.11.2026'ya
   * kadar yanlışlıkla yalnız yöneticiye açıktı, mağaza "FORBIDDEN" alıyordu
   * (Mavi Lefkoşa 29.11 terzi faturası 18.600).
   */
  confirmExpenseAmount: withAuditProtected("Upload")
    .input(uploadFixExpenseAmountSchema)
    .mutation(async ({ ctx, input }) => {
      const upload = await ctx.prisma.upload.findUnique({ where: { id: input.id }, include: { daily_record: true } });
      if (!upload) throw new TRPCError({ code: "NOT_FOUND" });
      await assertCanAccessStore(ctx.user, upload.daily_record.store_id);
      if (upload.type !== "expense") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Yalnız fatura yüklemesi için kullanılabilir." });
      }
      if (upload.status === "pending" || upload.status === "processing") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Belge hâlâ okunuyor — bitmesini bekleyin." });
      }
      if (upload.daily_record.status === "locked" && ctx.user.role !== "admin") {
        throw new TRPCError({ code: "FORBIDDEN", message: "Gün kilitli — tutarı yalnız yönetici değiştirebilir." });
      }
      const meta = (upload.user_meta_json as Record<string, unknown> | null) ?? {};
      await ctx.prisma.upload.update({
        where: { id: input.id },
        data: {
          status: "pending",
          error_message: null,
          uploaded_at: new Date(),
          user_meta_json: { ...meta, expense_amount: input.amount, accept_date_mismatch: true, amount_confirmed_by: ctx.user.id },
        },
      });
      waitUntil(
        processUpload(upload.id).catch((e) => {
          console.error("[upload.confirmExpenseAmount] async OCR failed", e);
        })
      );
      return { id: upload.id, amount: input.amount };
    }),

  /**
   * Banka çeki: tutar onayı ve düzeltme (sahibi, 22.12.2026 — Mavi Mağusa'nın
   * 18.140,00'lık çekleri 18.467,00 / 18.402,00 okunmuş, tarihler 2032 / 2023
   * çıkmıştı). Çek iki kez okunur; iki okuma tutmuyorsa tutar "onay bekliyor"
   * kalır. TUTARI YALNIZ YÖNETİCİ onaylar (sahibi, 22.12.2026: "çekteki
   * doğru tutar kısmını personellere sormaman lazım") — kasada nakit sayılan
   * rakamı, o kasanın sorumlusu seçmez. Tarih ve çek numarası mağazaca da
   * düzeltilebilir. Belge yeniden OKUNMAZ; verilen değer yazılır ve sonraki
   * yeniden okumalarda da korunur (user_meta_json). Kilitli günde yalnız
   * yönetici.
   */
  fixCheque: withAuditProtected("Upload")
    .input(uploadFixChequeSchema)
    .mutation(async ({ ctx, input }) => {
      const upload = await ctx.prisma.upload.findUnique({
        where: { id: input.id },
        include: { daily_record: true, cheque: true },
      });
      if (!upload) throw new TRPCError({ code: "NOT_FOUND" });
      await assertCanAccessStore(ctx.user, upload.daily_record.store_id);
      const ch = upload.cheque;
      if (upload.type !== "cheque" || !ch || (upload.status !== "parsed" && upload.status !== "confirmed")) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Yalnız okunmuş bir banka çeki için kullanılabilir." });
      }
      if (upload.daily_record.status === "locked" && ctx.user.role !== "admin") {
        throw new TRPCError({ code: "FORBIDDEN", message: "Gün kilitli — çeki yalnız yönetici değiştirebilir." });
      }
      if (input.amount != null && ctx.user.role !== "admin") {
        throw new TRPCError({ code: "FORBIDDEN", message: "Çekin tutarını yalnız yönetici onaylar." });
      }
      if (input.cheque_no) {
        const dup = await ctx.prisma.cheque.findFirst({
          where: {
            id: { not: ch.id },
            cheque_no: input.cheque_no,
            daily_record: { store_id: upload.daily_record.store_id },
          },
          select: { id: true },
        });
        if (dup) throw new TRPCError({ code: "CONFLICT", message: `Bu çek (No ${input.cheque_no}) zaten kayıtlı.` });
      }
      const who = ctx.user.full_name ?? ctx.user.email;
      const meta = (upload.user_meta_json as Record<string, unknown> | null) ?? {};
      const parsed = (upload.parsed_data_json as Record<string, unknown> | null) ?? {};
      const nextParsed: Record<string, unknown> = { ...parsed };
      const nextMeta: Record<string, unknown> = {
        ...meta,
        cheque_fixed_by: ctx.user.id,
        cheque_fixed_by_name: who,
        cheque_fixed_at: new Date().toISOString(),
      };
      if (input.amount != null) {
        nextMeta.receipt_amount = input.amount;
        nextParsed.amount = input.amount;
        nextParsed.amount_needs_review = false;
        nextParsed.amount_candidates = null;
        nextParsed.amount_note = null;
      }
      if (input.cheque_date != null) {
        nextMeta.cheque_date = input.cheque_date;
        nextParsed.cheque_date = input.cheque_date;
        nextParsed.date_note = null;
      }
      if (input.cheque_no != null) {
        nextMeta.cheque_no = input.cheque_no;
        nextParsed.cheque_no = input.cheque_no;
        nextParsed.cheque_no_note = null;
      }
      const note =
        [nextParsed.amount_note, nextParsed.date_note, nextParsed.cheque_no_note]
          .filter((n): n is string => typeof n === "string" && n.length > 0)
          .join(" ") || null;
      await ctx.prisma.$transaction([
        ctx.prisma.cheque.update({
          where: { id: ch.id },
          data: {
            ...(input.amount != null ? { amount: input.amount, amount_try: input.amount } : {}),
            ...(input.cheque_date != null ? { cheque_date: new Date(`${input.cheque_date}T00:00:00.000Z`) } : {}),
            ...(input.cheque_no != null ? { cheque_no: input.cheque_no } : {}),
            note,
          },
        }),
        ctx.prisma.upload.update({
          where: { id: upload.id },
          data: {
            user_meta_json: nextMeta as Prisma.InputJsonValue,
            parsed_data_json: nextParsed as Prisma.InputJsonValue,
          },
        }),
      ]);
      const result = await computeDay(ctx.prisma, upload.daily_record_id);
      await persistVerification(ctx.prisma, upload.daily_record_id, result);
      return { id: upload.id, amount: input.amount ?? Number(ch.amount) };
    }),

  fixExpenseAmount: adminProcedure
    .input(uploadFixExpenseAmountSchema)
    .mutation(async ({ ctx, input }) => {
      const upload = await ctx.prisma.upload.findUnique({ where: { id: input.id } });
      if (!upload) throw new TRPCError({ code: "NOT_FOUND" });
      // Reddedilen fatura (tutar okunamadı) ve OKUNMUŞ ama tutarı YANLIŞ olan
      // fatura — ikisi de düzeltilebilir (sahibi, 16.11.2026: el yazısı
      // faturada 2.200 ₺ 7.200 ₺ okundu, uygulamada düzeltme yolu yoktu).
      if (upload.type !== "expense") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Yalnız fatura yüklemesi için kullanılabilir." });
      }
      if (upload.status === "pending" || upload.status === "processing") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Belge hâlâ okunuyor — bitmesini bekleyin." });
      }
      const meta = (upload.user_meta_json as Record<string, unknown> | null) ?? {};
      await ctx.prisma.upload.update({
        where: { id: input.id },
        data: {
          status: "pending",
          error_message: null,
          uploaded_at: new Date(),
          user_meta_json: { ...meta, expense_amount: input.amount, accept_date_mismatch: true, amount_fixed_by: ctx.user.id },
        },
      });
      waitUntil(
        processUpload(upload.id).catch((e) => {
          console.error("[upload.fixExpenseAmount] async OCR failed", e);
        })
      );
      return { ok: true };
    }),

  /**
   * DÖVİZ DEKONTU → TL (sahibi, 29.11.2026): "Pound gibi IBAN olunca pound olarak
   * okusun, ama kaç TL olarak mağaza saydığını yükledikten sonra yazılı girsin;
   * sonra döviz kurunu kaçtan hesapladıklarını göster." Dekont yeniden OKUNMAZ;
   * girilen TL kasaya yazılır, kur = TL ÷ dekont tutarı. Yeniden okumada da
   * user_meta'daki TL kullanılır (process-upload runBankReceipt).
   */
  setReceiptTry: withAuditProtected("Upload")
    .input(uploadSetReceiptTrySchema)
    .mutation(async ({ ctx, input }) => {
      const upload = await ctx.prisma.upload.findUnique({
        where: { id: input.id },
        include: { daily_record: true, bank_receipt: true },
      });
      if (!upload) throw new TRPCError({ code: "NOT_FOUND" });
      await assertCanAccessStore(ctx.user, upload.daily_record.store_id);
      const br = upload.bank_receipt;
      if (upload.type !== "bank_receipt" || !br) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Yalnız okunmuş İban dekontu için kullanılabilir." });
      }
      if (br.currency === "TRY") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Bu dekont zaten TL." });
      }
      if (upload.daily_record.status === "locked" && ctx.user.role !== "admin") {
        throw new TRPCError({ code: "FORBIDDEN", message: "Gün kilitli — yalnız yönetici değiştirebilir." });
      }
      const amount = Number(br.amount);
      const fx = Math.round((input.amount_try / amount) * 10000) / 10000;
      const who = ctx.user.full_name ?? ctx.user.email;
      const meta = (upload.user_meta_json as Record<string, unknown> | null) ?? {};
      const parsed = (upload.parsed_data_json as Record<string, unknown> | null) ?? {};
      await ctx.prisma.$transaction([
        ctx.prisma.bankReceipt.update({ where: { id: br.id }, data: { amount_try: input.amount_try, fx_rate_used: fx } }),
        ctx.prisma.upload.update({
          where: { id: upload.id },
          data: {
            user_meta_json: {
              ...meta,
              receipt_amount_try: input.amount_try,
              receipt_try_by: ctx.user.id,
              receipt_try_by_name: who,
              receipt_try_at: new Date().toISOString(),
            },
            parsed_data_json: { ...parsed, fx_needs_try: false, amount_try: input.amount_try, fx_rate: fx },
          },
        }),
      ]);
      return { id: upload.id, amount: amount, currency: br.currency, amount_try: input.amount_try, fx_rate: fx };
    }),

  /**
   * Yönetici: İban dekontunun tutarını elle düzelt (sahibi, 09.11.2026: TEB dekontu
   * 13.847,00 iken 13.047,00 okundu). Aynı fotoğraf yeniden okunur, tutar verilen
   * rakamla yazılır; eski okuma ham kayıtta kalır.
   */
  fixReceiptAmount: adminProcedure
    .input(uploadFixReceiptAmountSchema)
    .mutation(async ({ ctx, input }) => {
      const upload = await ctx.prisma.upload.findUnique({ where: { id: input.id } });
      if (!upload) throw new TRPCError({ code: "NOT_FOUND" });
      if (upload.type !== "bank_receipt" || upload.status === "pending" || upload.status === "processing") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Yalnız okunmuş ya da reddedilmiş bir İban dekontu için kullanılabilir." });
      }
      const meta = (upload.user_meta_json as Record<string, unknown> | null) ?? {};
      await ctx.prisma.upload.update({
        where: { id: input.id },
        data: {
          status: "pending",
          error_message: null,
          duplicate_of_id: null,
          uploaded_at: new Date(),
          user_meta_json: { ...meta, receipt_amount: input.amount, amount_fixed_by: ctx.user.id },
        },
      });
      waitUntil(
        processUpload(upload.id).catch((e) => {
          console.error("[upload.fixReceiptAmount] async OCR failed", e);
        })
      );
      return { ok: true };
    }),

  acceptNebimGap: adminProcedure
    .input(uploadIdSchema)
    .mutation(async ({ ctx, input }) => {
      const upload = await ctx.prisma.upload.findUnique({
        where: { id: input.id },
        include: { daily_record: true },
      });
      if (!upload) throw new TRPCError({ code: "NOT_FOUND" });
      if (upload.type !== "store_summary" || upload.status !== "failed") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Yalnız reddedilmiş bir Mağaza Özeti için kullanılabilir.",
        });
      }
      const meta = (upload.user_meta_json as Record<string, unknown> | null) ?? {};
      await ctx.prisma.upload.update({
        where: { id: input.id },
        data: {
          status: "pending",
          error_message: null,
          uploaded_at: new Date(), // stale-sweep clock restarts with the re-run
          user_meta_json: { ...meta, skip_nebim_check: true, accepted_by: ctx.user.id },
        },
      });
      waitUntil(
        processUpload(upload.id).catch((e) => {
          console.error("[upload.acceptNebimGap] async OCR failed", e);
        })
      );
      return { ok: true };
    }),
});
