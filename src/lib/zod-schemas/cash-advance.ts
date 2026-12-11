import { z } from "zod";
import { SUPPORTED_CURRENCIES } from "@/lib/constants";

const expenseCategoryEnum = z.enum([
  "rent",
  "electricity",
  "water",
  "internet",
  "stationery",
  "cleaning",
  "maintenance",
  "salary",
  "bonus",
  "supplies",
  "food",
  "marketing",
  "labor",
  "tailor",
  "glazier",
  "other",
]);

const dateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Tarih YYYY-MM-DD formatında olmalı");

export const STAFF_ROLES = ["manager", "assistant_manager", "sales_staff"] as const;

/**
 * Prim/Avans kategorisinde ödeme türü: avans (maaştan düşer) · prim (primden
 * düşer) · ödül (yarışma ödülü — ayrı kazanç, primden ve maaştan düşmez).
 * Prim ile ödül ayrıdır (sahibi, 11.12.2026).
 */
export const CASH_PAY_KINDS = ["advance", "prim", "odul"] as const;
export type CashPayKind = (typeof CASH_PAY_KINDS)[number];

/**
 * ⚠️ Zod 4 TUZAĞI: `z.union([X, z.null(), z.undefined()])` bir alanı optional
 * YAPMAZ. `isOptional()` yanıltıcı biçimde true döner ama key JSON'da yoksa
 * (superjson transform sonrası `undefined` alanlar düşebilir) parse
 * "Invalid input: expected nonoptional, received undefined" ile patlar —
 * kullanıcı toast'ta yalnızca "Invalid input" görür. Doğrusu `.nullish()`.
 *
 * FORM alanları — `store_id`/`date` BİLEREK yok; karta prop olarak gelir ve
 * submit anında eklenir (RHF `defaultValues` reactive değildir, mağaza
 * sonradan seçilince form içindeki değer bayat kalırdı).
 */
const cashAdvanceBase = z.object({
  // Çalışan opsiyonel — "" / null = çalışan seçilmedi
  employee_id: z
    .union([z.string().uuid(), z.literal("")])
    .nullish()
    .transform((v) => (v ? v : undefined)),
  amount: z.coerce.number().positive("Tutar 0'dan büyük olmalı"),
  currency: z.enum(SUPPORTED_CURRENCIES).default("TRY"),
  category: expenseCategoryEnum,
  description: z
    .string()
    .max(200)
    .nullish()
    .transform((v) => (v && v.length ? v : undefined)),
  // AVANS (category=bonus) için rol + isim
  staff_role: z
    .enum(STAFF_ROLES)
    .nullish()
    .transform((v) => v ?? undefined),
  staff_name: z
    .string()
    .nullish()
    .transform((v) => (v && v.trim() ? v.trim() : undefined)),
  /**
   * Bordro personeli — Maaş / Prim-Avans kategorisinde kişi listeden seçilir;
   * ödeme o kişinin o ayki bordrosuna kendiliğinden düşer. Listede olmayan
   * biri için boş bırakılıp isim elle yazılır.
   */
  payroll_employee_id: z
    .union([z.string().uuid(), z.literal("")])
    .nullish()
    .transform((v) => (v ? v : undefined)),
  /**
   * Prim/Avans kategorisinde ödemenin türü (sahibi, 30.11.2026): avans o ayın
   * maaşından düşer; prim primden (Ödeme 2) düşer; ödül ayrı kazançtır
   * (11.12.2026). Seçim zorunlu.
   */
  pay_kind: z
    .enum(CASH_PAY_KINDS)
    .nullish()
    .transform((v) => v ?? undefined),
});

/**
 * Maaş ve Prim/Avans ödemesi KİŞİSİZ girilemez: tutar o kişinin bordrosundan
 * düşecek. Kişi ya bordro listesinden seçilir (payroll_employee_id) ya da
 * listede yoksa elle yazılır — elle yazıldığında rol de gerekir.
 */
const requireStaffForAdvance = (
  val: { category: string; staff_role?: string; staff_name?: string; payroll_employee_id?: string; pay_kind?: string },
  ctx: z.RefinementCtx
) => {
  if (val.category === "bonus" && !val.pay_kind) {
    ctx.addIssue({
      code: "custom",
      path: ["pay_kind"],
      message: "Avans mı, prim mi, ödül mü? Kategoriden seçin",
    });
  }
  if (val.category !== "bonus" && val.category !== "salary") return;
  if (val.payroll_employee_id) return;
  if (!val.staff_name) {
    ctx.addIssue({
      code: "custom",
      path: ["staff_name"],
      message:
        val.category === "salary"
          ? "Maaş ödemesi kime yapıldı? Personeli seçin ya da ismini yazın"
          : "Avans kime verildi? Personeli seçin ya da ismini yazın",
    });
  }
  if (!val.staff_role) {
    ctx.addIssue({
      code: "custom",
      path: ["staff_role"],
      message: "Personel rolü seçilmeli (Müdür / Müdür Yrd. / Satış)",
    });
  }
};

export const cashAdvanceFormSchema =
  cashAdvanceBase.superRefine(requireStaffForAdvance);

/** Sunucuya giden tam girdi = form alanları + mağaza/gün. */
export const cashAdvanceCreateSchema = cashAdvanceBase
  .extend({ store_id: z.string().uuid(), date: dateOnly })
  .superRefine(requireStaffForAdvance);

export const cashAdvanceIdSchema = z.object({ id: z.string().uuid() });

export const cashAdvancesForStoreDateSchema = z.object({
  store_id: z.string().uuid(),
  date: dateOnly,
});

export type CashAdvanceCreateInput = z.infer<typeof cashAdvanceCreateSchema>;
/** Formun tuttuğu ham değerler (transform/default öncesi). */
export type CashAdvanceFormInput = z.input<typeof cashAdvanceFormSchema>;
