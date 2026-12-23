import { z } from "zod";
import { SUPPORTED_CURRENCIES } from "@/lib/constants";

const dateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Tarih YYYY-MM-DD formatında olmalı");

export const CORPORATE_PURCHASE_TYPES = ["corporate", "management", "staff_premium"] as const;
export type CorporatePurchaseTypeKey = (typeof CORPORATE_PURCHASE_TYPES)[number];

/**
 * PERSONEL PRİMİ (sahibi, 23.12.2026): ilk ayında çalışana prim nakit değil
 * kıyafet olarak verilir — "alışveriş primi". Kurumsal / yönetim alışverişi
 * DEĞİLDİR ve borç değildir (hep "ödendi"). Kasa hesabında aynı davranır:
 * para girmez, satış sayılır. Yalnız yönetici girer.
 */
export const STAFF_PREMIUM_TYPE = "staff_premium" as const;

export const CORPORATE_PURCHASE_TYPE_LABELS: Record<CorporatePurchaseTypeKey, string> = {
  corporate: "Kurumsal",
  management: "Yönetim",
  staff_premium: "Personel primi",
};

/** Türün ekranda görünen adı; tanınmayan değer için "Yönetim" (eski davranış). */
export function corporatePurchaseTypeLabel(type: string): string {
  return CORPORATE_PURCHASE_TYPE_LABELS[type as CorporatePurchaseTypeKey] ?? "Yönetim";
}

// Zod 4 NOT: `z.union([z.string(), z.null(), z.undefined()])` bir alanı
// optional YAPMAZ (key zorunlu kalır → "nonoptional / Invalid input"). Opsiyonel
// metin için `.optional()` + transform kullan. (Handoff Zod-4 gotcha.)
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v && v.length ? v : undefined));

/**
 * FORM alanları — `store_id` ve `date` BİLEREK yok. O ikisi karta prop olarak
 * gelir ve submit anında eklenir. Forma konurlarsa RHF `defaultValues`'ı mount
 * anında okuduğu için (reactive DEĞİL) mağaza sonradan seçilince form içindeki
 * değer boş string kalır, resolver `Invalid UUID` ile patlar ve kayıt sessizce
 * reddedilir. Aynı tuzak manual-invoice kartında da yaşandı.
 */
export const corporatePurchaseFormSchema = z.object({
  type: z.enum(CORPORATE_PURCHASE_TYPES),
  // Kurumsal için şirket adı — opsiyonel (boş bırakılabilir)
  company_name: optionalText(120),
  // İsim soyisim — HER ZAMAN zorunlu
  person_name: z
    .string()
    .trim()
    .min(1, "İsim soyisim girilmeli (kim aldı)")
    .max(120),
  // Hediye edilen kişi — opsiyonel. Nebim'de satış bu kişinin adına girildiyse
  // fiş bu adla eşleştirilir (alışverişi yapan yine person_name).
  gift_recipient_name: optionalText(120),
  // coerce: input string ("1899.97") de gelse number'a çevrilir —
  // RHF valueAsNumber kırılganlığına bağımlı kalma.
  // Boş bırakılınca coerce NaN üretir; mesajı Türkçeleştir (yoksa
  // ekranda Zod'un "Invalid input" metni çıkıyor).
  amount: z.coerce
    .number({ error: "Tutar girilmeli" })
    .positive("Tutar 0'dan büyük olmalı"),
  currency: z.enum(SUPPORTED_CURRENCIES).default("TRY"),
  is_paid: z.boolean().default(false),
  note: optionalText(300),
  // Bilgi fişi — Mavi mağazalarında ZORUNLU (sunucu markadan karar verir).
  // Fişteki "Ödenecek Tutar" girilen tutarla karşılaştırılır.
  receipt_base64: z.string().min(1).optional(),
  receipt_mime_type: z
    .enum(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif", "application/pdf"])
    .optional(),
  receipt_filename: z.string().max(200).optional(),
});

/** Sunucuya giden tam girdi = form alanları + mağaza/gün. */
export const corporatePurchaseCreateSchema = corporatePurchaseFormSchema.extend({
  store_id: z.string().uuid(),
  date: dateOnly,
});

export const corporatePurchaseIdSchema = z.object({ id: z.string().uuid() });

export const corporatePurchaseSetPaidSchema = z.object({
  id: z.string().uuid(),
  is_paid: z.boolean(),
});

export const corporatePurchaseSetTypeSchema = z.object({
  id: z.string().uuid(),
  type: z.enum(CORPORATE_PURCHASE_TYPES),
});

export const corporatePurchaseSetGiftRecipientSchema = z.object({
  id: z.string().uuid(),
  // boş / null = hediye kaydını kaldır
  gift_recipient_name: z.string().trim().max(120).nullable(),
});

export const corporatePurchasesForStoreDateSchema = z.object({
  store_id: z.string().uuid(),
  date: dateOnly,
});

export type CorporatePurchaseCreateInput = z.infer<
  typeof corporatePurchaseCreateSchema
>;
/** Formun tuttuğu ham değerler (transform/default öncesi). */
export type CorporatePurchaseFormInput = z.input<
  typeof corporatePurchaseFormSchema
>;
