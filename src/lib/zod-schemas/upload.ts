import { z } from "zod";
import { ACCEPTED_MIME_TYPES, MAX_UPLOAD_BYTES } from "@/lib/constants";
import { EXPENSE_CATEGORIES } from "@/lib/zod-schemas/budget";

export const uploadTypeEnum = z.enum([
  "bank_receipt",
  "pos_slip",
  "store_summary",
  "expense",
  "cash_advance",
  "z_report",
  "dealer_daily_report",
  "corporate_receipt",
  "cheque",
]);

/**
 * Kullanıcının yükleme anında girdiği opsiyonel meta veriler.
 * OCR çalıştıktan sonra bu değerler (varsa) sonucu override eder.
 * Şu an: sadece expense kategori + açıklama.
 */
export const userMetaSchema = z
  .object({
    expense_category: z
      .union([z.enum(EXPENSE_CATEGORIES), z.null(), z.undefined()])
      .transform((v) => v ?? undefined)
      .optional(),
    expense_description: z
      .union([z.string(), z.null(), z.undefined()])
      .transform((v) =>
        v && typeof v === "string" && v.trim() ? v.trim() : undefined
      )
      .optional(),
  })
  .optional();

const dateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Tarih YYYY-MM-DD formatında olmalı");

export const uploadCreateSchema = z
  .object({
    store_id: z.string().uuid(),
    date: dateOnly,
    type: uploadTypeEnum,
    filename: z.string().min(1).max(200),
    mime_type: z.enum(ACCEPTED_MIME_TYPES),
    // base64-encoded file (no data: prefix)
    file_base64: z
      .string()
      .min(1)
      .refine(
        (s) => Math.ceil((s.length * 3) / 4) <= MAX_UPLOAD_BYTES,
        `Dosya ${MAX_UPLOAD_BYTES / 1024 / 1024} MB'dan büyük olamaz`
      ),
    // Opsiyonel — kullanıcının yükleme öncesi girdiği meta (ör. expense kategori/açıklama)
    user_meta: userMetaSchema,
  })
  .superRefine((val, ctx) => {
    // Expense için kategori VEYA açıklama'dan en az biri zorunlu —
    // OCR'a tamamen güvenmemek için.
    if (val.type === "expense") {
      const cat = val.user_meta?.expense_category;
      const desc = val.user_meta?.expense_description;
      if (!cat && !desc) {
        ctx.addIssue({
          code: "custom",
          path: ["user_meta"],
          message:
            "Masraf/Fatura yüklemek için kategori veya açıklama girilmeli (en az biri).",
        });
      }
    }
  });

export const uploadIdSchema = z.object({
  id: z.string().uuid(),
});

export const uploadsForRecordSchema = z.object({
  daily_record_id: z.string().uuid(),
});

export const uploadsForStoreDateSchema = z.object({
  store_id: z.string().uuid(),
  date: dateOnly,
});

export type UploadCreateInput = z.infer<typeof uploadCreateSchema>;

/** Yönetici: POS gün sonu alınamadığında banka ekstresinden elle fiş kaydı. */
/** Yönetici: dekont fotoğrafı çekilmemişse, bankada görülen havaleyi elle dekont olarak kaydeder (sahibi 25.10.2026). */
export const manualBankReceiptSchema = z.object({
  store_id: z.string().uuid(),
  date: dateOnly,
  bank_name: z.string().trim().min(2).max(60),
  reference: z.string().trim().max(60).optional(),
  amount: z.number().finite().positive("Tutar 0'dan büyük olmalı").max(100_000_000),
  note: z.string().trim().min(5, "Kaynağı yazın (ör. banka hesabında görüldü, kim kontrol etti)").max(500),
});

/**
 * Yönetici: çekin fotoğrafı yoksa (çek bankaya gitti, kayıt sonradan açıldı)
 * banka çekini elle girer. Gerçek çek gibi nakit kaynağı sayılır.
 */
export const manualChequeSchema = z.object({
  store_id: z.string().uuid(),
  date: dateOnly,
  bank_name: z.string().trim().min(2).max(60),
  branch: z.string().trim().max(60).optional(),
  cheque_no: z.string().trim().max(40).optional(),
  drawer_name: z.string().trim().max(80).optional(),
  payee_name: z.string().trim().max(80).optional(),
  cheque_date: dateOnly.optional(),
  amount: z.number().finite().positive("Tutar 0'dan büyük olmalı").max(100_000_000),
  note: z.string().trim().min(5, "Kaynağı yazın (ör. çek elde, fotoğraf çekilmedi, kim gördü)").max(500),
});

export const manualPosSlipSchema = z.object({
  store_id: z.string().uuid(),
  date: dateOnly,
  bank_name: z.string().trim().min(2).max(60),
  terminal_no: z.string().trim().max(60).optional(),
  amount: z.number().finite().positive("Tutar 0'dan büyük olmalı").max(100_000_000),
  note: z.string().trim().min(5, "Kaynağı yazın (ör. banka ekstresi, kim öğrendi)").max(500),
});

/**
 * Yönetici: fotoğrafı alınamayan Z raporunu tutarıyla elle girer
 * (upload.addManualZReport — sahibi, 03.12.2026, Derimod Mağusa 25.11.2026).
 */
export const manualZReportSchema = z.object({
  store_id: z.string().uuid(),
  date: dateOnly,
  amount: z.number().finite().positive("Tutar 0'dan büyük olmalı").max(100_000_000),
  report_no: z.string().trim().max(20).optional(),
  note: z.string().trim().min(5, "Nedenini yazın (ör. Z fotoğrafı alınamadı, kim bildirdi)").max(500),
});

/**
 * Yönetici: fotoğrafı hiç alınamayan günün MAĞAZA ÖZETİNİ rakamlarıyla elle girer
 * (upload.addManualStoreSummary — sahibi, 15.12.2026, Mavi Güzelyurt 22–26.11.2026:
 * teknik aksaklıkta gün yüklenemedi, rakamlar sahibinin günlük Excel'inden).
 * Kalemler toplamı satış toplamını vermelidir (kuruş payı 0,05).
 */
export const manualStoreSummarySchema = z
  .object({
    store_id: z.string().uuid(),
    date: dateOnly,
    sales_total: z.number().finite().positive("Satış toplamı 0'dan büyük olmalı").max(100_000_000),
    cash_sales: z.number().finite().min(0).max(100_000_000),
    credit_card_total: z.number().finite().min(0).max(100_000_000),
    loyalty_points_total: z.number().finite().min(0).max(100_000_000).default(0),
    shopping_voucher_total: z.number().finite().min(0).max(100_000_000).default(0),
    wire_transfer_total: z.number().finite().min(0).max(100_000_000).default(0),
    note: z.string().trim().min(5, "Kaynağı yazın (ör. sahibinin günlük Excel'i, neden fotoğraf yok)").max(500),
  })
  .superRefine((v, ctx) => {
    const sum = v.cash_sales + v.credit_card_total + v.loyalty_points_total + v.shopping_voucher_total + v.wire_transfer_total;
    if (Math.abs(sum - v.sales_total) > 0.05) {
      ctx.addIssue({
        code: "custom",
        path: ["sales_total"],
        message: `Nakit + Kredi Kartı + Kartuş + Alışveriş Çeki + Havale = ${sum.toFixed(2)}, satış toplamı ${v.sales_total.toFixed(2)} — tutmuyor`,
      });
    }
  });

/** Yönetici: okunamayan fatura tutarını elle verip yüklemeyi yeniden okut (upload.fixExpenseAmount). */
export const uploadFixExpenseAmountSchema = z.object({
  id: z.string().uuid(),
  amount: z.number().finite().positive("Tutar 0'dan büyük olmalı").max(10_000_000),
});

/**
 * Banka çeki: mağaza okunan tutarı onaylar ya da çekin tutarını / tarihini /
 * numarasını düzeltir (22.12.2026). En az bir alan verilmelidir.
 */
export const uploadFixChequeSchema = z
  .object({
    id: z.string().uuid(),
    amount: z.number().finite().positive("Tutar 0'dan büyük olmalı").max(100_000_000).optional(),
    cheque_date: dateOnly.optional(),
    cheque_no: z.string().trim().regex(/^\d{4,12}$/, "Çek numarası yalnız rakam olmalı").optional(),
  })
  .refine((v) => v.amount != null || v.cheque_date != null || v.cheque_no != null, {
    message: "Düzeltilecek alan yok",
  });

/** Döviz dekontu: mağazanın kasada saydığı TL karşılığı (29.11.2026) */
export const uploadSetReceiptTrySchema = z.object({
  id: z.string().uuid(),
  amount_try: z.number().finite().positive("TL tutarı 0'dan büyük olmalı").max(10_000_000),
});

/** Yönetici: İban dekontunun tutarını elle düzelt (09.11.2026) */
export const uploadFixReceiptAmountSchema = z.object({
  id: z.string().uuid(),
  amount: z.number().finite().positive("Tutar 0'dan büyük olmalı").max(10_000_000),
});
