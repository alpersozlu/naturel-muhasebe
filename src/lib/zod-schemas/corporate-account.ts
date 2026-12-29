import { z } from "zod";
import { CORPORATE_PAYMENT_METHODS } from "@/lib/corporate/accounts";

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v && v.length ? v : undefined));

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Tarih geçersiz");

/** Firma hesabı aç. `purchase_ids`: hesap açılırken bağlanacak hesapsız alışverişler. */
export const corporateAccountCreateSchema = z.object({
  name: z.string().trim().min(2, "Hesap adı en az 2 harf olmalı").max(80),
  aliases: z.array(z.string().trim().max(60)).max(12).default([]),
  note: optionalText(300),
  purchase_ids: z.array(z.string().uuid()).max(200).default([]),
});

export const corporateAccountUpdateSchema = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(2, "Hesap adı en az 2 harf olmalı").max(80),
  aliases: z.array(z.string().trim().max(60)).max(12),
  note: optionalText(300),
});

/** Alışverişi bir hesaba bağla; `account_id: null` = hesaptan çıkar. */
export const corporateAccountAssignSchema = z.object({
  purchase_ids: z.array(z.string().uuid()).min(1).max(200),
  account_id: z.string().uuid().nullable(),
});

export const corporatePaymentCreateSchema = z.object({
  account_id: z.string().uuid(),
  date: isoDate,
  amount: z.number().positive("Tutar girin").max(100_000_000),
  method: z.enum(CORPORATE_PAYMENT_METHODS),
  note: optionalText(300),
});

export const corporatePaymentVoidSchema = z.object({
  id: z.string().uuid(),
  void_note: optionalText(300),
});

export type CorporatePaymentCreateInput = z.infer<typeof corporatePaymentCreateSchema>;
