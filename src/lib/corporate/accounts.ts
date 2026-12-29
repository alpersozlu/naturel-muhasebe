/**
 * FİRMA HESABI (cari) — saf hesap mantığı (sahibi, 29.12.2026).
 *
 * Kurumsal müşteri alışveriş yapar ve ödemez; borç firma hesabında BİRİKİR.
 * Yönetici ödeme kaydedince (kısmi olabilir) düşer.
 *   kalan borç = alışverişler − iptal edilmemiş ödemeler
 *
 * Bu dosya veritabanına dokunmaz: hem sunucu hem ekran kullanır, testleri
 * `src/__tests__/corporate-accounts.test.ts`.
 */

export const CORPORATE_PAYMENT_METHODS = ["transfer", "cash", "card", "cheque", "offset", "other"] as const;
export type CorporatePaymentMethodKey = (typeof CORPORATE_PAYMENT_METHODS)[number];

export const CORPORATE_PAYMENT_METHOD_LABELS: Record<CorporatePaymentMethodKey, string> = {
  transfer: "Havale / EFT",
  cash: "Nakit",
  card: "Kredi kartı",
  cheque: "Çek",
  offset: "Mahsup",
  other: "Diğer",
};

export function corporatePaymentMethodLabel(m: string): string {
  return CORPORATE_PAYMENT_METHOD_LABELS[m as CorporatePaymentMethodKey] ?? "Diğer";
}

const round2 = (n: number) => Math.round(n * 100) / 100;

const TR_FOLD: Record<string, string> = {
  ı: "i", İ: "i", I: "i", ş: "s", Ş: "s", ğ: "g", Ğ: "g", ü: "u", Ü: "u", ö: "o", Ö: "o", ç: "c", Ç: "c",
};

/**
 * Ad karşılaştırma anahtarı: küçük harf, Türkçe harfsiz, noktalama → boşluk.
 * "MERT ERSÖZLÜ" = "Mert ersozlu"; "Kanerler (Satı Hanım)" → "kanerler sati hanim".
 * Türkçe "İ" önce çevrilir, sonra küçültülür (yoksa "i̇" iki karakter olur).
 */
export function normalizeName(s: string | null | undefined): string {
  if (!s) return "";
  return s
    .replace(/[ıİIşŞğĞüÜöÖçÇ]/g, (ch) => TR_FOLD[ch] ?? ch)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Eşleşme sözcüklerini temizler: normalize, 3 harften kısa olanı at, tekrarı at. */
export function cleanAliases(raw: (string | null | undefined)[]): string[] {
  const out: string[] = [];
  for (const r of raw) {
    const a = normalizeName(r);
    if (a.length >= 3 && !out.includes(a)) out.push(a);
  }
  return out;
}

export type AccountMatchRef = { id: string; aliases: string[] };

/**
 * Mağazanın yazdığı şirket / kişi adına göre hesabı bulur.
 * Eşleşme sözcüğü, adın içindeki bir kelimenin BAŞINDA geçmelidir
 * ("kaner" → "kanerler serkan bey" evet; "ali" → "halil" hayır).
 * Birden çok hesap tutarsa en uzun sözcük kazanır; eşitlikte hesap seçilmez
 * (yanlış hesaba yazmaktansa yönetici elle bağlar).
 */
export function matchAccount(parts: (string | null | undefined)[], accounts: AccountMatchRef[]): string | null {
  const text = ` ${normalizeName(parts.filter(Boolean).join(" "))}`;
  if (text.trim() === "") return null;
  let best: { id: string; len: number } | null = null;
  let tie = false;
  for (const acc of accounts) {
    let len = 0;
    for (const alias of acc.aliases) {
      const a = normalizeName(alias);
      if (a.length >= 3 && text.includes(` ${a}`)) len = Math.max(len, a.length);
    }
    if (len === 0) continue;
    if (!best || len > best.len) {
      best = { id: acc.id, len };
      tie = false;
    } else if (len === best.len && acc.id !== best.id) {
      tie = true;
    }
  }
  return best && !tie ? best.id : null;
}

export type LedgerPurchase = {
  id: string;
  date: string; // YYYY-MM-DD
  amount: number;
  store_name: string;
  person_name: string;
  company_name: string | null;
  gift_recipient_name: string | null;
  note: string | null;
  has_receipt: boolean;
  /** Mağazanın satış dosyasında bulunan fişin numarası (Mavi) */
  receipt_ref?: string | null;
  /** O fişteki ürün satırı sayısı */
  line_count?: number | null;
  created_at?: string;
};

export type LedgerPayment = {
  id: string;
  date: string; // YYYY-MM-DD
  amount: number;
  method: string;
  note: string | null;
  created_by_name: string | null;
  voided: boolean;
  created_at?: string;
};

export type LedgerRow =
  | ({ kind: "purchase"; balance: number } & LedgerPurchase)
  | ({ kind: "payment"; balance: number } & LedgerPayment);

export type Ledger = {
  rows: LedgerRow[];
  purchased: number;
  paid: number;
  /** > 0 borç · 0 kapalı · < 0 fazla ödeme */
  balance: number;
};

/**
 * Hesap dökümü: alışverişler (+) ve ödemeler (−) tarih sırasıyla, her satırda
 * o ana kadarki bakiye. Aynı gün içinde önce alışveriş, sonra ödeme gelir.
 * İptal edilmiş ödeme dökümde görünür ama bakiyeyi değiştirmez.
 */
export function buildLedger(purchases: LedgerPurchase[], payments: LedgerPayment[]): Ledger {
  type Item = { sort: string; row: LedgerRow };
  const items: Item[] = [
    ...purchases.map((p) => ({ sort: `${p.date}|0|${p.created_at ?? ""}|${p.id}`, row: { kind: "purchase" as const, balance: 0, ...p } })),
    ...payments.map((p) => ({ sort: `${p.date}|1|${p.created_at ?? ""}|${p.id}`, row: { kind: "payment" as const, balance: 0, ...p } })),
  ].sort((a, b) => (a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : 0));

  let balance = 0;
  let purchased = 0;
  let paid = 0;
  for (const { row } of items) {
    if (row.kind === "purchase") {
      purchased += row.amount;
      balance += row.amount;
    } else if (!row.voided) {
      paid += row.amount;
      balance -= row.amount;
    }
    row.balance = round2(balance);
  }
  return { rows: items.map((i) => i.row), purchased: round2(purchased), paid: round2(paid), balance: round2(balance) };
}
